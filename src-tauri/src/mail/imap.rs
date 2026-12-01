use crate::db::{Database, MutationOpPayload, UpsertMessageInput};
use crate::models::{AttachmentInfo, Participant, ServerConfig, TestConnectionResult};
use async_imap::types::{Flag, NameAttribute};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use futures::StreamExt;
use mail_parser::{Addr, MessageParser, MimeHeaders};
use rustls::pki_types::ServerName;
use std::path::Path;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

pub(crate) trait AsyncRw: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + std::fmt::Debug> AsyncRw for T {}

pub(crate) type BoxedStream = Box<dyn AsyncRw>;
pub(crate) type ImapSession = async_imap::Session<BoxedStream>;

struct XOAuth2Auth {
    payload: String,
}

impl async_imap::Authenticator for XOAuth2Auth {
    type Response = String;
    fn process(&mut self, _challenge: &[u8]) -> Self::Response {
        self.payload.clone()
    }
}

pub(crate) fn build_tls_connector() -> Result<TlsConnector, String> {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化 TLS 协议版本失败: {e}"))?
        .with_root_certificates(root_store)
        .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(config)))
}

pub(crate) async fn connect_imap(
    cfg: &ServerConfig,
    email: &str,
    secret_or_token: &str,
    is_oauth: bool,
) -> Result<ImapSession, String> {
    let host = cfg.imap_host.trim();
    if host.is_empty() {
        return Err("缺少 IMAP 服务器地址".into());
    }
    let addr = format!("{host}:{}", cfg.imap_port);
    let tcp = tokio::time::timeout(std::time::Duration::from_secs(15), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("连接 IMAP 服务器超时（{addr}），请检查网络或代理设置"))?
        .map_err(|e| format!("无法连接 IMAP 服务器 {addr}: {e}"))?;

    let stream: BoxedStream = if cfg.imap_tls {
        let connector = build_tls_connector()?;
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| format!("无效的 IMAP 主机名: {host}"))?;
        let tls = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            connector.connect(server_name, tcp),
        )
        .await
        .map_err(|_| format!("IMAP TLS 握手超时（{addr}）"))?
        .map_err(|e| format!("IMAP TLS 握手失败: {e}"))?;
        Box::new(tls)
    } else {
        // Plain TCP + STARTTLS upgrade
        let mut client = async_imap::Client::new(tcp);
        let _greeting = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            client.read_response(),
        )
        .await
        .map_err(|_| "读取 IMAP 欢迎信息超时".to_string())?
        .map_err(|e| format!("读取 IMAP 欢迎信息失败: {e}"))?;
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            client.run_command_and_check_ok("STARTTLS", None),
        )
        .await
        .map_err(|_| "IMAP STARTTLS 协商超时".to_string())?
        .map_err(|e| format!("IMAP STARTTLS 不可用: {e}"))?;
        let inner = client.into_inner();
        let connector = build_tls_connector()?;
        let server_name = ServerName::try_from(host.to_string())
            .map_err(|_| format!("无效的 IMAP 主机名: {host}"))?;
        let tls = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            connector.connect(server_name, inner),
        )
        .await
        .map_err(|_| format!("IMAP STARTTLS 握手超时（{addr}）"))?
        .map_err(|e| format!("IMAP STARTTLS 握手失败: {e}"))?;
        Box::new(tls)
    };

    let mut client = async_imap::Client::new(stream);
    if cfg.imap_tls {
        let _greeting =
            tokio::time::timeout(std::time::Duration::from_secs(10), client.read_response())
                .await
                .map_err(|_| format!("等待 IMAP 服务响应超时（{addr}）"))?
                .map_err(|e| format!("IMAP 握手响应异常: {e}"))?;
    }

    let mut session = if is_oauth {
        let auth_raw = format!("user={email}\x01auth=Bearer {secret_or_token}\x01\x01");
        let auth = XOAuth2Auth { payload: auth_raw };
        tokio::time::timeout(
            std::time::Duration::from_secs(15),
            client.authenticate("XOAUTH2", auth),
        )
        .await
        .map_err(|_| "IMAP XOAUTH2 认证超时".to_string())?
        .map_err(|(e, _)| format!("IMAP XOAUTH2 认证失败: {e}"))?
    } else {
        tokio::time::timeout(
            std::time::Duration::from_secs(15),
            client.login(email, secret_or_token),
        )
        .await
        .map_err(|_| "IMAP 登录超时，请检查网络连接或授权码".to_string())?
        .map_err(|(e, _)| {
            if credentials_rejected(&e) {
                format!("{LOGIN_REJECTED}: {e}")
            } else {
                format!("IMAP 登录失败（请检查邮箱地址或授权码）: {e}")
            }
        })?
    };

    // Send IMAP ID for Chinese providers (163/126/QQ/Exmail) to prevent Unsafe Login
    if cfg.needs_imap_id {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            session.run_command_and_check_ok(
                r#"ID ("name" "Waft" "version" "0.1.0" "vendor" "Waft")"#,
            ),
        )
        .await;
    }

    Ok(session)
}

/// Starts the message when the server turned the password or authorization code down. Sync
/// reads it to ask for a new password instead of trying the rejected one again and again.
pub(crate) const LOGIN_REJECTED: &str = "邮箱服务器拒绝了密码或授权码";

pub(crate) fn login_rejected(error: &str) -> bool {
    error.starts_with(LOGIN_REJECTED)
}

/// A NO answer to LOGIN means the credentials were refused, unless the server says it is only
/// busy or unavailable for now (RFC 5530); those clear up on their own.
pub(crate) fn credentials_rejected(error: &async_imap::error::Error) -> bool {
    let async_imap::error::Error::No(detail) = error else {
        return false;
    };
    let detail = detail.to_ascii_uppercase();
    !["[UNAVAILABLE]", "[LIMIT]", "[INUSE]", "[SERVERBUG]"]
        .iter()
        .any(|temporary| detail.contains(temporary))
}

