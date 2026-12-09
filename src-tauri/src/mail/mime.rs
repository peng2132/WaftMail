use crate::db::UpsertMessageInput;
use crate::models::{AttachmentInfo, Participant};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use mail_parser::{Addr, Message, MessageParser, MimeHeaders};
use std::path::Path;

pub(super) const INLINE_PREVIEW_LIMIT: usize = 512_000;

pub(super) fn has_generic_image_type(mime_type: &str) -> bool {
    ["application/octet-stream", "application/png"]
        .into_iter()
        .any(|value| value.eq_ignore_ascii_case(mime_type.trim()))
}

pub(crate) fn can_read_disk_preview(mime_type: &str, is_inline: bool, has_cid: bool) -> bool {
    let trimmed = mime_type.trim();
    let is_image = trimmed
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("image/"))
        && !trimmed.eq_ignore_ascii_case("image/svg+xml");
    is_image || (is_inline && has_cid && has_generic_image_type(trimmed))
}

pub(crate) fn raster_preview_with_limit(data: &[u8], limit: usize) -> Option<String> {
    if data.is_empty() || data.len() > limit {
        return None;
    }
    let mime_type = if data.starts_with(b"\x89PNG\r\n\x1a\n") && data.get(12..16) == Some(b"IHDR") {
        "image/png"
    } else if data.starts_with(&[0xff, 0xd8, 0xff]) {
        "image/jpeg"
    } else if data.len() >= 13 && (data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a")) {
        "image/gif"
    } else if data.starts_with(b"RIFF")
        && data.get(8..12) == Some(b"WEBP")
        && matches!(data.get(12..16), Some(b"VP8 " | b"VP8L" | b"VP8X"))
    {
        "image/webp"
    } else if data.len() >= 12
        && data.get(4..8) == Some(b"ftyp")
        && matches!(data.get(8..12), Some(b"avif" | b"avis"))
    {
        "image/avif"
    } else {
        return None;
    };
    Some(format!("data:{mime_type};base64,{}", BASE64.encode(data)))
}

pub(super) fn raster_preview(data: &[u8]) -> Option<String> {
    raster_preview_with_limit(data, INLINE_PREVIEW_LIMIT)
}

pub(crate) fn incoming_message(
    parsed: &Message<'_>,
    msg_id: String,
    account_id: &str,
    folder_id: &str,
    attachments_dir: &Path,
    attachment_limit: usize,
    fallback_date: Option<i64>,
) -> Result<UpsertMessageInput, String> {
    let date = parsed
        .date()
        .map(|date| date.to_timestamp() * 1000)
        .or(fallback_date)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    let rfc_message_id = parsed
        .message_id()
        .map(|s| format!("<{s}>"))
        .unwrap_or_else(|| format!("<{msg_id}@waftmail.local>"));
    let in_reply_to = addr_or_header_str(parsed.in_reply_to());
    let references_header = addr_or_header_str(parsed.references());

    let html_body = (0..parsed.html_body_count())
        .filter_map(|i| parsed.body_html(i))
        .collect::<Vec<_>>()
        .join("\n");
    let text_body = (0..parsed.text_body_count())
        .filter_map(|i| parsed.body_text(i))
        .collect::<Vec<_>>()
        .join("\n");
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
        let name = part.attachment_name().filter(|name| !name.trim().is_empty());
        let mut mime_type = part
            .content_type()
            .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")))
            .unwrap_or_else(|| "application/octet-stream".into());
        let data = part.contents();
        let detected = (name.is_none() && mime_type.eq_ignore_ascii_case("application/octet-stream"))
            .then(|| forwarded_header(data)).flatten();
        if part.message().is_some() || detected.is_some() {
            mime_type = "message/rfc822".into();
        }
        let filename = if mime_type.eq_ignore_ascii_case("message/rfc822") {
            let subject = part.message().and_then(Message::subject)
                .or_else(|| detected.as_ref().and_then(Message::subject));
            eml_filename(name.or(subject).unwrap_or("message"))
        } else {
            name.unwrap_or("attachment.bin").to_owned()
        };
        let content_id = part.content_id();
        let att_id = format!("{msg_id}:att:{idx}");
        let local_path = if data.len() <= attachment_limit {
            let dest = super::files::write_cached_blob(attachments_dir, account_id, &filename, data)?;
            Some(dest.to_string_lossy().into_owned())
        } else {
            None
        };
        let preview_data_url = if local_path.is_none()
            && can_read_disk_preview(
                &mime_type,
                content_id.is_some(),
                content_id.is_some_and(|id| !id.trim().is_empty()),
            ) {
            raster_preview(data)
        } else {
            None
        };
        attachments.push(AttachmentInfo {
            id: att_id,
            message_id: msg_id.clone(),
            filename,
            mime_type,
            size: data.len() as i64,
            is_inline: content_id.is_some(),
            content_id: content_id.map(str::to_owned),
            local_path,
            preview_data_url,
        });
    }

    Ok(UpsertMessageInput {
        id: msg_id,
        account_id: account_id.to_string(),
        folder_id: folder_id.to_string(),
        remote_uid: None,
        uid_validity: None,
        provider_msg_id: None,
        provider_thread_id: None,
        rfc_message_id,
        reply_to: collect_participants(parsed.reply_to()),
        in_reply_to,
        references_header,
        subject: parsed.subject().unwrap_or("(无主题)").to_string(),
        snippet,
        from: first_participant(parsed.from()),
        to: collect_participants(parsed.to()),
        cc: collect_participants(parsed.cc()),
        bcc: collect_participants(parsed.bcc()),
        date,
        is_unread: true,
        is_starred: false,
        is_answered: false,
        is_draft: false,
        is_sent: false,
        is_trash: false,
        is_spam: false,
        in_inbox: true,
        html_body: html_final,
        text_body,
        list_unsubscribe: list_unsub,
        list_unsubscribe_post: list_unsub_post,
        labels: vec![],
        attachments,
        local_state: None,
    })
}

