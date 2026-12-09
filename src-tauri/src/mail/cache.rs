use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::credentials::load_secret;
use crate::db::storage::{CachedLocation, LocalStorageInfo, StorageCleanup};
use crate::db::Database;
use crate::models::{Account, MessageBody, ProviderKind};

use super::{files, imap, mime, sync};

fn eligible_account(db: &Database, id: &str) -> Result<Option<Account>, String> {
    Ok(db
        .get_account(id)?
        .filter(|account| account.provider != ProviderKind::Demo && sync::uses_imap(account)))
}

fn owned_directory(root: &Path, account: &str) -> Option<PathBuf> {
    let owned = root.canonicalize().ok()?.join(files::cache_key(account));
    (owned.canonicalize().ok()? == owned).then_some(owned)
}

fn managed_file(root: &Path, path: &str) -> Option<(PathBuf, u64)> {
    let path = Path::new(path);
    let metadata = path.symlink_metadata().ok()?;
    let path = path.canonicalize().ok()?;
    (metadata.is_file() && path.starts_with(root)).then_some((path, metadata.len()))
}

pub(crate) fn storage_info(
    db: &Database,
    account: &str,
    root: &Path,
) -> Result<LocalStorageInfo, String> {
    let can_clear = eligible_account(db, account)?.is_some();
    let mut info = LocalStorageInfo {
        can_clear,
        attachment_bytes: 0,
        older_bodies: 0,
        older_body_bytes: 0,
    };
    if can_clear {
        if let Some(root) = owned_directory(root, account) {
            info.attachment_bytes = db
                .cache_attachment_paths(account)?
                .iter()
                .filter_map(|path| managed_file(&root, path).map(|(_, bytes)| bytes))
                .sum();
        }
        if let Some(window) = db.sync_window()? {
            (info.older_bodies, info.older_body_bytes) =
                db.older_cache_usage(account, window.since_ms)?;
        }
    }
    Ok(info)
}

pub(crate) async fn clear_storage(
    db: &Database,
    account: &str,
    root: &Path,
    older_bodies: bool,
) -> Result<StorageCleanup, String> {
    let _lock = sync::account_lock(account).await;
    let config = eligible_account(db, account)?.ok_or("此账号不支持清理可重新下载的邮件")?;
    let cutoff = if older_bodies {
        Some(
            db.sync_window()?
                .ok_or("请先选择有限的同步邮件范围")?
                .since_ms,
        )
    } else {
        None
    };
    let locations = match cutoff {
        Some(cutoff) => db.older_cache_locations(account, cutoff)?,
        None => db.cached_attachment_locations(account)?,
    };
    if locations.is_empty() {
        return Ok(StorageCleanup::default());
    }
    let secret = load_secret(account)?;
    let mut session = sync::connect_for_sync(db, &config, &secret).await?;
    let verified = verify_locations(&mut session, &locations, cutoff).await;
    imap::close(Some(session)).await;
    let verified = verified?;
    if older_bodies {
        let bodies = db.evict_verified_bodies(account, &verified)?;
        let reclaimed_bytes = if bodies == 0 {
            0
        } else {
            let db = db.clone();
            tauri::async_runtime::spawn_blocking(move || db.reclaim_database_pages())
                .await
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|error| {
                    tracing::warn!("本地邮件已清理，暂未能收缩数据库: {error}");
                    0
                })
        };
        return Ok(StorageCleanup {
            bodies,
            reclaimed_bytes,
            ..StorageCleanup::default()
        });
    }
    let _files = sync::attachment_cache_lock(account).await;
    let Some(root) = owned_directory(root, account) else {
        return Ok(StorageCleanup::default());
    };
    let verified: HashSet<_> = verified.into_iter().map(|location| location.id).collect();
    let mut result = StorageCleanup::default();
    for path in db.cache_attachment_paths(account)? {
        let Some((managed_path, bytes)) = managed_file(&root, &path) else {
            continue;
        };
        if db
            .cached_attachment_owners(&path)?
            .iter()
            .all(|id| verified.contains(id))
        {
            std::fs::remove_file(managed_path).map_err(|e| e.to_string())?;
            db.forget_cached_attachment(&path)?;
            result.attachments += 1;
            result.reclaimed_bytes += bytes;
        }
    }
    Ok(result)
}

