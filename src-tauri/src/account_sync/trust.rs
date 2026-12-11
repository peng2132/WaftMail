//! Trusting the certificate of a WebDAV device on the person's own network (issue #85).
//!
//! A NAS reached by its home address almost always presents a certificate it made itself, which
//! no public authority vouches for. For such devices only, Waft shows the certificate once and,
//! when the person trusts it, accepts exactly that certificate from then on, still checking that
//! the device holds its key. If the device ever presents a different certificate, Waft stops.

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The window recognises this message and shows the certificate instead of an error.
pub(super) const UNTRUSTED: &str = "这台设备使用自己签发的证书，需要确认后才能连接";
pub(super) const CHANGED: &str =
    "WebDAV 设备的证书已更换，同步已暂停。如果是你更换了 NAS 证书，请断开连接后重新连接";
pub(super) const NOT_HOME: &str = "只有家庭或办公室网络中的设备可以使用自签名证书";
const UNREACHABLE: &str = "无法读取这台设备的证书，请检查地址和网络";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CertificateInfo {
    host: String,
    /// SHA-256 of the certificate, lowercase hexadecimal.
    fingerprint: String,
    name: Option<String>,
    /// Milliseconds since the Unix epoch.
    expires: Option<i64>,
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

pub(super) fn fingerprint(der: &[u8]) -> String {
    Sha256::digest(der)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(super) fn is_fingerprint(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Accepts one certificate, identified by its fingerprint.
#[derive(Debug)]
struct Pinned {
    fingerprint: String,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if fingerprint(end_entity) == self.fingerprint {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::InvalidCertificate(
                CertificateError::ApplicationVerificationFailure,
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// Records the certificate a device presents, then ends the handshake. Nothing else is sent.
#[derive(Debug)]
struct Capture {
    seen: Mutex<Option<Vec<u8>>>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Capture {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        *self.seen.lock().unwrap_or_else(|err| err.into_inner()) = Some(end_entity.to_vec());
        Err(rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer))
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer))
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer))
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn config(verifier: Arc<dyn ServerCertVerifier>) -> Result<rustls::ClientConfig, String> {
    Ok(rustls::ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|_| UNREACHABLE)?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth())
}

/// TLS settings that accept only the certificate the person trusted.
pub(super) fn pinned_config(fingerprint: &str) -> Result<rustls::ClientConfig, String> {
    config(Arc::new(Pinned {
        fingerprint: fingerprint.to_owned(),
        provider: provider(),
    }))
}

/// Whether a failed request was stopped by certificate verification. The TLS error sits inside
/// I/O errors, which hide their contents from `source()`.
pub(super) fn rejected(error: &reqwest::Error) -> bool {
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(error) = current {
        if let Some(tls) = error.downcast_ref::<rustls::Error>() {
            return matches!(tls, rustls::Error::InvalidCertificate(_));
        }
        current = match error.downcast_ref::<std::io::Error>().and_then(|io| io.get_ref()) {
            Some(inner) => Some(inner),
            None => error.source(),
        };
    }
    false
}

/// Self-made certificates are only offered for devices at home or in the office, or on this Mac.
pub(super) async fn home_device(url: &reqwest::Url) -> bool {
    let (Some(host), Some(port)) = (url.host(), url.port_or_known_default()) else {
        return false;
    };
    crate::local_network::is_home_host(&host, port).await
}

/// Reads the certificate that a device on the person's network presents.
pub(super) async fn inspect(url: &reqwest::Url) -> Result<CertificateInfo, String> {
    let (Some(host), Some(port)) = (url.host(), url.port_or_known_default()) else {
        return Err(UNREACHABLE.into());
    };
    if !crate::local_network::is_home_host(&host, port).await {
        return Err(NOT_HOME.into());
    }
    let (address, server_name) = match host {
        url::Host::Ipv4(ip) => (ip.to_string(), ServerName::IpAddress(ip.into())),
        url::Host::Ipv6(ip) => (ip.to_string(), ServerName::IpAddress(ip.into())),
        url::Host::Domain(name) => (
            name.to_owned(),
            ServerName::try_from(name.to_owned()).map_err(|_| UNREACHABLE)?,
        ),
    };
    let capture = Arc::new(Capture {
        seen: Mutex::new(None),
        provider: provider(),
    });
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config(capture.clone())?));
    let tcp = tokio::time::timeout(
        Duration::from_secs(8),
        tokio::net::TcpStream::connect((address.as_str(), port)),
    )
    .await
    .map_err(|_| UNREACHABLE)?
    .map_err(|_| UNREACHABLE)?;
    let _ = tokio::time::timeout(Duration::from_secs(8), connector.connect(server_name, tcp)).await;
    let der = capture
        .seen
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take()
        .ok_or(UNREACHABLE)?;
    let (name, expires) = describe(&der);
    Ok(CertificateInfo {
        host: url.host_str().unwrap_or_default().to_owned(),
        fingerprint: fingerprint(&der),
        name,
        expires,
    })
}