pub async fn test_imap_connection(
    cfg: &ServerConfig,
    email: &str,
    password: &str,
) -> TestConnectionResult {
    match connect_imap(cfg, email, password, false).await {
        Ok(mut session) => {
            let mut caps = Vec::new();
            if let Ok(Ok(cap_data)) = tokio::time::timeout(
                std::time::Duration::from_secs(5),
                session.capabilities(),
            )
            .await
            {
                for c in cap_data.iter() {
                    caps.push(format!("{c:?}"));
                }
            }
            let _ = tokio::time::timeout(std::time::Duration::from_secs(3), session.logout()).await;
            TestConnectionResult {
                ok: true,
                message: "IMAP 登录成功".into(),
                capabilities: caps,
            }
        }
        Err(e) => TestConnectionResult {
            ok: false,
            message: e,
            capabilities: vec![],
        },
    }
}

/// Ends a session politely, if there is one.
pub(crate) async fn close(session: Option<ImapSession>) {
    if let Some(mut session) = session {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), session.logout()).await;
    }
}

/// `existing` is a session that is already logged in (the one that just pushed local
/// changes); without it a new connection is made.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sync_imap_account(
    existing: Option<ImapSession>,
    db: &Database,
    account_id: &str,
    email: &str,
    cfg: &ServerConfig,
    secret_or_token: &str,
    is_oauth: bool,
    attachments_dir: &Path,
) -> Result<usize, String> {
    let session = match existing {
        Some(session) => session,
        None => connect_imap(cfg, email, secret_or_token, is_oauth).await?,
    };
    sync_session(session, db, account_id, email, attachments_dir).await
}

async fn sync_session(
    mut session: ImapSession,
    db: &Database,
    account_id: &str,
    email: &str,
    attachments_dir: &Path,
) -> Result<usize, String> {
    let mut total_synced = 0_usize;

    let mut remote_folders = account_folders(&mut session, db, account_id).await?;

    // Ensure INBOX is synced first, plus Sent / Archive / Drafts / Trash / Spam
    remote_folders.sort_by_key(|folder| match folder.role {
        "inbox" => 0,
        "sent" => 1,
        "drafts" => 2,
        "archive" => 3,
        "trash" => 4,
        "spam" => 5,
        _ => 10,
    });

    let mut sent_name: Option<String> = None;
    let mut fallback_name: Option<String> = None;
    // With local changes still waiting, every folder is compared in full as before.
    let settled = db.count_pending_ops(Some(account_id))? == 0;

    for (idx, folder) in remote_folders.into_iter().enumerate() {
        let RemoteFolder { remote_name, decoded_name, role, .. } = folder;
        let display = localized_folder_name(&decoded_name, role);
        let folder_id = db.upsert_folder(
            account_id,
            &display,
            &remote_name,
            role,
            None,
            (idx as i64) + 1,
        )?;

        let mailbox = tokio::time::timeout(
            std::time::Duration::from_secs(60),
            session.examine(&remote_name),
        )
        .await
        .map_err(|_| "IMAP 打开目录超时")?
        .map_err(|e| format!("打开 {display} 失败: {e}"))?;
        let epoch = i64::from(mailbox.uid_validity.ok_or("服务器未返回 UIDVALIDITY")?);
        let (_, previous_next) = db.get_folder_sync_info(account_id, &remote_name)?;
        let known = db.imap_flags(&folder_id, epoch)?;

        // Servers with CONDSTORE report a counter that moves on every flag change. Together
        // with the message count and the next UID it tells whether anything happened in this
        // folder since we last compared it. If nothing did, skip listing every message's
        // flags, which on a large mailbox is megabytes per folder, every minute.
        let snapshot_key = format!("imap_snapshot:{folder_id}");
        let fingerprint = mailbox
            .highest_modseq
            .filter(|modseq| *modseq > 0)
            .zip(mailbox.uid_next)
            .map(|(modseq, next)| format!("{epoch}:{next}:{}:{modseq}", mailbox.exists));
        if let Some(current) = fingerprint.as_deref() {
            if settled
                && previous_next != 0
                && known.len() == mailbox.exists as usize
                && db.get_sync_cursor(account_id, &snapshot_key)?.as_deref() == Some(current)
            {
                continue;
            }
        }

        let mut present = std::collections::BTreeSet::new();
        let mut changes = Vec::new();
        if mailbox.exists > 0 {
            let mut flags = tokio::time::timeout(
                std::time::Duration::from_secs(60),
                session.uid_fetch("1:*", "(UID FLAGS)"),
            )
            .await
            .map_err(|_| "IMAP 标记读取超时")?
            .map_err(|e| e.to_string())?;
            while let Some(row) =
                tokio::time::timeout(std::time::Duration::from_secs(60), flags.next())
                    .await
                    .map_err(|_| "IMAP 标记读取超时")?
            {
                let row = row.map_err(|e| e.to_string())?;
                let uid = row.uid.ok_or("邮件标记缺少 UID")?;
                let status = (
                    !row.flags().any(|f| f == Flag::Seen),
                    row.flags().any(|f| f == Flag::Flagged),
                    role == "drafts" || row.flags().any(|f| f == Flag::Draft),
                );
                present.insert(uid);
                if known.get(&uid).is_some_and(|v| *v != status) {
                    changes.push((uid, status));
                }
            }
        }
        let legacy = if previous_next == 0 {
            db.legacy_imap_uids(&folder_id, epoch)?
        } else {
            Default::default()
        };
        let missing: Vec<u32> = present
            .iter()
            .rev()
            .copied()
            .filter(|id| legacy.contains(id) || !known.contains_key(id))
            .collect();
        for batch in missing.chunks(32) {
            let range = batch
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(",");
            let stored = fetch_and_store_sequence(
                &mut session,
                db,
                account_id,
                email,
                &folder_id,
                role,
                epoch,
                &range,
                attachments_dir,
                &mut sent_name,
                &mut fallback_name,
            )
            .await?;
            if stored != batch.len() {
                return Err(format!("{display} 中部分邮件在读取时变更，请重新同步"));
            }
            total_synced += stored;
        }
        let vanished: Vec<u32> = known
            .keys()
            .copied()
            .filter(|u| !present.contains(u))
            .collect();
        let next = mailbox
            .uid_next
            .map(i64::from)
            .unwrap_or_else(|| i64::from(present.last().copied().unwrap_or(0)) + 1);
        db.finish_imap_folder(&folder_id, epoch, next, &vanished, &changes)?;
        // Local and server now agree for this folder; remember what the server looked like.
        if let Some(current) = fingerprint {
            db.set_sync_cursor(account_id, &snapshot_key, &current)?;
        }
    }

    if let Some(discovered) = sent_name.or(fallback_name) {
        let _ = db.update_account_display_name_if_default(account_id, &discovered);
    }

    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), session.logout()).await;
    db.mark_account_synced(account_id)?;
    Ok(total_synced)
}

