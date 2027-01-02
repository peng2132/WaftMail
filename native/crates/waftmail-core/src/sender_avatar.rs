//! A sender controls the From address. It must never become a host we connect to,
//! even through a redirect, or a source of per-recipient subdomains for an icon lookup.

use crate::{http, providers::domain_icon::normalize_domain, Core};
use sha2::{Digest, Sha256};
use std::time::Duration;

const MAX_BYTES: usize = 128 * 1024;

#[derive(Clone, Eq, PartialEq, Hash)]
enum Source {
    Profile(sha2::digest::Output<Sha256>),
    Site(String),
}

/// Opaque request and cache key. Neither cache needs the original email address.
#[derive(Clone, Eq, PartialEq, Hash)]
pub struct SenderAvatar(Source);

impl SenderAvatar {
    /// Try the site first. A hit skips even computing the per-address Gravatar hash.
    pub fn sources(email: &str) -> impl Iterator<Item = Self> + '_ {
        public_sender(email).into_iter().flat_map(|(address, domain)| {
            let site = (!shared_mail_domain(&domain)).then_some(Self(Source::Site(domain)));
            site.into_iter().chain(std::iter::once_with(move || Self(Source::Profile(Sha256::digest(address.to_lowercase())))))
        })
    }

    pub fn is_site(&self) -> bool {
        matches!(self.0, Source::Site(_))
    }

    /// The complete request distinguishes providers and image sizes without putting
    /// a domain or the hash sent to Gravatar in a file name.
    pub fn cache_key(&self) -> String {
        format!("{:x}", Sha256::digest(self.url()))
    }

    fn url(&self) -> String {
        match &self.0 {
            Source::Profile(hash) => format!("https://gravatar.com/avatar/{hash:x}?s=80&d=404&r=g"),
            // Google's S2 endpoint redirects to this image service. Use the fixed HTTPS
            // endpoint directly so the client doesn't have to follow any redirects.
            Source::Site(domain) => format!(
                "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://{domain}&size=64"
            ),
        }
    }
}

fn public_sender(email: &str) -> Option<(&str, String)> {
    let address = email.trim();
    let (local, host) = address.split_once('@')?;
    if local.is_empty()
        || local.len() > 64
        || address.len() > 254
        || address.chars().any(|c| c.is_whitespace() || c.is_control())
        || host.contains('@')
        || host.ends_with('.')
    {
        return None;
    }
    let ascii = normalize_domain(host)?;
    let domain = psl::domain(ascii.as_bytes())?;
    // Private suffixes can put a unique tenant identifier in the registrable part.
    if domain.suffix().typ() != Some(psl::Type::Icann) || ascii.ends_with(".onion") {
        return None;
    }
    Some((address, std::str::from_utf8(domain.as_bytes()).ok()?.to_owned()))
}

// A webmail provider's logo would make unrelated people look like the provider.
fn shared_mail_domain(domain: &str) -> bool {
    matches!(
        domain,
        "gmail.com"
            | "googlemail.com"
            | "outlook.com"
            | "hotmail.com"
            | "live.com"
            | "msn.com"
            | "icloud.com"
            | "me.com"
            | "mac.com"
            | "yahoo.com"
            | "yahoo.co.jp"
            | "fastmail.com"
            | "proton.me"
            | "protonmail.com"
            | "pm.me"
            | "qq.com"
            | "foxmail.com"
            | "163.com"
            | "126.com"
            | "yeah.net"
            | "sina.com"
            | "sohu.com"
            | "aliyun.com"
            | "139.com"
    )
}

impl Core {
    /// Mail-runtime HTTP only. The UI owns consent, eligibility and thumbnail caching.
    pub fn sender_avatar(&self, request: SenderAvatar) -> impl std::future::Future<Output = Option<Vec<u8>>> + Send + 'static {
        let running = self.mail_started();
        async move {
            if !running {
                return None;
            }
            tauri::async_runtime::spawn(async move {
                // Waft's shared, non-redirecting client follows the user's proxy settings.
                let response = http::direct()
                    .ok()?
                    .get(request.url())
                    .header("Accept", "image/png, image/jpeg, image/webp")
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await
                    .ok()?;
                picture(response).await
            })
            .await
            .ok()
            .flatten()
        }
    }
}

async fn picture(mut response: reqwest::Response) -> Option<Vec<u8>> {
    if response.status() != reqwest::StatusCode::OK || response.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn urls(email: &str) -> Vec<String> {
        SenderAvatar::sources(email).map(|key| key.url()).collect()
    }

    #[test]
    fn site_precedes_the_address_specific_profile() {
        let both = urls(" MyEmailAddress@example.COM ");
        assert_eq!(both.len(), 2);
        assert!(both[0].starts_with("https://t2.gstatic.com/faviconV2?"));
        assert!(both[0].ends_with("&url=https://example.com&size=64"));
        assert_eq!(both[1], "https://gravatar.com/avatar/84059b07d4be67b806386c0aad8070a23f18836bbaae342275dc0a83414c32ee?s=80&d=404&r=g");
        let other = urls("other+tag@unique.mail.example.com");
        assert_eq!(both[0], other[0]);
        assert_ne!(both[1], other[1]);
        assert!(urls("a@sub.example.co.uk")[0].contains("https://example.co.uk&"));
        assert!(urls("a@bücher.de")[0].contains("https://xn--bcher-kva.de&"));
    }

    #[test]
    fn no_external_lookup_for_non_public_or_ambiguous_addresses() {
        for address in [
            "local",
            "a@localhost",
            "a@corp.local",
            "a@127.0.0.1",
            "a@[::1]",
            "a@intranet.invalid",
            "a@co.uk",
            "a@foo.github.io",
            "a@abc.onion",
            "a@site.test",
            "a@site.example",
            "a@https://example.org",
            "a@example.com/?leak",
            "a@b@example.org",
            "a @example.com",
            "@example.com",
        ] {
            assert!(urls(address).is_empty(), "{address}");
        }
    }

    #[test]
    fn a_webmail_user_can_have_a_profile_but_never_the_provider_logo() {
        for domain in ["gmail.com", "outlook.com", "qq.com", "163.com", "icloud.com"] {
            let address = format!("someone@{domain}");
            let profiles = urls(&address);
            assert_eq!(profiles.len(), 1);
            assert!(profiles[0].starts_with("https://gravatar.com/avatar/"));
            assert!(!profiles[0].contains(domain));
        }
    }

    #[tokio::test]
    async fn reject_redirects_and_bound_both_sized_and_streamed_responses() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        async fn read(headers: &str, n: usize) -> Option<Vec<u8>> {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let reply = format!("HTTP/1.1 {headers}\r\nConnection: close\r\n\r\n");
            tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                socket.read(&mut [0; 1024]).await.unwrap();
                socket.write_all(reply.as_bytes()).await.unwrap();
                let _ = socket.write_all(&vec![1; n]).await;
            });
            let response = http::direct().unwrap().get(format!("http://{addr}/")).timeout(Duration::from_secs(3)).send().await.unwrap();
            picture(response).await
        }

        assert_eq!(read("200 OK\r\nContent-Length: 3", 3).await, Some(vec![1; 3]));
        assert!(read("302 Found\r\nLocation: /elsewhere", 3).await.is_none());
        assert!(read("404 Not Found", 3).await.is_none());
        assert!(read(&format!("200 OK\r\nContent-Length: {}", MAX_BYTES + 1), MAX_BYTES + 1).await.is_none());
        assert!(read("200 OK", MAX_BYTES + 1).await.is_none());
    }
}
