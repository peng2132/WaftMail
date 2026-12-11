//! Recognises new sign-in mail: a one-time code, or a link that signs the reader in.
//!
//! Only the decision lives here, so it can be tested without a mailbox or a screen. The
//! notch that shows the result is in `sign_in_notch`.

use crate::models::SenderDomainAuth;
use reqwest::Url;

/// A sign-in letter that has just arrived in an inbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SignInMail {
    pub message_id: String,
    pub account_id: String,
    /// Who sent it, as the reader knows them: the display name, else the sender's site.
    pub sender: String,
    pub sender_email: String,
    /// The one-time code, exactly as it should be pasted.
    pub code: Option<String>,
    /// A link that signs the reader in, on the sender's own site. Set only without a code.
    pub link: Option<String>,
    /// When the provider received it, in milliseconds.
    pub received_at: i64,
}

/// A code older than this has most likely expired, or was already used on another device.
pub(crate) const FRESH_FOR_MS: i64 = 10 * 60 * 1000;

/// Words that say a letter is about signing in. Lower case.
const SIGN_IN: &[&str] = &[
    "sign in", "sign-in", "signin", "log in", "log-in", "login", "magic link",
    "登录", "登入", "登錄", "ログイン", "サインイン",
    "connexion", "se connecter", "connectez-vous",
    "iniciar sesión", "inicia sesión", "inicio de sesión", "acceder",
];

/// Letters about an account's safety mention signing in too, but their links are not the
/// way in. Password resets stay in the mailbox, where the reader can look before acting.
const NOT_A_SIGN_IN_LINK: &[&str] = &[
    "new sign-in", "new sign in", "new login", "new log-in", "sign-in attempt", "login attempt",
    "unusual", "suspicious", "reset your password", "password reset", "security alert",
    "新设备", "新設備", "异地", "異地", "登录提醒", "登入提醒", "安全提醒", "重置密码", "找回密码", "重設密碼",
    "新しいデバイス", "パスワードの再設定", "不審",
    "nouvelle connexion", "réinitialiser", "inhabituelle",
    "nuevo inicio de sesión", "restablecer", "inusual",
];

/// In a subject, any mention of a password marks a letter about the account, not a way in.
/// A magic-link letter may still say in its body that no password is needed.
const NOT_A_SIGN_IN_SUBJECT: &[&str] = &["password", "密码", "密碼", "パスワード", "mot de passe", "contraseña"];

fn mentions(text: &str, words: &[&str]) -> bool {
    let lower = text.to_lowercase();
    words.iter().any(|word| {
        lower.match_indices(word).any(|(at, _)| {
            // Latin words must stand alone: "login" is not part of "blogin".
            let ascii = word.is_ascii();
            let before = lower[..at].chars().next_back();
            let after = lower[at + word.len()..].chars().next();
            !ascii
                || (!before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric))
        })
    })
}

/// Whether a letter is worth reading for a sign-in link at all. Cheap, so it can run on
/// every incoming letter before the body is parsed.
pub(crate) fn may_hold_sign_in_link(subject: &str, preview: &str) -> bool {
    (mentions(subject, SIGN_IN) || mentions(preview, SIGN_IN))
        && !mentions(subject, NOT_A_SIGN_IN_LINK)
        && !mentions(subject, NOT_A_SIGN_IN_SUBJECT)
}

/// A one-time sign-in link carries a token. A plain address of a sign-in page does not
/// sign anyone in, so it is not offered.
fn carries_token(url: &Url) -> bool {
    let query = url.query().unwrap_or_default();
    query.len() >= 16 || url.path_segments().is_some_and(|mut parts| parts.any(|part| part.len() >= 16))
}

fn site(domain: &str) -> String {
    crate::security::organizational_domain(&domain.trim_end_matches('.').to_ascii_lowercase())
}

/// The sign-in link of a letter from `from_email`: a secure link on the sender's own site
/// that the letter presents as the way to sign in. `None` when there is no such link or
/// when more than one would fit.
pub(crate) fn sign_in_link(subject: &str, text: &str, html: &str, from_email: &str) -> Option<String> {
    if !may_hold_sign_in_link(subject, text) {
        return None;
    }
    if mentions(subject, NOT_A_SIGN_IN_LINK) || mentions(text, NOT_A_SIGN_IN_LINK) || mentions(html, NOT_A_SIGN_IN_LINK) {
        return None;
    }
    let sender_site = site(from_email.rsplit_once('@')?.1);
    let links = crate::security::extract_links(html, text);
    let has_html = !html.trim().is_empty();
    let mut found: Option<Url> = None;
    for link in &links {
        let Ok(url) = Url::parse(&link.href) else { continue };
        let labelled = mentions(&link.display, SIGN_IN);
        // In an HTML letter the button says what it does. A plain-text letter has no
        // labels, so its one link on the sender's site is the way in.
        if (has_html && !labelled) || url.scheme() != "https" || !carries_token(&url) {
            continue;
        }
        if url.host_str().is_none_or(|host| site(host) != sender_site)
            || crate::security::link_open_warning(&url, &link.display).is_some()
        {
            continue;
        }
        match &found {
            Some(earlier) if earlier != &url => return None,
            _ => found = Some(url),
        }
    }
    found.map(String::from)
}

