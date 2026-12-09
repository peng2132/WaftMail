use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::{engine::general_purpose, Engine};

use crate::credentials::load_secret;
use crate::db::storage::{CachedLocation, LocalStorageInfo, StorageCleanup};
use crate::db::Database;
use crate::models::{Account, AttachmentInfo, AuthMethod, MessageBody, ProviderKind};

use super::{files, gmail, graph, imap, mime, oauth, sync};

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

fn decode_preview_data_url(url: &str) -> Option<Vec<u8>> {
    let payload = url.strip_prefix("data:")?.split_once(";base64,")?.1;
    let clean: String = payload.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if clean.is_empty() {
        return None;
    }
    general_purpose::STANDARD
        .decode(&clean)
        .or_else(|_| general_purpose::STANDARD_NO_PAD.decode(clean.trim_end_matches('=')))
        .ok()
        .filter(|bytes| !bytes.is_empty())
}

fn orphan_files_in_owned(
    db: &Database,
    account: &str,
    owned: &Path,
    min_age: Option<Duration>,
) -> Result<Vec<(PathBuf, u64)>, String> {
    let referenced: HashSet<PathBuf> = db
        .referenced_attachment_paths(account)?
        .into_iter()
        .filter_map(|p| managed_file(owned, &p).map(|(path, _)| path))
        .collect();
    let mut stack = vec![owned.to_path_buf()];
    let mut orphans = Vec::new();
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(path);
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if name.starts_with(".waft-part-")
                && meta
                    .modified()
                    .ok()
                    .and_then(|m| m.elapsed().ok())
                    .is_none_or(|elapsed| elapsed < Duration::from_secs(900))
            {
                continue;
            }
            let Ok(canon) = path.canonicalize() else {
                continue;
            };
            if !canon.starts_with(owned) || referenced.contains(&canon) {
                continue;
            }
            if let Some(required_age) = min_age {
                let old_enough = meta
                    .modified()
                    .ok()
                    .and_then(|m| m.elapsed().ok())
                    .is_some_and(|elapsed| elapsed >= required_age);
                if !old_enough {
                    continue;
                }
            }
            orphans.push((canon, meta.len()));
        }
    }
    Ok(orphans)
}

fn sweep_orphan_files_in_owned(
    db: &Database,
    account: &str,
    owned: &Path,
    min_age: Option<Duration>,
) -> Result<(usize, u64), String> {
    let orphans = orphan_files_in_owned(db, account, owned, min_age)?;
    let mut removed = 0usize;
    let mut bytes = 0u64;
    for (path, len) in orphans {
        if std::fs::remove_file(&path).is_ok() {
            files::prune_empty_ancestors(path.parent(), owned);
            removed += 1;
            bytes = bytes.saturating_add(len);
        }
    }
    Ok((removed, bytes))
}

async fn migrate_account_previews_unlocked(
    db: &Database,
    account: &str,
    root: &Path,
) -> Result<usize, String> {
    let mut total = 0usize;
    loop {
        let batch = db.legacy_preview_batch(Some(account), 64)?;
        if batch.is_empty() {
            break;
        }
        let batch_len = batch.len();
        let db_clone = db.clone();
        let root_clone = root.to_path_buf();
        let account_owned = account.to_owned();
        let updated = tauri::async_runtime::spawn_blocking(move || -> Result<usize, String> {
            let owned = owned_directory(&root_clone, &account_owned);
            let mut updates = Vec::with_capacity(batch.len());
            for row in batch {
                let has_existing_file = owned.as_ref().is_some_and(|dir| {
                    row.local_path
                        .as_deref()
                        .and_then(|p| managed_file(dir, p))
                        .is_some()
                });
                if has_existing_file {
                    updates.push((row.id, None));
                    continue;
                }
                if let Some(bytes) = decode_preview_data_url(&row.preview_data_url) {
                    let dest = files::write_cached_blob(
                        &root_clone,
                        &row.account_id,
                        &row.filename,
                        &bytes,
                    )?;
                    updates.push((row.id, Some(dest.to_string_lossy().into_owned())));
                } else {
                    // Empty or malformed legacy preview value: clear so migration cannot stall.
                    updates.push((row.id, None));
                }
            }
            db_clone.complete_preview_migration(&updates)
        })
        .await
        .map_err(|e| e.to_string())??;
        total += updated;
        if updated == 0 || updated < batch_len {
            break;
        }
        tokio::task::yield_now().await;
    }
    Ok(total)
}

