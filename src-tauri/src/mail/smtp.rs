use crate::models::{ComposeRequest, SendOutcome, SendResponse, ServerConfig};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use futures::future::select_ok;
use lettre::message::{header, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, DEFAULT_MECHANISMS};
use lettre::transport::smtp::client::{AsyncSmtpConnection, TlsParameters};
use lettre::transport::smtp::extension::ClientId;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use std::time::Duration;
use tokio::net::{lookup_host, TcpStream};
use tokio::time::{timeout, timeout_at, Instant};

const SMTP_CHECK_TIMEOUT: Duration = Duration::from_secs(12);

pub fn build_rfc5322_message(
    from_name: &str,
    from_email: &str,
    req: &ComposeRequest,
) -> Result<Message, String> {
    build_mime(from_name, from_email, req, false)
}

// Gmail needs Bcc in its API request; the private IMAP copy keeps it for the sender.
pub(crate) fn build_mime(
    from_name: &str,
    from_email: &str,
    req: &ComposeRequest,
    keep_bcc: bool,
) -> Result<Message, String> {
    let from_mbox: Mailbox = match format!("{from_name} <{from_email}>").parse() {
        Ok(m) => m,
        Err(_) => from_email
            .parse()
            .map_err(|e| format!("发件人地址格式错误: {e}"))?,
    };

    let mut builder = Message::builder().from(from_mbox).subject(&req.subject);

    if keep_bcc {
        builder = builder.keep_bcc();
    }
    for addr in &req.to {
        let mb = addr
            .trim()
            .parse::<Mailbox>()
            .map_err(|_| format!("收件地址格式错误: {addr}"))?;
        builder = builder.to(mb);
    }
    for addr in &req.cc {
        let mb = addr
            .trim()
            .parse::<Mailbox>()
            .map_err(|_| format!("收件地址格式错误: {addr}"))?;
        builder = builder.cc(mb);
    }
    for addr in &req.bcc {
        let mb = addr
            .trim()
            .parse::<Mailbox>()
            .map_err(|_| format!("收件地址格式错误: {addr}"))?;
        builder = builder.bcc(mb);
    }
    if let Some(ref reply_to) = req.in_reply_to {
        if !reply_to.is_empty() {
            builder = builder.in_reply_to(reply_to.clone());
        }
    }
    if let Some(ref refs) = req.references {
        if !refs.is_empty() {
            builder = builder.references(refs.clone());
        }
    }

    let alt_part = MultiPart::alternative()
        .singlepart(SinglePart::plain(req.text_body.clone()))
        .singlepart(SinglePart::html(req.html_body.clone()));

    let email_msg = if req.attachments.is_empty() {
        builder.multipart(alt_part)
    } else {
        let mut mixed = MultiPart::mixed().multipart(alt_part);
        for att in &req.attachments {
            let bytes = BASE64
                .decode(&att.data_base64)
                .map_err(|_| format!("无法读取附件 {}", att.filename))?;
            let ct = att
                .mime_type
                .parse()
                .map_err(|_| format!("附件类型无效: {}", att.filename))?;
            mixed = mixed.singlepart(Attachment::new(att.filename.clone()).body(bytes, ct));
        }
        builder.multipart(mixed)
    };

    email_msg.map_err(|e| format!("构建邮件 MIME 失败: {e}"))
}

pub async fn test_smtp_connection(
    cfg: &ServerConfig,
    email: &str,
    password: &str,
) -> Result<String, String> {
    let connection = connect_and_authenticate_smtp(cfg, email, password).await?;
    Ok(finish_smtp_check(connection, cfg).await)
}

async fn connect_and_authenticate_smtp(
    cfg: &ServerConfig,
    email: &str,
    password: &str,
) -> Result<AsyncSmtpConnection, String> {
    let host = &cfg.smtp_host;
    if host.trim().is_empty() {
        return Err("缺少 SMTP 主机地址".into());
    }
    let hello_name = ClientId::Domain("[127.0.0.1]".into());
    let tls = TlsParameters::new(host.clone()).map_err(|e| format!("创建 SMTP 连接失败: {e}"))?;
    let starttls = cfg.smtp_tls == "starttls" || cfg.smtp_port == 587;
    let mut connection = AsyncSmtpConnection::connect_tokio1(
        (host.as_str(), cfg.smtp_port),
        Some(SMTP_CHECK_TIMEOUT),
        &hello_name,
        (!starttls).then(|| tls.clone()),
        None,
    )
    .await
    .map_err(smtp_verification_error)?;
    if starttls {
        connection
            .starttls(tls, &hello_name)
            .await
            .map_err(smtp_verification_error)?;
    }
    authenticate_smtp(connection, email, password).await
}