pub(crate) fn eml_filename(name: &str) -> String {
    let name = name.trim();
    let stem = if name.to_ascii_lowercase().ends_with(".eml") { &name[..name.len() - 4] } else { name };
    let mut safe = super::files::filename(if stem.is_empty() || stem == "attachment.bin" { "message" } else { stem });
    let mut end = safe.len().min(176);
    while !safe.is_char_boundary(end) {
        end -= 1;
    }
    safe.truncate(end);
    safe.push_str(".eml");
    safe
}

/// An unnamed opaque part can contain a forwarded message. Inspect only a bounded header.
pub(crate) fn forwarded_header(data: &[u8]) -> Option<Message<'_>> {
    let head = &data[..data.len().min(8192)];
    if !head.windows(4).any(|w| w == b"\r\n\r\n") && !head.windows(2).any(|w| w == b"\n\n") {
        return None;
    }
    MessageParser::default().parse_headers(head).filter(|message| {
        message.from().and_then(|from| from.first()).and_then(Addr::address)
            .is_some_and(|address| address.contains('@'))
            && (message.subject().is_some() || message.message_id().is_some())
            && (message.date().is_some() || message.to().is_some() || message.message_id().is_some())
    })
}

#[cfg(test)]
pub(crate) const INLINE_PNG_FIXTURE: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