#[allow(clippy::too_many_arguments)]
async fn fetch_and_store_sequence(
    session: &mut ImapSession,
    db: &Database,
    account_id: &str,
    account_email: &str,
    folder_id: &str,
    role: &str,
    uid_validity: i64,
    range: &str,
    attachments_dir: &Path,
    sent_name: &mut Option<String>,
    fallback_name: &mut Option<String>,
) -> Result<usize, String> {
    let query = "(UID FLAGS INTERNALDATE BODY.PEEK[])";
    let mut count = 0_usize;

    let mut stream = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        session.uid_fetch(range, query),
    )
    .await
    .map_err(|_| "IMAP 邮件读取超时")?
    .map_err(|e| e.to_string())?;
    let parser = MessageParser::default();
    while let Some(row) = tokio::time::timeout(std::time::Duration::from_secs(90), stream.next())
        .await
        .map_err(|_| "IMAP 邮件读取超时")?
    {
        let fetch = row.map_err(|e| e.to_string())?;
        let uid = fetch.uid.ok_or("IMAP 邮件缺少 UID")?;
        let raw_bytes = fetch.body().ok_or("IMAP 邮件缺少正文")?;
        let flags: Vec<Flag<'_>> = fetch.flags().collect();
        let is_seen = flags.iter().any(|f| matches!(f, Flag::Seen));
        let is_flagged = flags.iter().any(|f| matches!(f, Flag::Flagged));
        let is_draft_flag = flags.iter().any(|f| matches!(f, Flag::Draft));

        {
            let parsed = parser
                .parse(raw_bytes)
                .ok_or_else(|| format!("无法解析邮件 UID {uid}"))?;
            let msg_id = format!("{folder_id}:imap:{uid_validity}:{uid}");
            let subject = parsed.subject().unwrap_or("(无主题)").to_string();
            let from = first_participant(parsed.from());
            let to = collect_participants(parsed.to());
            let cc = collect_participants(parsed.cc());
            let bcc = collect_participants(parsed.bcc());

            if role == "sent"
                && sent_name.is_none()
                && from.email.eq_ignore_ascii_case(account_email)
                && !from.name.trim().is_empty()
                && !from.name.contains('@')
                && from.name != "未知发件人"
            {
                *sent_name = Some(from.name.trim().to_string());
            } else if fallback_name.is_none() {
                for p in to.iter().chain(cc.iter()) {
                    if p.email.eq_ignore_ascii_case(account_email)
                        && !p.name.trim().is_empty()
                        && !p.name.contains('@')
                    {
                        *fallback_name = Some(p.name.trim().to_string());
                        break;
                    }
                }
            }

            let date = parsed
                .date()
                .map(|d| d.to_timestamp() * 1000)
                .or_else(|| fetch.internal_date().map(|dt| dt.timestamp_millis()))
                .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

            let rfc_message_id = parsed
                .message_id()
                .map(|s| format!("<{s}>"))
                .unwrap_or_else(|| format!("<{msg_id}@waftmail.local>"));
            let in_reply_to = addr_or_header_str(parsed.in_reply_to());
            let references_header = addr_or_header_str(parsed.references());

            let html_body = (0..parsed.html_body_count())
                .filter_map(|i| parsed.body_html(i)).collect::<Vec<_>>().join("\n");
            let text_body = (0..parsed.text_body_count())
                .filter_map(|i| parsed.body_text(i)).collect::<Vec<_>>().join("\n");
            let snippet = build_snippet(&text_body, &html_body);

            let html_final = if html_body.is_empty() && !text_body.is_empty() {
                format!(
                    "<pre style=\"white-space:pre-wrap;font-family:-apple-system,sans-serif;\">{}</pre>",
                    html_escape(&text_body)
                )
            } else {
                html_body
            };

            let list_unsub = parsed
                .header_raw("List-Unsubscribe")
                .map(|s| s.trim().to_string());
            let list_unsub_post = parsed
                .header_raw("List-Unsubscribe-Post")
                .map(|s| s.trim().to_string());

            let mut attachments = Vec::new();
            for (idx, part) in parsed.attachments().enumerate() {
                let filename = part
                    .attachment_name()
                    .unwrap_or("attachment.bin")
                    .to_string();
                let mime_type = part
                    .content_type()
                    .map(|ct| {
                        format!(
                            "{}/{}",
                            ct.ctype(),
                            ct.subtype().unwrap_or("octet-stream")
                        )
                    })
                    .unwrap_or_else(|| "application/octet-stream".into());
                let data = part.contents();
                let preview_data_url = if mime_type.starts_with("image/") && data.len() <= 512_000 {
                    Some(format!("data:{mime_type};base64,{}", BASE64.encode(data)))
                } else {
                    None
                };
                let att_id = format!("{msg_id}:att:{idx}");
                let local_path = if data.len() <= 25 * 1024 * 1024 {
                    let dir = attachments_dir
                        .join(super::files::cache_key(account_id))
                        .join(super::files::cache_key(&msg_id));
                    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                    let dest = dir.join(format!("{idx}_{}", super::files::filename(&filename)));
                    if !dest.is_file() {
                        let tmp = dir.join(format!(".{}", uuid::Uuid::new_v4()));
                        std::fs::write(&tmp, data)
                            .and_then(|_| std::fs::rename(&tmp, &dest))
                            .map_err(|e| {
                                let _ = std::fs::remove_file(&tmp);
                                e.to_string()
                            })?;
                    }
                    Some(dest.to_string_lossy().into_owned())
                } else {
                    None
                };
                attachments.push(AttachmentInfo {
                    id: att_id,
                    message_id: msg_id.clone(),
                    filename,
                    mime_type,
                    size: data.len() as i64,
                    is_inline: part.content_id().is_some(),
                    content_id: part.content_id().map(|s| s.to_string()),
                    local_path,
                    preview_data_url,
                });
            }

            let input = UpsertMessageInput {
                id: msg_id,
                account_id: account_id.to_string(),
                folder_id: folder_id.to_string(),
                remote_uid: Some(uid as i64),
                uid_validity: Some(uid_validity),
                provider_msg_id: Some(format!("{folder_id}:{uid_validity}:{uid}")),
                provider_thread_id: None,
                rfc_message_id,
                reply_to: collect_participants(parsed.reply_to()),
                in_reply_to,
                references_header,
                subject,
                snippet,
                from,
                to,
                cc,
                bcc,
                date,
                is_unread: !is_seen,
                is_starred: is_flagged,
                is_draft: is_draft_flag || role == "drafts",
                is_sent: role == "sent",
                is_trash: role == "trash",
                is_spam: role == "spam",
                in_inbox: role == "inbox",
                html_body: html_final,
                text_body,
                list_unsubscribe: list_unsub,
                list_unsubscribe_post: list_unsub_post,
                labels: vec![],
                attachments,
                local_state: None,
            };

            db.upsert_message(input)?;
            count += 1;
        }
    }

    Ok(count)
}