async fn authenticate_smtp(
    mut connection: AsyncSmtpConnection,
    email: &str,
    password: &str,
) -> Result<AsyncSmtpConnection, String> {
    let credentials = Credentials::new(email.to_owned(), password.to_owned());
    let response = connection
        .auth(DEFAULT_MECHANISMS, &credentials)
        .await
        .map_err(smtp_verification_error)?;
    if !response.has_code(235) {
        return Err(format!("SMTP 验证失败: AUTH {}", response.code()));
    }
    Ok(connection)
}

async fn finish_smtp_check(mut connection: AsyncSmtpConnection, cfg: &ServerConfig) -> String {
    // AUTH already proved the credentials work. Closing the session is best effort.
    let _ = timeout(Duration::from_secs(1), connection.quit()).await;
    format!("SMTP {}:{} 握手与认证正常", cfg.smtp_host, cfg.smtp_port)
}

fn smtp_verification_error(error: lettre::transport::smtp::Error) -> String {
    super::tls::connection_error("SMTP", "验证失败", &error)
}

enum StartTlsCheckError {
    RetryWithImplicitTls(String),
    Other(String),
}

fn smtp_check_error(error: lettre::transport::smtp::Error) -> StartTlsCheckError {
    StartTlsCheckError::Other(smtp_verification_error(error))
}

fn smtp_pre_auth_error(error: lettre::transport::smtp::Error) -> StartTlsCheckError {
    // Lettre reports EOF during a reply this way. Leave malformed replies, explicit
    // rejections and TLS errors on their original paths.
    if error.is_response()
        && std::error::Error::source(&error).is_some_and(|source| source.to_string() == "incomplete response")
    {
        return StartTlsCheckError::RetryWithImplicitTls(error.to_string());
    }
    smtp_check_error(error)
}

async fn check_smtp_starttls(
    cfg: &ServerConfig,
    email: &str,
    password: &str,
) -> Result<String, StartTlsCheckError> {
    let host = &cfg.smtp_host;
    let endpoint = format!("{host}:{}", cfg.smtp_port);
    let dial_deadline = Instant::now() + SMTP_CHECK_TIMEOUT;
    let addresses: Vec<_> = timeout_at(dial_deadline, lookup_host((host.as_str(), cfg.smtp_port)))
        .await
        .map_err(|_| StartTlsCheckError::Other(format!("SMTP {host} DNS 查询超时")))?
        .map_err(|e| StartTlsCheckError::Other(format!("SMTP {host} DNS 查询失败: {e}")))?
        .collect();
    if addresses.is_empty() {
        return Err(StartTlsCheckError::Other(format!("SMTP {host} 未解析到地址")));
    }

    // Give reachable IPv4 and IPv6 addresses a chance within the same TCP deadline.
    let connects = addresses.into_iter().map(|address| Box::pin(TcpStream::connect(address)));
    let (stream, _) = timeout_at(dial_deadline, select_ok(connects))
        .await
        .map_err(|_| StartTlsCheckError::RetryWithImplicitTls("连接超时".into()))?
        .map_err(|e| StartTlsCheckError::RetryWithImplicitTls(e.to_string()))?;
    let _ = stream.set_nodelay(true);

    let verification = async {
        let hello_name = ClientId::Domain("[127.0.0.1]".into());
        let mut connection = AsyncSmtpConnection::connect_with_transport(Box::new(stream), &hello_name)
            .await
            .map_err(smtp_pre_auth_error)?;
        let tls = TlsParameters::new(host.clone()).map_err(smtp_check_error)?;
        connection.starttls(tls, &hello_name).await.map_err(smtp_pre_auth_error)?;
        authenticate_smtp(connection, email, password)
            .await
            .map_err(StartTlsCheckError::Other)
    };
    let connection = timeout(SMTP_CHECK_TIMEOUT, verification)
        .await
        .map_err(|_| StartTlsCheckError::Other(format!("SMTP {endpoint} 验证超时")))??;
    Ok(finish_smtp_check(connection, cfg).await)
}