pub(crate) async fn verify_locations(
    session: &mut imap::ImapSession,
    locations: &[CachedLocation],
    cutoff: Option<i64>,
) -> Result<Vec<CachedLocation>, String> {
    let before = cutoff
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|date| format!("BEFORE {} ", date.format("%d-%b-%Y")))
        .unwrap_or_default();
    let mut folders: BTreeMap<_, Vec<_>> = BTreeMap::new();
    for location in locations {
        folders
            .entry((location.folder.as_str(), location.epoch))
            .or_default()
            .push(location);
    }
    let mut verified = Vec::new();
    for ((folder, epoch), locations) in folders {
        let mailbox = tokio::time::timeout(Duration::from_secs(30), session.examine(folder))
            .await
            .map_err(|_| "IMAP 打开目录超时")?
            .map_err(|e| e.to_string())?;
        if mailbox.uid_validity.map(i64::from) != Some(epoch) {
            continue;
        }
        for batch in locations.chunks(200) {
            let range = batch
                .iter()
                .map(|location| location.uid.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let uids = imap::checked_uid_search(session, &format!("{before}UID {range}"))
                .await?
                .ok_or("无法核实服务器上的邮件副本")?;
            verified.extend(
                batch
                    .iter()
                    .filter(|location| uids.contains(&location.uid))
                    .map(|location| (*location).clone()),
            );
        }
    }
    Ok(verified)
}

pub(crate) async fn read_body(
    db: &Database,
    root: &Path,
    id: &str,
    version: i64,
) -> Result<Option<MessageBody>, String> {
    if let Some(body) = read_local_body(db, root, id, version).await? {
        return Ok(Some(body));
    }
    let Some((account, _)) = db.evicted_body_location(id, version)? else {
        return Ok(None);
    };
    let _lock = sync::account_lock(&account).await;
    let Some((_, location)) = db.evicted_body_location(id, version)? else {
        return read_local_body(db, root, id, version).await;
    };
    let config = eligible_account(db, &account)?.ok_or("此邮件的服务器副本不可用")?;
    let secret = load_secret(&account)?;
    let mut session = sync::connect_for_sync(db, &config, &secret).await?;
    let bytes =
        imap::read_location_bytes(&mut session, &location.folder, location.epoch, location.uid)
            .await;
    imap::close(Some(session)).await;
    let bytes = bytes?;
    let message = mail_parser::MessageParser::default()
        .parse(&bytes)
        .ok_or("无法解析邮件正文")?;
    let input = mime::incoming_message(&message, id.to_owned(), &account, "", root, 0, None)?;
    db.restore_evicted_body(
        &account,
        &location,
        version,
        &input.html_body,
        &input.text_body,
    )?;
    read_local_body(db, root, id, version).await
}

async fn read_local_body(
    db: &Database,
    root: &Path,
    id: &str,
    version: i64,
) -> Result<Option<MessageBody>, String> {
    let Some(mut body) = db.get_message_body(id, version)? else {
        return Ok(None);
    };
    if !body.html_body.as_bytes().windows(4).any(|bytes| bytes.eq_ignore_ascii_case(b"cid:")) {
        return Ok(Some(body));
    }
    let parts: Vec<_> = db.cached_inline_parts(id, version, mime::INLINE_PREVIEW_LIMIT)?
        .into_iter()
        .filter(|part| mime::has_generic_image_type(&part.mime_type))
        .collect();
    let Some(account_id) = parts.first().map(|part| part.account_id.clone()) else {
        return Ok(Some(body));
    };
    let root = root.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(owned) = owned_directory(&root, &account_id) {
            for part in parts {
                if let Some(preview) = cached_raster_preview(&owned, &part.path) {
                    body.inline_previews.entry(part.id).or_insert(preview);
                }
            }
        }
        Some(body)
    }).await.map_err(|e| e.to_string())
}

fn cached_raster_preview(root: &Path, path: &str) -> Option<String> {
    let (path, size) = managed_file(root, path)?;
    let limit = mime::INLINE_PREVIEW_LIMIT as u64;
    if size > limit {
        return None;
    }
    let mut data = Vec::with_capacity(size as usize);
    std::fs::File::open(path).ok()?.take(limit + 1).read_to_end(&mut data).ok()?;
    mime::raster_preview(&data)
}