pub async fn download_attachment(
    cfg: &ServerConfig,
    email: &str,
    secret: &str,
    oauth: bool,
    folder: &str,
    epoch: i64,
    uid: u32,
    index: usize,
) -> Result<Vec<u8>, String> {
    let mut session = connect_imap(cfg, email, secret, oauth).await?;
    let mailbox = tokio::time::timeout(std::time::Duration::from_secs(60), session.examine(folder))
        .await
        .map_err(|_| "IMAP 打开目录超时")?
        .map_err(|e| e.to_string())?;
    if mailbox.uid_validity.map(i64::from) != Some(epoch) {
        return Err("邮件目录已变更，请刷新后重新打开附件".into());
    }
    let mut rows = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        session.uid_fetch(uid.to_string(), "(UID BODY.PEEK[])"),
    )
    .await
    .map_err(|_| "IMAP 附件读取超时")?
    .map_err(|e| e.to_string())?;
    let row = tokio::time::timeout(std::time::Duration::from_secs(90), rows.next())
        .await
        .map_err(|_| "IMAP 附件传输超时")?
        .ok_or("找不到远端邮件")?
        .map_err(|e| e.to_string())?;
    if row.uid != Some(uid) {
        return Err("邮件编号已变化".into());
    }
    let msg = MessageParser::default()
        .parse(row.body().ok_or("正文为空")?)
        .ok_or("无法解析附件")?;
    let part = msg.attachments().nth(index).ok_or("找不到远端附件")?;
    Ok(part.contents().to_vec())
}

#[derive(Clone, Copy)]
enum MoveMode {
    Native,
    CopyWithUidPlus,
}

async fn move_mode(session: &mut ImapSession) -> Result<MoveMode, String> {
    use async_imap::types::Capability;

    let capabilities = session.capabilities().await.map_err(|e| e.to_string())?;
    let supports = |name: &str| {
        capabilities.iter().any(|capability| {
            matches!(capability, Capability::Atom(value) if value.eq_ignore_ascii_case(name))
        })
    };
    if supports("MOVE") || supports("IMAP4rev2") {
        Ok(MoveMode::Native)
    } else if supports("UIDPLUS") {
        Ok(MoveMode::CopyWithUidPlus)
    } else {
        Err(MOVE_UNSUPPORTED.into())
    }
}

async fn move_uids(
    session: &mut ImapSession,
    uid_set: &str,
    destination: &str,
    mode: MoveMode,
) -> Result<(), String> {
    match mode {
        MoveMode::Native => session.uid_mv(uid_set, destination).await,
        MoveMode::CopyWithUidPlus => {
            session.uid_copy(uid_set, destination).await.map_err(|e| e.to_string())?;
            session
                .run_command_and_check_ok(&format!("UID STORE {uid_set} +FLAGS.SILENT (\\Deleted)"))
                .await
                .map_err(|e| e.to_string())?;
            session
                .run_command_and_check_ok(&format!("UID EXPUNGE {uid_set}"))
                .await
        }
    }
    .map_err(|e| e.to_string())
}

pub(crate) const CHANGED_FOLDER: &str = "邮件目录版本无法核实，旧操作已暂停。请在刷新后对目标邮件重新操作，并在设置的邮箱页关闭旧操作。";
pub(crate) const MOVE_UNSUPPORTED: &str = "此邮箱暂不支持安全移动邮件，请在网页版邮箱处理。";
pub(crate) const MOVE_TARGET_UNCLEAR: &str = "无法确认唯一的系统文件夹，移动已暂停。";
pub(crate) const ARCHIVE_CREATE_FAILED: &str = "邮箱服务器上没有归档文件夹，自动创建也没有成功，归档已暂停。";
/// Name of the folder created on servers that offer no archive folder of their own.
const ARCHIVE_FOLDER_NAME: &str = "Archive";
/// Remembers that folder per account: servers may file it under a parent of their choosing.
const CREATED_ARCHIVE_SCOPE: &str = "imap_created_archive";
pub(crate) const MOVE_OUTCOME_UNKNOWN: &str = "移动结果未核实。请先检查原文件夹和目标文件夹，再处理这条操作。";

#[derive(Default)]
pub(crate) struct ImapMoveContext {
    folders: Option<Vec<RemoteFolder>>,
    mode: Option<MoveMode>,
    /// The folder currently selected on the session and the UIDVALIDITY it reported.
    selected: Option<(String, Option<i64>)>,
}

