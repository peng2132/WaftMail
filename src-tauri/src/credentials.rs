use keyring::Entry;
use serde::{Deserialize, Serialize};

#[cfg(windows)]
mod windows_store;
#[cfg(windows)]
pub use windows_store::{delete_secret, load_secret, save_secret};

const SERVICE_NAME: &str = "app.waftmail.desktop";
pub fn ai_endpoint(base: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(base.trim()).map_err(|_| "AI 服务地址无效")?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host().is_none()
        || !(url.scheme() == "https" || url.scheme() == "http" && loopback(&url))
    {
        return Err("AI 服务需使用 HTTPS，本机服务可使用 HTTP".into());
    }
    Ok(url)
}

fn loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain("localhost")) => true,
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        _ => false,
    }
}

pub fn local_ai(base: &str) -> bool {
    ai_endpoint(base).is_ok_and(|u| loopback(&u))
}

fn ai_entry(provider: &str, base: &str) -> Result<Entry, String> {
    use sha2::{Digest, Sha256};
    let parsed = ai_endpoint(base)?;
    let canonical = parsed
        .as_str()
        .trim_end_matches('/')
        .trim_end_matches("/chat/completions");
    let id = format!(
        "ai:{:x}",
        Sha256::digest(format!("{provider}\\n{canonical}").as_bytes())
    );
    Entry::new(SERVICE_NAME, &id).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSecret {
    pub password: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
    pub client_id: Option<String>,
}

#[cfg(not(windows))]
pub fn save_secret(account_id: &str, secret: &AccountSecret) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Keychain init failed: {e}"))?;
    let json = serde_json::to_string(secret).map_err(|e| e.to_string())?;
    entry
        .set_password(&json)
        .map_err(|e| format!("Failed to store credential in Keychain: {e}"))
}

#[cfg(not(windows))]
pub fn load_secret(account_id: &str) -> Result<AccountSecret, String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Keychain init failed: {e}"))?;
    let json = entry
        .get_password()
        .map_err(|e| format!("Credential not found in Keychain: {e}"))?;
    serde_json::from_str(&json).map_err(|e| format!("Corrupted credential payload: {e}"))
}

#[cfg(not(windows))]
pub fn delete_secret(account_id: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Keychain init failed: {e}"))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete Keychain credential: {e}")),
    }
}

pub fn save_ai_api_key(provider: &str, base: &str, api_key: &str) -> Result<(), String> {
    let entry = ai_entry(provider, base)?;
    entry
        .set_password(api_key)
        .map_err(|e| format!("Failed to store AI API key in the system credential store: {e}"))
}

pub fn load_ai_api_key(provider: &str, base: &str) -> Option<String> {
    let entry = ai_entry(provider, base).ok()?;
    entry
        .get_password()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn delete_ai_api_key(provider: &str, base: &str) -> Result<(), String> {
    let entry = ai_entry(provider, base)?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete AI API key: {e}")),
    }
}

/// The decision model's key is kept apart from the AI model's, even when both happen to
/// use the same service: either can be changed or removed without touching the other.
fn decision_entry(provider: &str, base: &str) -> Result<Entry, String> {
    use sha2::{Digest, Sha256};
    let parsed = ai_endpoint(base)?;
    let canonical = parsed.as_str().trim_end_matches('/');
    let id = format!(
        "decision:{:x}",
        Sha256::digest(format!("{provider}\n{canonical}").as_bytes())
    );
    Entry::new(SERVICE_NAME, &id).map_err(|e| e.to_string())
}

pub fn save_decision_api_key(provider: &str, base: &str, api_key: &str) -> Result<(), String> {
    decision_entry(provider, base)?
        .set_password(api_key)
        .map_err(|e| format!("Failed to store the decision model key in the system credential store: {e}"))
}

pub fn load_decision_api_key(provider: &str, base: &str) -> Option<String> {
    decision_entry(provider, base)
        .ok()?
        .get_password()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn delete_decision_api_key(provider: &str, base: &str) -> Result<(), String> {
    match decision_entry(provider, base)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete the decision model key: {e}")),
    }
}

fn translation_entry(provider: &str) -> Result<Entry, String> {
    Entry::new(SERVICE_NAME, &format!("translate:{provider}")).map_err(|e| e.to_string())
}

pub fn save_translation_api_key(provider: &str, api_key: &str) -> Result<(), String> {
    let entry = translation_entry(provider)?;
    entry
        .set_password(api_key)
        .map_err(|e| format!("Failed to store translation API key in the system credential store: {e}"))
}

pub fn load_translation_api_key(provider: &str) -> Option<String> {
    let entry = translation_entry(provider).ok()?;
    entry
        .get_password()
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn delete_translation_api_key(provider: &str) -> Result<(), String> {
    let entry = translation_entry(provider)?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete translation API key: {e}")),
    }
}

#[cfg(all(test, target_os = "linux"))]
#[test]
#[ignore = "requires an unlocked Secret Service session"]
fn linux_account_store_round_trips_credentials() {
    let account_id = format!("waftmail-test-{}", uuid::Uuid::new_v4());
    let token = "synthetic-refresh-token".repeat(200);
    let secret = AccountSecret {
        password: None,
        access_token: None,
        refresh_token: Some(token.clone()),
        expires_at: None,
        client_id: None,
    };

    save_secret(&account_id, &secret).expect("save to Secret Service");
    let restored = load_secret(&account_id);
    delete_secret(&account_id).expect("delete from Secret Service");

    assert_eq!(
        restored.expect("read from a fresh keyring entry").refresh_token,
        Some(token)
    );
    assert!(load_secret(&account_id).is_err());
}