#[test]
fn mislabeled_cid_images_generate_a_preview_only_for_recognized_bytes() {
    let root = crate::perf_tests::scratch();
    for (index, (media_type, cid, encoded, preview)) in [
        ("image/png", "Content-ID: <logo@example.test>\r\n", INLINE_PNG_FIXTURE, true),
        ("application/octet-stream", "Content-ID: <logo@example.test>\r\n", INLINE_PNG_FIXTURE, true),
        ("application/png", "Content-ID: <logo@example.test>\r\n", INLINE_PNG_FIXTURE, true),
        ("application/octet-stream", "Content-ID: <logo@example.test>\r\n", "PHN2Zy8+", false),
        ("application/octet-stream", "", INLINE_PNG_FIXTURE, false),
        ("application/pdf", "Content-ID: <logo@example.test>\r\n", INLINE_PNG_FIXTURE, false),
    ].into_iter().enumerate() {
        let raw = format!(
            "From: fixture@example.test\r\nSubject: CID fixture\r\nMIME-Version: 1.0\r\n\
             Content-Type: multipart/related; boundary=fixture\r\n\r\n\
             --fixture\r\nContent-Type: text/html\r\n\r\n<img src=\"cid:logo@example.test\">\r\n\
             --fixture\r\nContent-Type: {media_type}; name=\"logo.png\"\r\n\
             Content-Disposition: inline; filename=\"logo.png\"\r\n{cid}\
             Content-Transfer-Encoding: base64\r\n\r\n{encoded}\r\n--fixture--\r\n"
        );
        let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
        let message = incoming_message(&parsed, index.to_string(), "mailbox", "inbox", &root, 4096, None).unwrap();
        let attachment = &message.attachments[0];
        assert_eq!(attachment.mime_type, media_type);
        assert!(attachment.preview_data_url.is_none(), "disk-backed attachment should not duplicate base64 in SQLite");
        let disk_bytes = std::fs::read(attachment.local_path.as_ref().unwrap()).unwrap();
        assert_eq!(disk_bytes, BASE64.decode(encoded).unwrap());
        let has_cid = attachment.content_id.as_deref().is_some_and(|s| !s.trim().is_empty());
        let disk_preview = can_read_disk_preview(&attachment.mime_type, attachment.is_inline, has_cid)
            .then(|| raster_preview(&disk_bytes))
            .flatten();
        let expected = preview.then(|| format!("data:image/png;base64,{encoded}"));
        assert_eq!(disk_preview, expected, "case {index}");
        let mem_only = incoming_message(&parsed, format!("mem-{index}"), "mailbox", "inbox", &root, 0, None).unwrap();
        assert_eq!(mem_only.attachments[0].preview_data_url, expected, "mem-only case {index}");
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn unnamed_forwarded_attachments_are_recognized_and_keep_their_bytes() {
    let root = crate::perf_tests::scratch();
    let enclosed = concat!("From: sender@example.invalid\r\n", "To: reader@example.invalid\r\n",
        "Subject: Meeting notes\r\n", "Message-ID: <nested@example.invalid>\r\n\r\n", "The original notes.\r\n");
    let encoded = BASE64.encode(enclosed);
    let raw = format!(
        "From: forwarder@example.invalid\r\nSubject: Forwarded\r\nMIME-Version: 1.0\r\n\
        Content-Type: multipart/mixed; boundary=parts\r\n\r\n--parts\r\nContent-Type: text/plain\r\n\r\n\
        Please see the attachment.\r\n--parts\r\nContent-Type: application/octet-stream\r\n\
        Content-Disposition: attachment\r\nContent-Transfer-Encoding: base64\r\n\r\n{encoded}\r\n--parts--\r\n"
    );
    let parsed = MessageParser::default().parse(raw.as_bytes()).unwrap();
    let mail = incoming_message(&parsed, "forward".into(), "mailbox", "inbox", &root, 4096, None).unwrap();
    let file = &mail.attachments[0];
    assert_eq!(file.filename, "Meeting notes.eml");
    assert_eq!(file.mime_type, "message/rfc822");
    assert_eq!(std::fs::read(file.local_path.as_ref().unwrap()).unwrap(), enclosed.as_bytes());
    assert!(forwarded_header(b"Subject: random\r\n\r\nText not a mail.").is_none());
    assert!(eml_filename(&"邮".repeat(100)).ends_with(".eml"));
    std::fs::remove_dir_all(root).unwrap();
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
    fn push_char(
        out: &mut String,
        chars_emitted: &mut usize,
        pending_space: &mut bool,
        c: char,
    ) -> bool {
        if c.is_whitespace() {
            if !out.is_empty() {
                *pending_space = true;
            }
            return true;
        }
        if *pending_space {
            out.push(' ');
            *chars_emitted += 1;
            *pending_space = false;
            if *chars_emitted >= 160 {
                return false;
            }
        }
        out.push(c);
        *chars_emitted += 1;
        *chars_emitted < 160
    }

    let mut out = String::with_capacity(256);
    let mut chars_emitted = 0usize;
    let mut pending_space = false;

    if !text.trim().is_empty() {
        for c in text.chars() {
            if !push_char(&mut out, &mut chars_emitted, &mut pending_space, c) {
                break;
            }
        }
    } else {
        let mut in_tag = false;
        for c in html.chars() {
            match c {
                '<' => in_tag = true,
                '>' => {
                    in_tag = false;
                    if !push_char(&mut out, &mut chars_emitted, &mut pending_space, ' ') {
                        break;
                    }
                }
                _ if !in_tag => {
                    if !push_char(&mut out, &mut chars_emitted, &mut pending_space, c) {
                        break;
                    }
                }
                _ => {}
            }
        }
    }

    if out.is_empty() {
        "(无正文)".into()
    } else {
        out
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod snippet_tests {
    use super::build_snippet;

    fn legacy_build_snippet(text: &str, html: &str) -> String {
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

    #[test]
    fn streaming_snippet_matches_legacy_across_edge_cases() {
        let long_cjk = "中文测试内容".repeat(40);
        let boundary_space = format!("{} next", "a".repeat(159));
        let cases = [
            ("", ""),
            ("   \n\t  ", "<div><br><p>  </p></div>"),
            ("  hello \n\t world  ", "<p>ignored</p>"),
            ("", "<html><body><h1>标题</h1><p>第一段\n\n  第二段\t第三段</p></body></html>"),
            (&long_cjk, ""),
            (&boundary_space, ""),
            ("", &format!("<p>{}</p><p>尾词</p>", "字".repeat(159))),
        ];
        for (text, html) in cases {
            assert_eq!(build_snippet(text, html), legacy_build_snippet(text, html));
        }
    }
}