/// Reads one DER element: its tag, its contents and what follows it.
fn element(input: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&first, rest) = rest.split_first()?;
    let (length, rest) = if first < 0x80 {
        (first as usize, rest)
    } else {
        let count = (first & 0x7f) as usize;
        if count == 0 || count > 3 || rest.len() < count {
            return None;
        }
        let length = rest[..count]
            .iter()
            .fold(0usize, |total, byte| total << 8 | *byte as usize);
        (length, &rest[count..])
    };
    (rest.len() >= length).then(|| (tag, &rest[..length], &rest[length..]))
}

/// The certificate's common name and expiry, for the person to recognise their device.
pub(super) fn describe(der: &[u8]) -> (Option<String>, Option<i64>) {
    let read = || -> Option<(Option<String>, Option<i64>)> {
        let (_, certificate, _) = element(der)?;
        let (_, tbs, _) = element(certificate)?;
        let mut fields = tbs;
        let (tag, _, rest) = element(fields)?;
        if tag == 0xa0 {
            fields = rest; // version
        }
        let (_, _, rest) = element(fields)?; // serial number
        let (_, _, rest) = element(rest)?; // signature algorithm
        let (_, _, rest) = element(rest)?; // issuer
        let (_, validity, rest) = element(rest)?;
        let (_, subject, _) = element(rest)?;
        let (_, _, after) = element(validity)?;
        let expires = element(after).and_then(|(tag, time, _)| parse_time(tag, time));
        Some((common_name(subject), expires))
    };
    read().unwrap_or((None, None))
}

fn common_name(mut subject: &[u8]) -> Option<String> {
    while let Some((_, set, rest)) = element(subject) {
        let mut attributes = set;
        while let Some((_, attribute, next)) = element(attributes) {
            let (_, oid, value) = element(attribute)?;
            if oid == [0x55, 0x04, 0x03] {
                let (_, text, _) = element(value)?;
                return std::str::from_utf8(text)
                    .ok()
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .map(str::to_owned);
            }
            attributes = next;
        }
        subject = rest;
    }
    None
}

fn parse_time(tag: u8, text: &[u8]) -> Option<i64> {
    let text = std::str::from_utf8(text).ok()?.strip_suffix('Z')?;
    let (year, rest) = match tag {
        0x17 if text.len() == 12 => {
            let short: i32 = text[..2].parse().ok()?;
            (if short < 50 { 2000 + short } else { 1900 + short }, &text[2..])
        }
        0x18 if text.len() == 14 => (text[..4].parse().ok()?, &text[4..]),
        _ => return None,
    };
    let part = |index: usize| rest.get(index..index + 2)?.parse::<u32>().ok();
    let date = chrono::NaiveDate::from_ymd_opt(year, part(0)?, part(2)?)?;
    let time = date.and_hms_opt(part(4)?, part(6)?, part(8)?)?;
    Some(time.and_utc().timestamp_millis())
}

#[cfg(test)]
pub(super) mod fixtures {
    pub(in crate::account_sync) const NAS_CERT: &[u8] = include_bytes!("fixtures/nas-cert.der");
    pub(in crate::account_sync) const NAS_KEY: &[u8] = include_bytes!("fixtures/nas-key.der");
    pub(in crate::account_sync) const OTHER_CERT: &[u8] = include_bytes!("fixtures/other-cert.der");
    pub(in crate::account_sync) const OTHER_KEY: &[u8] = include_bytes!("fixtures/other-key.der");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_a_self_made_nas_certificate() {
        let (name, expires) = describe(fixtures::NAS_CERT);
        assert_eq!(name.as_deref(), Some("DiskStation"));
        let expires = chrono::DateTime::from_timestamp_millis(expires.unwrap()).unwrap();
        assert_eq!(expires.format("%Y-%m-%d").to_string(), "2036-12-08");
        assert_eq!(
            fingerprint(fixtures::NAS_CERT),
            "7a5b58603c4383e2809344d54554b64a69b221bb1e6d853b516034fa4dac08de"
        );
        assert!(is_fingerprint(&fingerprint(fixtures::NAS_CERT)));
        assert!(!is_fingerprint("7A5B"));
        assert_eq!(describe(&[0x30, 0x03, 0x02]), (None, None), "damaged data reads as unknown");
    }

    #[test]
    fn reads_both_time_formats() {
        assert_eq!(
            parse_time(0x17, b"361208073922Z"),
            parse_time(0x18, b"20361208073922Z")
        );
        assert!(parse_time(0x17, b"991231235959Z").unwrap() < 0x7fff_ffff_000);
        assert_eq!(parse_time(0x18, b"20361308073922Z"), None);
    }
}