/// Whether the reader's provider, or the sender's own signature, vouches for the sender.
/// Only then does the notch offer to open a sign-in link.
pub(crate) fn opens_link(auth: &SenderDomainAuth) -> bool {
    matches!(auth, SenderDomainAuth::ProviderDmarcPass | SenderDomainAuth::AlignedDkimPass)
}

/// The sign-in mail a new letter holds, if any.
#[allow(clippy::too_many_arguments)]
pub(crate) fn sign_in_mail(
    message_id: &str,
    account_id: &str,
    from_name: &str,
    from_email: &str,
    subject: &str,
    text: &str,
    html: &str,
    preview: &str,
    code: Option<&str>,
) -> Option<SignInMail> {
    let link = if code.is_none() && may_hold_sign_in_link(subject, preview) {
        sign_in_link(subject, text, html, from_email)
    } else {
        None
    };
    if code.is_none() && link.is_none() {
        return None;
    }
    let name = from_name.trim();
    let sender = if name.is_empty() || name.contains('@') {
        from_email.rsplit_once('@').map_or_else(|| from_email.to_owned(), |(_, domain)| site(domain))
    } else {
        name.to_owned()
    };
    Some(SignInMail {
        message_id: message_id.to_owned(),
        account_id: account_id.to_owned(),
        sender,
        sender_email: from_email.to_owned(),
        code: code.map(str::to_owned),
        link,
        received_at: 0,
    })
}

/// Splits the newest mail that is still fresh from the rest. Several sign-in letters at
/// once usually mean the reader asked again: the newest one is the one that works.
pub(crate) fn newest_fresh(mut mails: Vec<SignInMail>, now: i64) -> (Option<SignInMail>, Vec<SignInMail>) {
    let fresh = |mail: &SignInMail| {
        mail.received_at <= now + 5 * 60 * 1000 && now - mail.received_at <= FRESH_FOR_MS
    };
    let newest = mails
        .iter()
        .enumerate()
        .filter(|(_, mail)| fresh(mail))
        .max_by_key(|(_, mail)| mail.received_at)
        .map(|(at, _)| at);
    let chosen = newest.map(|at| mails.remove(at));
    (chosen, mails)
}