pub(crate) async fn migrate_all_previews_and_compact(
    db: &Database,
    root: &Path,
) -> Result<u64, String> {
    let accounts = db.list_accounts()?;
    let mut touched = 0usize;
    for account in &accounts {
        let _lock = sync::account_lock(&account.id).await;
        let _files = sync::attachment_cache_lock(&account.id).await;
        touched += migrate_account_previews_unlocked(db, &account.id, root).await?;
    }
    // Also catch any orphaned preview rows whose account is no longer present.
    loop {
        let batch = db.legacy_preview_batch(None, 64)?;
        if batch.is_empty() {
            break;
        }
        let ids: Vec<_> = batch.into_iter().map(|row| (row.id, None)).collect();
        let count = db.complete_preview_migration(&ids)?;
        touched += count;
        if count == 0 {
            break;
        }
    }
    let orphaned_translations = db.cleanup_orphaned_translations()?;
    if touched > 0 || orphaned_translations > 0 || db.freelist_bytes()? > 0 {
        let db_clone = db.clone();
        return tauri::async_runtime::spawn_blocking(move || db_clone.reclaim_database_pages())
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(0)
}

pub(crate) async fn sweep_all_orphan_attachments(
    db: &Database,
    root: &Path,
    min_age: Duration,
) -> Result<u64, String> {
    let accounts = db.list_accounts()?;
    let mut reclaimed = 0u64;
    for account in accounts {
        let _lock = sync::account_lock(&account.id).await;
        let _files = sync::attachment_cache_lock(&account.id).await;
        let db_clone = db.clone();
        let root_clone = root.to_path_buf();
        let account_id = account.id;
        reclaimed += tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
            let Some(owned) = owned_directory(&root_clone, &account_id) else {
                return Ok(0);
            };
            Ok(sweep_orphan_files_in_owned(&db_clone, &account_id, &owned, Some(min_age))?.1)
        })
        .await
        .map_err(|e| e.to_string())??;
    }
    Ok(reclaimed)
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
        reclaimable_db_bytes: 0,
    };
    if can_clear {
        if let Some(owned) = owned_directory(root, account) {
            let mut seen = HashSet::new();
            let referenced_bytes: u64 = db
                .cache_attachment_paths(account)?
                .iter()
                .filter_map(|path| managed_file(&owned, path))
                .filter(|(path, _)| seen.insert(path.clone()))
                .map(|(_, bytes)| bytes)
                .sum();
            let orphan_bytes: u64 = orphan_files_in_owned(db, account, &owned, None)?
                .into_iter()
                .map(|(_, bytes)| bytes)
                .sum();
            info.attachment_bytes = referenced_bytes
                .saturating_add(orphan_bytes)
                .saturating_add(db.legacy_preview_bytes(account)?);
        } else {
            info.attachment_bytes = db.legacy_preview_bytes(account)?;
        }
        if let Some(window) = db.sync_window()? {
            (info.older_bodies, info.older_body_bytes) =
                db.older_cache_usage(account, window.since_ms)?;
        }
        info.reclaimable_db_bytes = db.freelist_bytes()?;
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
    let migrated = {
        let _files = sync::attachment_cache_lock(account).await;
        migrate_account_previews_unlocked(db, account, root).await?
    };
    if older_bodies {
        let cutoff = db.sync_window()?.map(|window| window.since_ms);
        let locations = match cutoff {
            Some(cutoff) => db.older_cache_locations(account, cutoff)?,
            None => Vec::new(),
        };
        if cutoff.is_none() && migrated == 0 && db.freelist_bytes()? == 0 {
            return Err("请先选择有限的同步邮件范围".into());
        }
        let bodies = if !locations.is_empty() {
            let secret = load_secret(account)?;
            let mut session = sync::connect_for_sync(db, &config, &secret).await?;
            let verified = verify_locations(&mut session, &locations, cutoff).await;
            imap::close(Some(session)).await;
            let verified = verified?;
            db.evict_verified_bodies(account, &verified)?
        } else {
            0
        };
        let reclaimed_bytes = if bodies > 0 || migrated > 0 || db.freelist_bytes()? > 0 {
            let db = db.clone();
            tauri::async_runtime::spawn_blocking(move || db.reclaim_database_pages())
                .await
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|error| {
                    tracing::warn!("本地邮件已清理，暂未能收缩数据库: {error}");
                    0
                })
        } else {
            0
        };
        return Ok(StorageCleanup {
            bodies,
            reclaimed_bytes,
            ..StorageCleanup::default()
        });
    }

    let locations = db.cached_attachment_locations(account)?;
    let verified = if !locations.is_empty() {
        let secret = load_secret(account)?;
        let mut session = sync::connect_for_sync(db, &config, &secret).await?;
        let res = verify_locations(&mut session, &locations, None).await;
        imap::close(Some(session)).await;
        res?
    } else {
        Vec::new()
    };

    let _files = sync::attachment_cache_lock(account).await;
    let mut result = clear_verified_attachments_unlocked(db, account, root, &verified)?;
    if migrated > 0 || db.freelist_bytes()? > 0 {
        let db = db.clone();
        let db_reclaimed = tauri::async_runtime::spawn_blocking(move || db.reclaim_database_pages())
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|error| {
                tracing::warn!("清理附件后暂未能收缩数据库: {error}");
                0
            });
        result.reclaimed_bytes = result.reclaimed_bytes.saturating_add(db_reclaimed);
    }
    Ok(result)
}

