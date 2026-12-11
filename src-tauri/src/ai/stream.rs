//! Answers that appear as they are written, and requests the reader can stop.
//!
//! Services that speak the OpenAI chat format send `stream: true` answers as server-sent
//! events. Some answers are a JSON object; the reader is shown only the field being written
//! (the reply or the revised draft), decoded as far as it has arrived.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::sync::Notify;

/// What the interface receives while an answer is written: text to add at the end.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamEvent {
    pub delta: String,
}

static RUNNING: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> = LazyLock::new(Default::default);

/// A request the reader can stop by its id, for as long as it runs.
pub struct Stoppable {
    id: String,
    pub stop: Arc<Notify>,
}

impl Stoppable {
    pub fn new(id: &str) -> Self {
        let stop = Arc::new(Notify::new());
        if let Ok(mut running) = RUNNING.lock() {
            running.insert(id.to_owned(), stop.clone());
        }
        Self { id: id.to_owned(), stop }
    }
}

impl Drop for Stoppable {
    fn drop(&mut self) {
        if let Ok(mut running) = RUNNING.lock() {
            if running.get(&self.id).is_some_and(|stop| Arc::ptr_eq(stop, &self.stop)) {
                running.remove(&self.id);
            }
        }
    }
}

/// Stops the request with this id, if it is still running. A permit is stored, so a stop
/// that lands between two reads is still seen.
pub fn stop(id: &str) -> bool {
    RUNNING.lock().ok().and_then(|running| running.get(id).cloned()).map(|stop| stop.notify_one()).is_some()
}

/// Splits a server-sent event stream into the `data:` payloads of complete lines.
#[derive(Default)]
pub struct EventLines {
    pending: Vec<u8>,
}

impl EventLines {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.pending.extend_from_slice(bytes);
        let mut payloads = Vec::new();
        while let Some(end) = self.pending.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if let Some(data) = line.strip_prefix("data:") {
                payloads.push(data.trim_start().to_owned());
            }
        }
        payloads
    }

    /// A last line the server did not end with a newline.
    pub fn finish(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.pending);
        let line = String::from_utf8_lossy(&rest);
        line.trim().strip_prefix("data:").map(|data| data.trim_start().to_owned())
    }
}

/// What one event carries: more text, an error, or the end.
#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    Text(String),
    Error(String),
    Done,
    Nothing,
}