pub(crate) async fn test_gmail_smtp_connection(
    cfg: &mut ServerConfig,
    email: &str,
    password: &str,
) -> Result<String, String> {
    if cfg.smtp_port != 587 || !cfg.smtp_host.eq_ignore_ascii_case("smtp.gmail.com") {
        return test_smtp_connection(cfg, email, password).await;
    }
    let primary_error = match check_smtp_starttls(cfg, email, password).await {
        Ok(message) => return Ok(message),
        Err(StartTlsCheckError::Other(error)) => return Err(error),
        Err(StartTlsCheckError::RetryWithImplicitTls(error)) => error,
    };
    let fallback = ServerConfig {
        smtp_port: 465,
        smtp_tls: "tls".into(),
        ..cfg.clone()
    };
    let result = timeout(
        SMTP_CHECK_TIMEOUT,
        connect_and_authenticate_smtp(&fallback, email, password),
    )
    .await
    .unwrap_or_else(|_| Err("SMTP 验证超时".into()));
    let host = &cfg.smtp_host;
    let connection = result.map_err(|error| {
        format!("SMTP {host}:587 验证失败（{primary_error}），{host}:465 验证失败（{error}）")
    })?;
    let message = finish_smtp_check(connection, &fallback).await;
    *cfg = fallback;
    Ok(message)
}

pub(crate) fn identify_message(message: &mut Message, rfc_id: &str, timestamp_ms: i64) {
    let headers = message.headers_mut();
    headers.set(header::MessageId::from(rfc_id.to_owned()));
    if let Some(date) = chrono::DateTime::from_timestamp_millis(timestamp_ms) {
        headers.set(header::Date::from(std::time::SystemTime::from(date)));
    }
}

pub async fn send_via_smtp(
    cfg: &ServerConfig,
    from_name: &str,
    from_email: &str,
    password_or_token: &str,
    req: &ComposeRequest,
    identity: Option<(&str, i64)>,
) -> SendResponse {
    let mut message = match build_rfc5322_message(from_name, from_email, req) {
        Ok(m) => m,
        Err(detail) => {
            return SendResponse {
                outcome: SendOutcome::Failed,
                message_id: None,
                detail,
            }
        }
    };

    if let Some((rfc_id, date)) = identity {
        identify_message(&mut message, rfc_id, date);
    }

    let creds = Credentials::new(from_email.to_string(), password_or_token.to_string());
    let mailer_res = if cfg.smtp_tls == "starttls" || cfg.smtp_port == 587 {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.smtp_host)
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.smtp_host)
    };

    let mailer = match mailer_res {
        Ok(b) => b
            .port(cfg.smtp_port)
            .credentials(creds)
            .hello_name(ClientId::Domain("[127.0.0.1]".into()))
            .timeout(Some(std::time::Duration::from_secs(25)))
            .build(),
        Err(e) => {
            return SendResponse {
                outcome: SendOutcome::Failed,
                message_id: None,
                detail: format!("创建 SMTP 连接失败: {e}"),
            }
        }
    };

    deliver_smtp(&mailer, message).await
}