/// Applies one queued change on a logged-in session. Discard the session after an error.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn apply_imap_action(
    session: &mut ImapSession,
    db: &Database,
    account_id: &str,
    op_id: &str,
    payload: &MutationOpPayload,
    target: Option<&str>,
    moves: &mut ImapMoveContext,
    move_started: &mut bool,
) -> Result<(), String> {
    if payload.remote_uids.is_empty() {
        return Ok(());
    }

    let action = payload.action.as_str();
    let flags = match action {
        "read" => Some(r"+FLAGS.SILENT (\Seen)"),
        "unread" => Some(r"-FLAGS.SILENT (\Seen)"),
        "star" => Some(r"+FLAGS.SILENT (\Flagged)"),
        "unstar" => Some(r"-FLAGS.SILENT (\Flagged)"),
        _ => None,
    };
    let destination = match action {
        "move" => Some(target.ok_or(MOVE_TARGET_UNCLEAR)?),
        "notSpam" | "unarchive" => Some("INBOX"),
        "trash" | "spam" | "archive" => {
            if moves.folders.is_none() {
                moves.folders = Some(account_folders(session, db, account_id).await?);
            }
            let has_archive = moves.folders.iter().flatten().any(|folder| folder.role == "archive");
            if action == "archive" && !has_archive {
                let before = moves.folders.take().unwrap_or_default();
                moves.folders = Some(create_archive_folder(session, db, account_id, &before).await?);
            }
            let mut candidates = moves.folders.iter().flatten().filter(|folder| folder.role == action);
            let folder = candidates.next().ok_or(MOVE_TARGET_UNCLEAR)?;
            if candidates.next().is_some() {
                return Err(MOVE_TARGET_UNCLEAR.into());
            }
            Some(folder.remote_name.as_str())
        }
        _ => None,
    };
    let mode = if destination.is_some() {
        if moves.mode.is_none() {
            moves.mode = Some(move_mode(session).await?);
        }
        moves.mode
    } else {
        None
    };

    let mut by_folder: std::collections::BTreeMap<&str, Vec<i64>> = std::collections::BTreeMap::new();
    for (folder, uid) in &payload.remote_uids {
        by_folder.entry(folder.as_str()).or_default().push(*uid);
    }
    for (folder, uids) in by_folder {
        // Marking a run of messages read (or starred) queues one operation per conversation,
        // usually all in the same folder. The folder selected for the previous flag change
        // is still selected, with the version it reported then, so it is not selected again.
        // Anything that moves mail always selects its folder afresh.
        let validity = match &moves.selected {
            Some((name, validity)) if flags.is_some() && name == folder => *validity,
            _ => {
                moves.selected = None;
                let selected = session.select(folder).await.map_err(|e| e.to_string())?;
                let validity = selected.uid_validity.map(i64::from);
                moves.selected = Some((folder.to_owned(), validity));
                validity
            }
        };
        let expected = payload.uid_validities.get(folder).copied().ok_or(CHANGED_FOLDER)?;
        if expected == 0 || validity != Some(expected) {
            return Err(CHANGED_FOLDER.into());
        }
        let uid_set = uids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        if let Some(flags) = flags {
            session.run_command_and_check_ok(&format!("UID STORE {uid_set} {flags}"))
                .await
                .map_err(|e| e.to_string())?;
        } else if let (Some(destination), Some(mode)) = (destination, mode) {
            if destination == folder {
                continue;
            }
            // A disconnect or restart after the first write cannot safely be replayed.
            if !*move_started && !db.mark_op_for_review(op_id, MOVE_OUTCOME_UNKNOWN)? {
                return Ok(());
            }
            *move_started = true;
            move_uids(session, &uid_set, destination, mode).await?;
        }
    }
    Ok(())
}

/// Decodes RFC 3501 Modified UTF-7 folder names (e.g. `&XfJT0ZAB-` -> `已删除`)
pub fn decode_mutf7(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'-' {
                out.push('&');
                i += 2;
                continue;
            }
            if let Some(rel_end) = bytes[i + 1..].iter().position(|&b| b == b'-') {
                let b64_slice = &input[i + 1..i + 1 + rel_end];
                let standard_b64 = b64_slice.replace(',', "/");
                if let Ok(raw) = base64::engine::general_purpose::STANDARD_NO_PAD.decode(&standard_b64) {
                    if raw.len() % 2 == 0 {
                        let u16s: Vec<u16> = raw
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .collect();
                        if let Ok(decoded) = String::from_utf16(&u16s) {
                            out.push_str(&decoded);
                            i += 1 + rel_end + 1;
                            continue;
                        }
                    }
                }
            }
        }
        if let Some(ch) = input[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

struct RemoteFolder {
    remote_name: String,
    decoded_name: String,
    role: &'static str,
    server_role: bool,
}

async fn list_remote_folders(session: &mut ImapSession) -> Result<Vec<RemoteFolder>, String> {
    let mut stream = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        session.list(Some(""), Some("*")),
    )
    .await
    .map_err(|_| "IMAP 文件夹列表超时")?
    .map_err(|e| format!("LIST 文件夹失败: {e}"))?;
    let mut folders = Vec::new();
    while let Some(item) =
        tokio::time::timeout(std::time::Duration::from_secs(60), stream.next())
            .await
            .map_err(|_| "读取 IMAP 文件夹列表超时")?
    {
        let folder = item.map_err(|e| format!("读取目录失败: {e}"))?;
        let attrs = folder.attributes();
        if attrs.iter().any(|attr| {
            matches!(attr, NameAttribute::NoSelect)
                || matches!(attr, NameAttribute::Extension(name) if name.eq_ignore_ascii_case(r"\NonExistent"))
        }) {
            continue;
        }
        let decoded_name = decode_mutf7(folder.name());
        let explicit = server_folder_role(&decoded_name, attrs);
        let role = explicit.unwrap_or_else(|| infer_folder_role(&decoded_name, attrs));
        folders.push(RemoteFolder {
            remote_name: folder.name().to_owned(),
            decoded_name,
            role,
            server_role: explicit.is_some(),
        });
    }
    resolve_folder_roles(&mut folders);
    Ok(folders)
}

/// The server's folders, with the archive folder Waftmail created earlier counted as such.
async fn account_folders(
    session: &mut ImapSession,
    db: &Database,
    account_id: &str,
) -> Result<Vec<RemoteFolder>, String> {
    let mut folders = list_remote_folders(session).await?;
    let created = db.get_sync_cursor(account_id, CREATED_ARCHIVE_SCOPE)?;
    adopt_created_archive(&mut folders, created.as_deref());
    Ok(folders)
}