pub(crate) fn clear_verified_attachments_unlocked(
    db: &Database,
    account: &str,
    root: &Path,
    verified: &[CachedLocation],
) -> Result<StorageCleanup, String> {
    let Some(owned) = owned_directory(root, account) else {
        return Ok(StorageCleanup::default());
    };
    let verified: HashSet<_> = verified.iter().map(|location| location.id.as_str()).collect();
    let mut result = StorageCleanup::default();
    let mut deleted = HashSet::new();
    for path in db.cache_attachment_paths(account)? {
        let Some((managed_path, bytes)) = managed_file(&owned, &path) else {
            continue;
        };
        if !deleted.contains(&managed_path)
            && db
                .cached_attachment_owners(&path)?
                .iter()
                .all(|id| verified.contains(id.as_str()))
        {
            std::fs::remove_file(&managed_path).map_err(|e| e.to_string())?;
            files::prune_empty_ancestors(managed_path.parent(), &owned);
            db.forget_cached_attachment(&path)?;
            deleted.insert(managed_path);
            result.attachments += 1;
            result.reclaimed_bytes = result.reclaimed_bytes.saturating_add(bytes);
        }
    }
    let (orphan_count, orphan_bytes) = sweep_orphan_files_in_owned(db, account, &owned, None)?;
    result.attachments += orphan_count;
    result.reclaimed_bytes = result.reclaimed_bytes.saturating_add(orphan_bytes);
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
    let parts: Vec<_> = db
        .cached_inline_parts(id, version, graph::INLINE_IMAGE_LIMIT)?
        .into_iter()
        .filter(|part| {
            mime::can_read_disk_preview(&part.mime_type, part.is_inline, part.has_cid)
        })
        .collect();
    let Some(account_id) = parts.first().map(|part| part.account_id.clone()) else {
        return Ok(Some(body));
    };
    let root = root.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(owned) = owned_directory(&root, &account_id) {
            for part in parts {
                let limit = if part.is_inline && part.has_cid {
                    graph::INLINE_IMAGE_LIMIT
                } else {
                    mime::INLINE_PREVIEW_LIMIT
                };
                if let Some(preview) = cached_raster_preview(&owned, &part.path, limit) {
                    body.inline_previews.entry(part.id).or_insert(preview);
                }
            }
        }
        Some(body)
    })
    .await
    .map_err(|e| e.to_string())
}