pub(crate) async fn deliver_smtp(
    mailer: &AsyncSmtpTransport<Tokio1Executor>,
    message: Message,
) -> SendResponse {
    match mailer.send(message).await {
        Ok(resp) => SendResponse {
            outcome: SendOutcome::Sent,
            message_id: None,
            detail: format!("已投递 (SMTP {})", resp.code()),
        },
        Err(e) => {
            let err_str = e.to_string();
            let certificate_error = super::tls::certificate_message("SMTP", &e);
            // Connection drop / timeout after DATA is treated as Uncertain — never blindly resend
            if certificate_error.is_none()
                && (err_str.contains("timed out")
                    || err_str.contains("connection reset")
                    || err_str.contains("unexpected EOF")
                    || err_str.contains("broken pipe"))
            {
                SendResponse {
                    outcome: SendOutcome::Uncertain,
                    message_id: None,
                    detail: "投递确认超时，请先检查「已发送」确认是否已发出，避免重复发送。".into(),
                }
            } else {
                SendResponse {
                    outcome: SendOutcome::Failed,
                    message_id: None,
                    detail: certificate_error.unwrap_or_else(|| format!("SMTP 发送失败: {err_str}")),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpSocket};

    #[tokio::test]
    async fn smtp_auth_requires_explicit_success() {
        for (reply, accepted) in [
            ("235 2.7.0 authenticated\r\n", true),
            ("250 2.0.0 command accepted\r\n", false),
            ("535 5.7.8 authentication rejected\r\n", false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let check = async {
                let client = TcpStream::connect(address).await.unwrap();
                let hello = ClientId::Domain("[127.0.0.1]".into());
                let connection = AsyncSmtpConnection::connect_with_transport(Box::new(client), &hello)
                    .await
                    .unwrap();
                authenticate_smtp(connection, "fixture@example.test", "fixture").await
            };
            let serve = async {
                let (server, _) = listener.accept().await.unwrap();
                let mut peer = BufReader::new(server);
                peer.get_mut().write_all(b"220 localhost ESMTP\r\n").await.unwrap();
                let mut line = String::new();
                peer.read_line(&mut line).await.unwrap();
                assert_eq!(line, "EHLO [127.0.0.1]\r\n");
                peer.get_mut()
                    .write_all(b"250-localhost\r\n250 AUTH PLAIN\r\n")
                    .await
                    .unwrap();
                line.clear();
                peer.read_line(&mut line).await.unwrap();
                assert!(line.starts_with("AUTH PLAIN "));
                peer.get_mut().write_all(reply.as_bytes()).await.unwrap();
            };
            let (result, ()) = timeout(Duration::from_secs(2), async {
                tokio::join!(check, serve)
            })
            .await
            .unwrap();
            match result {
                Ok(_) => assert!(accepted, "AUTH {reply:?} was accepted"),
                Err(error) => {
                    assert!(!accepted, "{error}");
                    assert!(error.contains(&reply[..3]), "{error}");
                }
            }
        }
    }

    #[tokio::test]
    async fn distinguishes_tcp_refusal_from_smtp_rejection() {
        let socket = TcpSocket::new_v4().unwrap();
        socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let cfg = ServerConfig {
            smtp_host: "127.0.0.1".into(),
            smtp_port: socket.local_addr().unwrap().port(),
            ..ServerConfig::default()
        };
        let check = || check_smtp_starttls(&cfg, "fixture@example.test", "fixture");
        assert!(matches!(check().await, Err(StartTlsCheckError::RetryWithImplicitTls(_))));

        let listener = socket.listen(1).unwrap();
        let reject = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.write_all(b"421 4.3.2 fixture unavailable\r\n").await.unwrap();
        };
        let (result, ()) = tokio::join!(check(), reject);
        assert!(matches!(result, Err(StartTlsCheckError::Other(message)) if message.contains("421")));
    }

    #[tokio::test]
    async fn incomplete_smtp_greeting_qualifies_for_implicit_tls_retry() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cfg = ServerConfig {
            smtp_host: "127.0.0.1".into(),
            smtp_port: listener.local_addr().unwrap().port(),
            ..ServerConfig::default()
        };
        let interrupt_greeting = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.write_all(b"220 fixture greeting without line ending").await.unwrap();
            stream.shutdown().await.unwrap();
        };
        let (result, ()) = tokio::join!(
            check_smtp_starttls(&cfg, "fixture@example.test", "fixture"),
            interrupt_greeting,
        );
        match result {
            Err(StartTlsCheckError::RetryWithImplicitTls(message)) => assert!(message.contains("incomplete response")),
            Err(StartTlsCheckError::Other(message)) => panic!("Incomplete greeting did not allow a fallback: {message}"),
            Ok(message) => panic!("An incomplete greeting was accepted: {message}"),
        }
    }
}