fn adopt_created_archive(folders: &mut [RemoteFolder], created: Option<&str>) {
    let Some(created) = created else { return };
    if folders.iter().any(|folder| folder.role == "archive") {
        return;
    }
    if let Some(folder) = folders
        .iter_mut()
        .find(|folder| folder.remote_name == created && folder.role == "label")
    {
        folder.role = "archive";
    }
}

/// Creates an archive folder on a server that has none, and returns the folder list with it.
/// The server decides where the folder lands (some file new folders under a parent), so the
/// folder that appeared is looked up in a fresh listing and remembered for later syncs.
async fn create_archive_folder(
    session: &mut ImapSession,
    db: &Database,
    account_id: &str,
    before: &[RemoteFolder],
) -> Result<Vec<RemoteFolder>, String> {
    let created = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        session.create(ARCHIVE_FOLDER_NAME),
    )
    .await
    .map_err(|_| "IMAP 创建归档文件夹超时")?;
    let mut after = list_remote_folders(session).await?;
    let remote_name = if let Some(folder) = after.iter().find(|folder| folder.role == "archive") {
        // A top-level "Archive" is recognised by its name alone, as is one another client made.
        if created.is_err() {
            return Ok(after);
        }
        folder.remote_name.clone()
    } else {
        if created.is_err() {
            return Err(ARCHIVE_CREATE_FAILED.into());
        }
        let mut appeared = after.iter_mut().filter(|folder| {
            folder.role == "label"
                && !before.iter().any(|old| old.remote_name == folder.remote_name)
                && folder
                    .decoded_name
                    .rsplit(['/', '.'])
                    .next()
                    .is_some_and(|leaf| leaf.eq_ignore_ascii_case(ARCHIVE_FOLDER_NAME))
        });
        let (Some(folder), None) = (appeared.next(), appeared.next()) else {
            return Err(ARCHIVE_CREATE_FAILED.into());
        };
        db.set_sync_cursor(account_id, CREATED_ARCHIVE_SCOPE, &folder.remote_name)?;
        folder.role = "archive";
        folder.remote_name.clone()
    };
    // Clients that show only subscribed folders should list it as well.
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        session.subscribe(&remote_name),
    )
    .await;
    Ok(after)
}

fn resolve_folder_roles(folders: &mut [RemoteFolder]) {
    for role in ["inbox", "sent", "drafts", "trash", "spam", "archive"] {
        let mut explicit = 0;
        let mut guessed = 0;
        for folder in folders.iter().filter(|folder| folder.role == role) {
            if folder.server_role {
                explicit += 1;
            } else {
                guessed += 1;
            }
        }
        if explicit > 0 || guessed > 1 {
            for folder in folders.iter_mut().filter(|folder| folder.role == role && !folder.server_role) {
                folder.role = "label";
            }
        }
    }
}