fn cached_raster_preview(root: &Path, path: &str, limit: usize) -> Option<String> {
    let (path, size) = managed_file(root, path)?;
    if size > limit as u64 {
        return None;
    }
    let mut data = Vec::with_capacity(size as usize);
    std::fs::File::open(path)
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)
        .ok()?;
    mime::raster_preview_with_limit(&data, limit)
}

pub(crate) fn persist_fetched_inline_image(
    db: &Database,
    root: &Path,
    account_id: &str,
    mut image: AttachmentInfo,
    bytes: &[u8],
    body_version: i64,
) -> Result<Option<AttachmentInfo>, String> {
    let Some(preview) = mime::raster_preview_with_limit(bytes, graph::INLINE_IMAGE_LIMIT) else {
        return Ok(None);
    };
    let dest = files::write_cached_blob(root, account_id, &image.filename, bytes)?;
    let mut db_image = image.clone();
    db_image.local_path = Some(dest.to_string_lossy().into_owned());
    db_image.preview_data_url = None;
    if db.cache_inline_preview(&db_image, body_version)? {
        image.local_path = db_image.local_path;
        image.preview_data_url = Some(preview);
        Ok(Some(image))
    } else {
        Ok(None)
    }
}

pub(crate) async fn load_inline_images_for_message(
    db: &Database,
    root: &Path,
    message_id: &str,
    body_version: i64,
    attachment_ids: Vec<String>,
) -> Result<Vec<AttachmentInfo>, String> {
    use futures::StreamExt;

    let mut images = Vec::new();
    let mut requests = Vec::new();
    let mut account_id = None;
    let mut remaining = 4 * 1024 * 1024;
    let mut seen = HashSet::new();
    for id in attachment_ids.into_iter().take(8) {
        if !seen.insert(id.clone()) {
            continue;
        }
        let Some((mut image, account, remote)) = db.get_attachment_for_open(&id)? else {
            continue;
        };
        if message_id != image.message_id
            || !image.is_inline
            || !mime::can_read_disk_preview(
                &image.mime_type,
                image.is_inline,
                image.content_id.as_deref().is_some_and(|c| !c.trim().is_empty())
                    || message_id.starts_with(&format!("{account}:graph:")),
            )
            || image.size <= 0
            || image.size > graph::INLINE_IMAGE_LIMIT as i64
            || image.size > remaining
        {
            continue;
        }
        remaining -= image.size;
        if image.preview_data_url.is_some() && image.content_id.is_some() {
            images.push(image);
            continue;
        }
        if let Some(ref local) = image.local_path {
            if let Some(owned) = owned_directory(root, &account) {
                if let Some(preview) =
                    cached_raster_preview(&owned, local, graph::INLINE_IMAGE_LIMIT)
                {
                    image.preview_data_url = Some(preview);
                    images.push(image);
                    continue;
                }
            }
        }
        let Some(provider_attachment) = id.strip_prefix(&format!("{message_id}:att:")) else {
            continue;
        };
        account_id = Some(account);
        requests.push((image, remote, provider_attachment.to_owned()));
    }

    if let Some(account_id) = account_id {
        let Some(account) = db.get_account(&account_id)? else {
            return Err("找不到所属账号".into());
        };
        if account.provider == ProviderKind::Demo || account.server_config.pop3.is_some() {
            return Ok(images);
        }
        let mut secret = load_secret(&account_id)?;
        match (&account.provider, &account.auth_method) {
            (ProviderKind::Outlook, AuthMethod::Oauth)
                if message_id.starts_with(&format!("{account_id}:graph:")) =>
            {
                let token =
                    oauth::ensure_fresh_access_token(db, &account_id, &account.provider, &mut secret)
                        .await?;
                let mut downloads = futures::stream::iter(requests.into_iter().filter_map(
                    |(mut image, remote, attachment)| {
                        let remote = remote?;
                        let token = &token;
                        Some(async move {
                            let (content_id, _mime, bytes) =
                                graph::inline_image_bytes(token, &remote, &attachment)
                                    .await
                                    .ok()?;
                            image.content_id = Some(content_id);
                            Some((image, bytes))
                        })
                    },
                ))
                .buffer_unordered(2);
                let _files = sync::attachment_cache_lock(&account_id).await;
                while let Some(item) = downloads.next().await {
                    if let Some((image, bytes)) = item {
                        if let Some(saved) = persist_fetched_inline_image(
                            db,
                            root,
                            &account_id,
                            image,
                            &bytes,
                            body_version,
                        )? {
                            images.push(saved);
                        }
                    }
                }
            }
            (ProviderKind::Gmail, AuthMethod::Oauth) => {
                let token =
                    oauth::ensure_fresh_access_token(db, &account_id, &account.provider, &mut secret)
                        .await?;
                let mut downloads = futures::stream::iter(requests.into_iter().filter_map(
                    |(image, remote, attachment)| {
                        let remote = remote?;
                        let token = &token;
                        Some(async move {
                            let bytes =
                                gmail::download_gmail_attachment(token, &remote, &attachment)
                                    .await
                                    .ok()?;
                            Some((image, bytes))
                        })
                    },
                ))
                .buffer_unordered(2);
                let _files = sync::attachment_cache_lock(&account_id).await;
                while let Some(item) = downloads.next().await {
                    if let Some((image, bytes)) = item {
                        if let Some(saved) = persist_fetched_inline_image(
                            db,
                            root,
                            &account_id,
                            image,
                            &bytes,
                            body_version,
                        )? {
                            images.push(saved);
                        }
                    }
                }
            }
            _ if sync::uses_imap(&account) => {
                let (folder, epoch, uid) = db.imap_location(message_id)?;
                let mut indexed = Vec::new();
                let mut indices = Vec::new();
                for (image, _remote, att) in requests {
                    if let Ok(idx) = att.parse::<usize>() {
                        indices.push(idx);
                        indexed.push((idx, image));
                    }
                }
                let is_oauth = account.auth_method == AuthMethod::Oauth;
                let cred = if is_oauth {
                    oauth::ensure_fresh_access_token(db, &account_id, &account.provider, &mut secret)
                        .await?
                } else {
                    secret.password.clone().ok_or("缺少账号凭据")?
                };
                let fetched = tokio::time::timeout(
                    Duration::from_secs(60),
                    imap::fetch_attachment_parts(
                        &account.server_config,
                        &account.email,
                        &cred,
                        is_oauth,
                        &folder,
                        epoch,
                        uid,
                        &indices,
                    ),
                )
                .await
                .map_err(|_| "下载内嵌图片超时")??;
                let by_idx: BTreeMap<usize, Vec<u8>> = fetched.into_iter().collect();
                let _files = sync::attachment_cache_lock(&account_id).await;
                for (idx, image) in indexed {
                    if let Some(bytes) = by_idx.get(&idx) {
                        if let Some(saved) = persist_fetched_inline_image(
                            db,
                            root,
                            &account_id,
                            image,
                            bytes,
                            body_version,
                        )? {
                            images.push(saved);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(images)
}