/// The code as it is easiest to read: digits in groups of three or four.
pub(crate) fn readable_code(code: &str) -> String {
    if !code.chars().all(|c| c.is_ascii_digit()) || code.len() < 6 {
        return code.to_owned();
    }
    let group = if code.len() % 4 == 0 && code.len() % 3 != 0 { 4 } else { 3 };
    code.as_bytes()
        .chunks(group)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mail(at: i64) -> SignInMail {
        SignInMail {
            message_id: format!("m{at}"),
            account_id: "a".into(),
            sender: "Polar".into(),
            sender_email: "no-reply@polar.example".into(),
            code: Some("482913".into()),
            link: None,
            received_at: at,
        }
    }

    const BUTTON: &str = r#"<p>Hi,</p><p><a href="https://app.northwind.example/auth/verify?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in to Northwind</a></p>
        <p><a href="https://northwind.example/help">Help centre</a></p>"#;

    #[test]
    fn a_labelled_sign_in_button_on_the_senders_site_is_the_link() {
        assert_eq!(
            sign_in_link("Your sign-in link", "", BUTTON, "hello@northwind.example").as_deref(),
            Some("https://app.northwind.example/auth/verify?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY")
        );
        let zh = r#"<a href="https://www.example.cn/m/Q2hhbmdlTWVQbGVhc2UxMjM0NTY">点击登录</a>"#;
        assert!(sign_in_link("登录 Example", "", zh, "noreply@mail.example.cn").is_some());
        let ja = r#"<a href="https://example.jp/login?t=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">ログインする</a>"#;
        assert!(sign_in_link("ログインリンク", "", ja, "info@example.jp").is_some());
    }

    #[test]
    fn a_plain_text_letter_offers_its_one_link_on_the_senders_site() {
        let text = "Use this link to log in:\nhttps://northwind.example/l/Q2hhbmdlTWVQbGVhc2UxMjM0NTY\nIt expires in 15 minutes.";
        assert!(sign_in_link("Log in to Northwind", text, "", "hello@northwind.example").is_some());
    }

    #[test]
    fn links_elsewhere_unlabelled_insecure_or_without_a_token_are_not_offered() {
        let elsewhere = r#"<a href="https://track.mailer.example/c/Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in</a>"#;
        assert_eq!(sign_in_link("Sign in", "", elsewhere, "hello@northwind.example"), None);
        let insecure = r#"<a href="http://northwind.example/auth?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in</a>"#;
        assert_eq!(sign_in_link("Sign in", "", insecure, "hello@northwind.example"), None);
        let page = r#"<a href="https://northwind.example/login">Sign in</a>"#;
        assert_eq!(sign_in_link("Sign in", "", page, "hello@northwind.example"), None);
        let unlabelled = r#"<a href="https://northwind.example/auth?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Click here</a>"#;
        assert_eq!(sign_in_link("Sign in", "", unlabelled, "hello@northwind.example"), None);
        let lookalike = r#"<a href="https://northwind.example.evil.example/auth?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in</a>"#;
        assert_eq!(sign_in_link("Sign in", "", lookalike, "hello@northwind.example"), None);
    }

    #[test]
    fn two_different_sign_in_links_are_ambiguous() {
        let two = r#"<a href="https://northwind.example/a?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in</a>
            <a href="https://northwind.example/b?token=QW5vdGhlclRva2VuMTIzNDU2Nzg">Log in on the web</a>"#;
        assert_eq!(sign_in_link("Sign in", "", two, "hello@northwind.example"), None);
        let same_twice = format!("{BUTTON}{BUTTON}");
        assert!(sign_in_link("Sign in", "", &same_twice, "hello@northwind.example").is_some());
    }

    #[test]
    fn security_notices_and_password_resets_are_not_sign_in_links() {
        let link = r#"<a href="https://northwind.example/a?token=Q2hhbmdlTWVQbGVhc2UxMjM0NTY">Sign in</a>"#;
        for subject in ["New sign-in from a Mac", "Reset your password", "检测到新设备登录", "パスワードの再設定"] {
            assert_eq!(sign_in_link(subject, "", link, "hello@northwind.example"), None, "{subject}");
        }
        assert_eq!(sign_in_mail("m", "a", "", "news@blog.example", "Weekly digest", "blogin is fun", "", "", None), None);
    }

    #[test]
    fn only_a_provider_or_the_senders_own_signature_opens_a_link() {
        use SenderDomainAuth::*;
        assert!(opens_link(&ProviderDmarcPass));
        assert!(opens_link(&AlignedDkimPass));
        assert!(!opens_link(&ProviderDmarcFail));
        assert!(!opens_link(&Unknown));
    }

    #[test]
    fn a_code_is_kept_as_typed_and_the_sender_named_as_the_reader_knows_them() {
        let found = sign_in_mail("m", "a", "Polar", "no-reply@polar.example", "Your code", "", "", "", Some("482913")).unwrap();
        assert_eq!((found.code.as_deref(), found.link, found.sender.as_str()), (Some("482913"), None, "Polar"));
        let unnamed = sign_in_mail("m", "a", "no-reply@mail.polar.example", "no-reply@mail.polar.example", "", "", "", "", Some("1234")).unwrap();
        assert_eq!(unnamed.sender, "polar.example");
    }

    #[test]
    fn the_newest_fresh_code_is_shown_and_older_or_stale_ones_are_left() {
        let now = 1_000_000_000;
        let (shown, left) = newest_fresh(vec![mail(now - 60_000), mail(now - 5_000), mail(now - FRESH_FOR_MS - 1)], now);
        assert_eq!(shown.unwrap().received_at, now - 5_000);
        assert_eq!(left.len(), 2);
        let (shown, left) = newest_fresh(vec![mail(now - 3 * 60 * 60 * 1000)], now);
        assert!(shown.is_none());
        assert_eq!(left.len(), 1);
    }

    #[test]
    fn codes_are_grouped_for_reading_and_left_alone_otherwise() {
        assert_eq!(readable_code("482913"), "482 913");
        assert_eq!(readable_code("12345678"), "1234 5678");
        assert_eq!(readable_code("123456789"), "123 456 789");
        assert_eq!(readable_code("8241"), "8241");
        assert_eq!(readable_code("G-482913"), "G-482913");
    }
}