fn server_folder_role(remote_name: &str, attrs: &[NameAttribute<'_>]) -> Option<&'static str> {
    if remote_name.eq_ignore_ascii_case("INBOX") {
        return Some("inbox");
    }
    attrs.iter().find_map(|attr| match attr {
        NameAttribute::Sent => Some("sent"),
        NameAttribute::Drafts => Some("drafts"),
        NameAttribute::Trash => Some("trash"),
        NameAttribute::Junk => Some("spam"),
        NameAttribute::Archive => Some("archive"),
        NameAttribute::Extension(name) if name.eq_ignore_ascii_case(r"\Spam") => Some("spam"),
        _ => None,
    })
}

fn infer_folder_role(remote_name: &str, attrs: &[NameAttribute<'_>]) -> &'static str {
    if let Some(role) = server_folder_role(remote_name, attrs) {
        return role;
    }
    let lower = remote_name.to_lowercase();
    let name = lower
        .strip_prefix("[gmail]/")
        .or_else(|| lower.strip_prefix("[google mail]/"))
        .unwrap_or(&lower);
    match name {
        "sent" | "sent mail" | "sent items" | "sent messages" | "已发送" | "已发送邮件" => "sent",
        "draft" | "drafts" | "草稿" | "草稿箱" => "drafts",
        "trash" | "bin" | "deleted" | "deleted items" | "deleted messages" | "已删除" | "已删除邮件" | "废纸篓" => "trash",
        "junk" | "junk mail" | "junk email" | "spam" | "bulk mail" | "垃圾邮件" | "垃圾箱" => "spam",
        "archive" | "archives" | "all mail" | "归档" | "已归档" => "archive",
        _ if attrs.contains(&NameAttribute::All) => "archive",
        _ => "label",
    }
}

fn localized_folder_name(remote_name: &str, role: &str) -> String {
    match role {
        "inbox" => "收件箱".into(),
        "sent" => "已发送".into(),
        "drafts" => "草稿箱".into(),
        "trash" => "废纸篓".into(),
        "spam" => "垃圾邮件".into(),
        "archive" => "归档".into(),
        _ => remote_name
            .split('/')
            .last()
            .unwrap_or(remote_name)
            .to_string(),
    }
}

fn first_participant(addrs: Option<&mail_parser::Address<'_>>) -> Participant {
    if let Some(a) = addrs {
        if let Some(first) = a.first() {
            return addr_to_participant(first);
        }
    }
    Participant {
        name: "未知发件人".into(),
        email: String::new(),
    }
}

pub(super) fn collect_participants(addrs: Option<&mail_parser::Address<'_>>) -> Vec<Participant> {
    let Some(a) = addrs else { return vec![] };
    a.iter().map(addr_to_participant).collect()
}

fn addr_to_participant(addr: &Addr<'_>) -> Participant {
    let email = addr.address().unwrap_or("").to_string();
    let name = addr
        .name()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| email.clone());
    Participant { name, email }
}

fn addr_or_header_str(val: &mail_parser::HeaderValue<'_>) -> String {
    match val {
        mail_parser::HeaderValue::Text(s) => s.to_string(),
        mail_parser::HeaderValue::TextList(list) => list
            .iter()
            .map(|s| format!("<{s}>"))
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

fn build_snippet(text: &str, html: &str) -> String {
    let source = if !text.trim().is_empty() {
        text.to_string()
    } else {
        let mut out = String::new();
        let mut in_tag = false;
        for c in html.chars() {
            match c {
                '<' => in_tag = true,
                '>' => {
                    in_tag = false;
                    out.push(' ');
                }
                _ if !in_tag => out.push(c),
                _ => {}
            }
        }
        out
    };
    let normalized = source.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = normalized.chars().take(160).collect();
    if clipped.is_empty() {
        "(无正文)".into()
    } else {
        clipped
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_folders_with_system_words_keep_their_own_role() {
        for folder in ["Presentations", "Deleted Projects", "Archive/2025"] {
            assert_eq!(infer_folder_role(folder, &[]), "label", "{folder}");
        }
        assert_eq!(infer_folder_role("Deleted Messages", &[]), "trash");
        assert_eq!(infer_folder_role("Sent Items", &[]), "sent");
    }

    #[tokio::test]
    async fn imap_move_obeys_capabilities_and_stops_if_copy_fails() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        let copy = r#"UID COPY 7 "Trash""#;
        let store = r"UID STORE 7 +FLAGS.SILENT (\Deleted)";
        let expunge = "UID EXPUNGE 7";
        let native = r#"UID MOVE 7 "Trash""#;
        let cases: &[(&str, Option<&str>, bool, &[&str])] = &[
            ("UIDPLUS", None, true, &[copy, store, expunge]),
            ("UIDPLUS", Some(copy), false, &[copy]),
            ("UIDPLUS", Some(store), false, &[copy, store]),
            ("MOVE UIDPLUS", None, true, &[native]),
            ("IDLE", None, false, &[]),
        ];
        for &(capabilities, fail_on, should_succeed, expected) in cases {
            let (client, server) = tokio::io::duplex(4096);
            let task = tokio::spawn(async move {
                let (read, mut write) = tokio::io::split(server);
                let mut read = BufReader::new(read);
                let mut commands = Vec::new();
                let mut line = String::new();
                while read.read_line(&mut line).await.unwrap() > 0 {
                    let (tag, command) = line.trim().split_once(' ').unwrap();
                    commands.push(command.to_owned());
                    let response = if command == "CAPABILITY" {
                        format!("* CAPABILITY IMAP4rev1 {capabilities}\r\n{tag} OK capabilities\r\n")
                    } else if fail_on == Some(command) {
                        format!("{tag} NO command rejected\r\n")
                    } else {
                        format!("{tag} OK complete\r\n")
                    };
                    write.write_all(response.as_bytes()).await.unwrap();
                    line.clear();
                }
                commands
            });
            let mut session = async_imap::Client::new(Box::new(client) as BoxedStream)
                .login("fixture", "fixture")
                .await
                .map_err(|(error, _)| error)
                .unwrap();
            let result = match move_mode(&mut session).await {
                Ok(mode) => move_uids(&mut session, "7", "Trash", mode).await,
                Err(error) => Err(error),
            };
            drop(session);
            let commands = task.await.unwrap();
            assert_eq!(result.is_ok(), should_succeed, "{result:?}");
            assert_eq!(commands[1], "CAPABILITY");
            assert_eq!(&commands[2..], expected);
        }
    }

    #[test]
    fn special_use_wins_and_ambiguous_names_stay_custom() {
        let remote_folder = |name: &str, attrs: &[NameAttribute<'_>]| RemoteFolder {
            remote_name: name.into(),
            decoded_name: name.into(),
            role: infer_folder_role(name, attrs),
            server_role: server_folder_role(name, attrs).is_some(),
        };
        let mut folders = [
            remote_folder("Deleted Items", &[]),
            remote_folder("Messages/Recently Removed", &[NameAttribute::Trash]),
            remote_folder("Sent", &[]),
            remote_folder("Sent Items", &[]),
        ];
        resolve_folder_roles(&mut folders);
        assert_eq!(folders.map(|folder| folder.role), ["label", "trash", "label", "label"]);
    }

    #[tokio::test]
    async fn syncs_all_folders_and_streams_a_second_batch_without_uid_collisions() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let (client, server) = tokio::io::duplex(512 * 1024);
        let server = tokio::spawn(async move {
            let (rx, mut tx) = tokio::io::split(server);
            let mut rx = BufReader::new(rx);
            let mut folder = String::new();
            loop {
                let mut line = String::new();
                if rx.read_line(&mut line).await.unwrap() == 0 {
                    break;
                }
                let (tag, command) = line.trim().split_once(' ').unwrap();
                let mut response = String::new();
                let count = |f: &str| match f {
                    "INBOX" => 43,
                    "Sent" | "Folder13" => 1,
                    _ => 0,
                };
                if command.starts_with("LIST ") {
                    let folders = ["INBOX".to_string(), "Sent".to_string()]
                        .into_iter()
                        .chain((1..=13).map(|i| format!("Folder{i}")));
                    for f in folders {
                        response += &format!("* LIST () \"/\" \"{f}\"\r\n");
                    }
                } else if let Some(selected) = command.strip_prefix("EXAMINE ") {
                    folder = selected.trim_matches('"').into();
                    let n = count(&folder);
                    response += &format!(
                        "* {n} EXISTS\r\n* OK [UIDVALIDITY 7] epoch\r\n* OK [UIDNEXT {}] next\r\n",
                        n + 1
                    );
                } else if command.starts_with("UID FETCH") {
                    if command.contains("BODY.PEEK") {
                        let uids = command.split_whitespace().nth(2).unwrap().split(',');
                        for uid in uids {
                            let body=format!("From: {folder} <sender@example.invalid>\r\nTo: self@example.invalid\r\nReply-To: Desk <desk@example.invalid>, other@example.invalid\r\nSubject: {folder}-{uid}\r\nMessage-ID: <{folder}-{uid}@example.invalid>\r\n\r\nBody {folder} {uid}\r\n");
                            response += &format!(
                                "* {uid} FETCH (UID {uid} FLAGS () BODY[] {{{}}}\r\n{body})\r\n",
                                body.len()
                            );
                        }
                    } else {
                        for uid in 1..=count(&folder) {
                            response += &format!("* {uid} FETCH (UID {uid} FLAGS ())\r\n");
                        }
                    }
                } else if command.starts_with("LOGOUT") {
                    response += "* BYE logging out\r\n";
                } else {
                    assert!(command.starts_with("LOGIN"), "unexpected command {command}");
                }
                response += &format!("{tag} OK complete\r\n");
                tx.write_all(response.as_bytes()).await.unwrap();
                if command.starts_with("LOGOUT") {
                    break;
                }
            }
        });
        let client = async_imap::Client::new(Box::new(client) as BoxedStream);
        let session = client
            .login("self", "fixture")
            .await
            .map_err(|(e, _)| e)
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        db.seed_demo_if_empty().unwrap();
        let a = db.list_accounts().unwrap().remove(0);
        let count = sync_session(session, &db, &a.id, "self@example.invalid", Path::new("."))
            .await
            .unwrap();
        assert_eq!(count, 45);
        for folder in ["INBOX", "Sent", "Folder13"] {
            let local = db
                .list_folders(Some(&a.id))
                .unwrap()
                .into_iter()
                .find(|f| f.remote_name == folder)
                .unwrap();
            let id = format!("{}:imap:7:1", local.id);
            let msg = db.get_message_for_security(&id).unwrap().unwrap();
            assert_eq!(msg.subject, format!("{folder}-1"));
            let reply_to = msg.reply_to.unwrap();
            assert_eq!(reply_to[0].email, "desk@example.invalid");
            assert_eq!(reply_to[1].email, "other@example.invalid");
            assert!(msg.text_body.contains(&format!("Body {folder} 1")));
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn unchanged_folders_skip_the_flag_listing_until_the_server_reports_a_change() {
        use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let listings = Arc::new(AtomicUsize::new(0));
        let modseq = Arc::new(AtomicU64::new(5));
        let db = Database::open_in_memory().unwrap();
        db.seed_demo_if_empty().unwrap();
        let a = db.list_accounts().unwrap().remove(0);
        let mut synced = Vec::new();
        for round in 0..3 {
            if round == 2 {
                // Someone read message 1 elsewhere: the server's change counter moves.
                modseq.store(6, Ordering::SeqCst);
            }
            let (client, server) = tokio::io::duplex(64 * 1024);
            let (listings, modseq) = (listings.clone(), modseq.clone());
            let task = tokio::spawn(async move {
                let (rx, mut tx) = tokio::io::split(server);
                let mut rx = BufReader::new(rx);
                loop {
                    let mut line = String::new();
                    if rx.read_line(&mut line).await.unwrap() == 0 {
                        break;
                    }
                    let (tag, command) = line.trim().split_once(' ').unwrap();
                    let mut response = String::new();
                    if command.starts_with("LIST ") {
                        response += "* LIST () \"/\" \"INBOX\"\r\n";
                    } else if command.starts_with("EXAMINE ") {
                        response += &format!(
                            "* 2 EXISTS\r\n* OK [UIDVALIDITY 7] epoch\r\n* OK [UIDNEXT 3] next\r\n* OK [HIGHESTMODSEQ {}] modseq\r\n",
                            modseq.load(Ordering::SeqCst)
                        );
                    } else if command.starts_with("UID FETCH") {
                        if command.contains("BODY.PEEK") {
                            for uid in command.split_whitespace().nth(2).unwrap().split(',') {
                                let body = format!("From: a <a@example.invalid>\r\nSubject: s{uid}\r\nMessage-ID: <{uid}@example.invalid>\r\n\r\nBody {uid}\r\n");
                                response += &format!(
                                    "* {uid} FETCH (UID {uid} FLAGS () BODY[] {{{}}}\r\n{body})\r\n",
                                    body.len()
                                );
                            }
                        } else {
                            listings.fetch_add(1, Ordering::SeqCst);
                            let seen = if modseq.load(Ordering::SeqCst) > 5 {
                                "\\Seen"
                            } else {
                                ""
                            };
                            response += &format!(
                                "* 1 FETCH (UID 1 FLAGS ({seen}))\r\n* 2 FETCH (UID 2 FLAGS ())\r\n"
                            );
                        }
                    } else if command.starts_with("LOGOUT") {
                        response += "* BYE logging out\r\n";
                    }
                    response += &format!("{tag} OK complete\r\n");
                    tx.write_all(response.as_bytes()).await.unwrap();
                    if command.starts_with("LOGOUT") {
                        break;
                    }
                }
            });
            let session = async_imap::Client::new(Box::new(client) as BoxedStream)
                .login("self", "fixture")
                .await
                .map_err(|(e, _)| e)
                .unwrap();
            synced.push(
                sync_session(session, &db, &a.id, "self@example.invalid", Path::new("."))
                    .await
                    .unwrap(),
            );
            task.await.unwrap();
        }
        assert_eq!(synced, [2, 0, 0]);
        // Listed on the first sync and again once the counter moved; skipped in between.
        assert_eq!(listings.load(Ordering::SeqCst), 2);
        let inbox = db
            .list_folders(Some(&a.id))
            .unwrap()
            .into_iter()
            .find(|f| f.remote_name == "INBOX")
            .unwrap();
        let flags = db.imap_flags(&inbox.id, 7).unwrap();
        assert!(!flags[&1].0, "message 1 was read on the server");
        assert!(flags[&2].0, "message 2 is still unread");
    }

    #[test]
    fn decodes_chinese_imap_modified_utf7_folders() {
        assert_eq!(decode_mutf7("&XfJT0ZAB-"), "已发送");
        assert_eq!(decode_mutf7("&XfJSIJZk-"), "已删除");
        assert_eq!(decode_mutf7("&g0l6P3ux-"), "草稿箱");
        assert_eq!(decode_mutf7("A&-B"), "A&B");
        assert_eq!(decode_mutf7("INBOX"), "INBOX");
    }

    #[test]
    fn builds_tls_connector_without_panicking() {
        build_tls_connector().expect("TLS connector with explicit ring CryptoProvider");
    }
}
