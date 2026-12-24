use crate::credentials::{load_secret, AccountSecret};
use crate::db::Database;
use crate::models::{Account, AuthMethod, ProviderKind};
use crate::net_proxy::Via;
use super::{gmail, graph, imap, oauth};

pub(crate) const NAME_TAKEN: &str = "已有同名的文件夹";

pub(crate) fn check_leaf_name(name: &str, delimiter: Option<&str>) -> Result<(), String> {
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err("请输入有效的标签名称".into());
    }
    if delimiter.is_some_and(|separator| name.contains(separator)) {
        return Err("新名称不能包含文件夹分隔符".into());
    }
    Ok(())
}

pub(super) fn replace_leaf(path: &str, name: &str, delimiter: Option<&str>) -> String {
    delimiter.and_then(|sep| path.rsplit_once(sep).map(|(parent, _)| (parent, sep)))
        .map_or_else(|| name.to_owned(), |(parent, sep)| format!("{parent}{sep}{name}"))
}

pub(super) fn resource_url(base: &str, parts: &[&str]) -> Result<url::Url, String> {
    let mut url = url::Url::parse(base).map_err(|e| e.to_string())?;
    url.path_segments_mut().map_err(|_| "邮箱服务地址无效")?.pop_if_empty().extend(parts);
    Ok(url)
}

pub(crate) async fn edit_label(db: &Database, folder_id: &str, name: Option<&str>) -> Result<(), String> {
    let folder = db.label_target(folder_id)?;
    if folder.is_system {
        return Err("系统标签只能隐藏".into());
    }
    let name = name.map(str::trim);
    if let Some(name) = name {
        check_leaf_name(name, None)?;
    }
    let account = managed_account(db, &folder.account_id)?;
    let mut secret = load_secret(&account.id)?;
    let via = crate::net_proxy::via(&account.id);
    match (&account.provider, &account.auth_method) {
        (ProviderKind::Gmail | ProviderKind::Outlook, AuthMethod::Oauth) => {
            let token = oauth::ensure_fresh_access_token(db, &account.id, &account.provider, &mut secret).await?;
            let server_name = if account.provider == ProviderKind::Gmail {
                gmail::edit_label(via, &token, &folder.remote_name, name).await?
            } else {
                graph::edit_folder(via, &token, &folder.remote_name, name).await?
            };
            db.update_catalog_label(&account.id, &folder.remote_name, server_name.as_deref())
        }
        _ => {
            let mut session = open_imap(via, &account, &secret).await?;
            let result = imap::edit_folder(
                &mut session, db, &account.id, &folder.remote_name, name, imap::is_gmail_host(&account.server_config),
            ).await;
            if result.is_ok() {
                imap::close(Some(session)).await;
            }
            result
        }
    }
}

/// Makes a folder (a label in Gmail) that is in no other one, on the server and then here.
/// Returns its ID.
pub(crate) async fn create_label(db: &Database, account_id: &str, name: &str) -> Result<String, String> {
    let name = name.trim();
    check_leaf_name(name, None)?;
    let account = managed_account(db, account_id)?;
    let mut secret = load_secret(&account.id)?;
    let via = crate::net_proxy::via(&account.id);
    match (&account.provider, &account.auth_method) {
        (ProviderKind::Gmail | ProviderKind::Outlook, AuthMethod::Oauth) => {
            let token = oauth::ensure_fresh_access_token(db, &account.id, &account.provider, &mut secret).await?;
            if account.provider == ProviderKind::Gmail {
                gmail::create_label(via, db, &account.id, &token, name).await
            } else {
                graph::create_folder(via, db, &account.id, &token, name).await
            }
        }
        _ => {
            let mut session = open_imap(via, &account, &secret).await?;
            let result = imap::create_folder(&mut session, db, &account.id, name).await;
            if result.is_ok() {
                imap::close(Some(session)).await;
            }
            result
        }
    }
}

/// The account, if its server has folders that can be changed.
fn managed_account(db: &Database, id: &str) -> Result<Account, String> {
    let account = db.get_account(id)?.ok_or("账号不存在")?;
    if account.provider == ProviderKind::Demo || account.server_config.pop3.is_some() {
        return Err("此账号不支持管理服务器标签".into());
    }
    Ok(account)
}

async fn open_imap(via: Via, account: &Account, secret: &AccountSecret) -> Result<imap::ImapSession, String> {
    let (credential, use_oauth) = if let Some(password) = secret.password.as_deref() {
        (password, false)
    } else {
        (secret.access_token.as_deref().ok_or("钥匙串中未找到密码或授权令牌")?, true)
    };
    imap::connect_imap(via, &account.server_config, &account.email, credential, use_oauth).await
}

/// The folder a mail service says it made.
pub(super) async fn created_folder(
    answer: Result<reqwest::Response, reqwest::Error>,
) -> Result<serde_json::Value, String> {
    let answer = answer.map_err(|e| e.to_string())?;
    if answer.status() == 409 {
        return Err(NAME_TAKEN.into());
    }
    answer.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())
}