pub fn parse_event(data: &str) -> Event {
    if data == "[DONE]" {
        return Event::Done;
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else {
        return Event::Nothing;
    };
    if value.get("error").is_some_and(|error| !error.is_null()) {
        return Event::Error(data.to_owned());
    }
    let choice = value.get("choices").and_then(|c| c.get(0));
    let text = choice
        .and_then(|c| c.get("delta").and_then(|d| d.get("content")))
        .or_else(|| choice.and_then(|c| c.get("message").and_then(|m| m.get("content"))))
        .and_then(|t| t.as_str());
    match text {
        Some(text) if !text.is_empty() => Event::Text(text.to_owned()),
        _ => Event::Nothing,
    }
}

/// Shows the reader one string field of a JSON answer while it is being written. An answer
/// that is plain text rather than JSON is shown as it is.
pub struct VisibleField {
    field: &'static str,
    raw: String,
    shown: usize,
}

impl VisibleField {
    pub fn new(field: &'static str) -> Self {
        Self { field, raw: String::new(), shown: 0 }
    }

    /// Adds what arrived and returns the text that became visible.
    pub fn push(&mut self, delta: &str) -> String {
        self.raw.push_str(delta);
        let visible = self.visible();
        let added: String = visible.chars().skip(self.shown).collect();
        self.shown += added.chars().count();
        added
    }

    fn visible(&self) -> String {
        let trimmed = self.raw.trim_start();
        if trimmed.is_empty() {
            return String::new();
        }
        if !trimmed.starts_with('{') && !trimmed.starts_with('`') {
            return self.raw.trim_start().to_owned();
        }
        let key = format!("\"{}\"", self.field);
        let Some(at) = self.raw.find(&key) else { return String::new() };
        let after = self.raw[at + key.len()..].trim_start();
        let Some(after) = after.strip_prefix(':') else { return String::new() };
        let Some(value) = after.trim_start().strip_prefix('"') else { return String::new() };
        decode_partial_string(value)
    }
}

/// Decodes a JSON string body up to its closing quote, or as far as it has arrived. An escape
/// cut off at the end waits for the rest.
pub fn decode_partial_string(body: &str) -> String {
    let mut out = String::new();
    let mut chars = body.chars().peekable();
    let mut high_surrogate: Option<u32> = None;
    while let Some(c) = chars.next() {
        match c {
            '"' => break,
            '\\' => {
                let Some(escape) = chars.next() else { break };
                let decoded = match escape {
                    'n' => '\n',
                    't' => '\t',
                    'r' => '\r',
                    'b' => '\u{8}',
                    'f' => '\u{c}',
                    'u' => {
                        let hex: String = chars.by_ref().take(4).collect();
                        if hex.len() < 4 {
                            break;
                        }
                        let Ok(code) = u32::from_str_radix(&hex, 16) else { continue };
                        if (0xD800..0xDC00).contains(&code) {
                            high_surrogate = Some(code);
                            continue;
                        }
                        let code = match high_surrogate.take() {
                            Some(high) if (0xDC00..0xE000).contains(&code) => {
                                0x10000 + ((high - 0xD800) << 10) + (code - 0xDC00)
                            }
                            _ => code,
                        };
                        char::from_u32(code).unwrap_or('\u{FFFD}')
                    }
                    other => other,
                };
                out.push(decoded);
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_split_across_reads_are_put_back_together() {
        let mut lines = EventLines::default();
        assert!(lines.push(b"data: {\"choices\":[{\"delta\":{\"content\":\"He").is_empty());
        let got = lines.push("llo\"}}]}\r\n\r\n: keep-alive\n\nevent: message\ndata: {\"choices\":[{\"delta\":{\"content\":\"，你好\"}}]}\n".as_bytes());
        assert_eq!(got.len(), 2);
        assert_eq!(parse_event(&got[0]), Event::Text("Hello".into()));
        assert_eq!(parse_event(&got[1]), Event::Text("，你好".into()));
        // A character split between two reads survives.
        let bytes = "data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n".as_bytes();
        let (head, tail) = bytes.split_at(bytes.len() - 6);
        assert!(lines.push(head).is_empty());
        assert_eq!(parse_event(&lines.push(tail)[0]), Event::Text("好".into()));
        assert!(lines.push(b"data: [DONE]").is_empty());
        assert_eq!(lines.finish().as_deref(), Some("[DONE]"));
    }

    #[test]
    fn errors_endings_and_empty_pieces_are_told_apart() {
        assert_eq!(parse_event("[DONE]"), Event::Done);
        assert!(matches!(parse_event(r#"{"error":{"message":"Insufficient Balance"}}"#), Event::Error(_)));
        assert_eq!(parse_event(r#"{"choices":[{"delta":{"role":"assistant"}}]}"#), Event::Nothing);
        assert_eq!(parse_event(r#"{"choices":[{"delta":{"content":""},"finish_reason":"stop"}]}"#), Event::Nothing);
        assert_eq!(parse_event(r#"{"choices":[{"delta":{"reasoning_content":"thinking"}}]}"#), Event::Nothing);
        assert_eq!(parse_event("not json"), Event::Nothing);
        assert_eq!(parse_event(r#"{"choices":[{"message":{"content":"whole"}}]}"#), Event::Text("whole".into()));
    }

    #[test]
    fn only_the_field_being_written_is_shown_as_it_arrives() {
        let mut field = VisibleField::new("textBody");
        let mut shown = String::new();
        for piece in ["{\"subj", "ect\":\"Re: 周五\",", "\"textBody\": \"王经理，", "您好！\\n\\n已", "收到\\", "\"方案\\", "\"\\u4e", "0a周五", "前回复。\"}"] {
            shown.push_str(&field.push(piece));
        }
        assert_eq!(shown, "王经理，您好！\n\n已收到\"方案\"上周五前回复。");
        let mut fenced = VisibleField::new("revisedHtml");
        assert_eq!(fenced.push("```json\n{\"revisedHtml\":\"<p>Hi</p>\"}\n```"), "<p>Hi</p>");
        let mut emoji = VisibleField::new("textBody");
        assert_eq!(emoji.push(r#"{"textBody":"\ud83d"#), "");
        assert_eq!(emoji.push(r#"\ude00 ok"}"#), "😀 ok");
    }

    #[test]
    fn a_plain_text_answer_is_shown_as_it_is() {
        let mut field = VisibleField::new("textBody");
        assert_eq!(field.push("  "), "");
        assert_eq!(field.push("王经理，"), "王经理，");
        assert_eq!(field.push("您好"), "您好");
    }

    #[test]
    fn a_stop_reaches_only_the_request_it_names_and_is_forgotten_after() {
        let first = Stoppable::new("stop-test-a");
        let second = Stoppable::new("stop-test-b");
        assert!(stop("stop-test-a"));
        let waiter = first.stop.clone();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        runtime.block_on(async {
            tokio::time::timeout(std::time::Duration::from_secs(1), waiter.notified()).await.expect("stopped");
            let other = tokio::time::timeout(std::time::Duration::from_millis(50), second.stop.notified()).await;
            assert!(other.is_err());
        });
        drop(first);
        assert!(!stop("stop-test-a"));
        assert!(stop("stop-test-b"));
    }
}
