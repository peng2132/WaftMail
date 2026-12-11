//! What a message itself says, with the earlier mail it quotes cut away.
//!
//! A reply usually carries the whole conversation below it. Sent to a model as is, the
//! same old text arrives once per message and pushes out what was actually written.

/// The words of one message for a model: its own text, the quoted history removed.
pub(crate) fn own_words(text_body: &str, html_body: &str, snippet: &str) -> String {
    let text = if !text_body.trim().is_empty() {
        text_body.to_string()
    } else if !html_body.trim().is_empty() {
        html_text(cut_quoted_html(html_body))
    } else {
        snippet.to_string()
    };
    trim_quoted_text(&text)
}

/// Where a mail program starts the message being replied to, in HTML.
const HTML_QUOTE_STARTS: &[&str] = &[
    "<div class=\"gmail_quote",
    "<blockquote type=\"cite\"",
    "<div id=\"divRplyFwdMsg\"",
    "<div id=\"appendonsend\"",
    "<div class=\"moz-cite-prefix\"",
    "<div class=\"yahoo_quoted\"",
    "<div id=\"mail-editor-reference-message-container\"",
];

fn cut_quoted_html(html: &str) -> &str {
    let lower = html.to_ascii_lowercase();
    let cut = HTML_QUOTE_STARTS
        .iter()
        .filter_map(|marker| lower.find(&marker.to_ascii_lowercase()))
        .min();
    match cut {
        // Only when something was written above it; a bare quote is all there is.
        Some(at) if !html_text(&html[..at]).trim().is_empty() => &html[..at],
        _ => html,
    }
}

/// Plain text of an HTML body, one line per block, without styles and scripts.
fn html_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(8192));
    let mut rest = html;
    while let Some(open) = rest.find('<') {
        out.push_str(&rest[..open]);
        rest = &rest[open..];
        let Some(close) = rest.find('>') else {
            rest = "";
            break;
        };
        let inside = rest[1..close].trim_start();
        let closing = inside.starts_with('/');
        let name: String = inside
            .trim_start_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        rest = &rest[close + 1..];
        if !closing && matches!(name.as_str(), "style" | "script" | "head" | "title") {
            let end = format!("</{name}");
            match rest.to_ascii_lowercase().find(&end) {
                Some(at) => {
                    rest = &rest[at..];
                    if let Some(gt) = rest.find('>') {
                        rest = &rest[gt + 1..];
                    }
                }
                None => rest = "",
            }
            continue;
        }
        let block = matches!(
            name.as_str(),
            "br" | "p" | "div" | "tr" | "li" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "hr" | "table"
        );
        out.push(if block { '\n' } else { ' ' });
    }
    out.push_str(rest);
    decode_entities(&out)
}

fn decode_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// The text above the first line that introduces quoted mail, and without `>` lines.
fn trim_quoted_text(text: &str) -> String {
    let text = text.replace("\r\n", "\n");
    let lines: Vec<&str> = text.lines().collect();
    let start = (0..lines.len()).find(|&i| starts_quote(&lines, i));
    let above = match start {
        Some(i) => lines[..i].to_vec(),
        None => lines.clone(),
    };
    let own: Vec<&str> = above
        .iter()
        .copied()
        .filter(|line| !line.trim_start().starts_with('>'))
        .collect();
    let kept = if own.iter().any(|l| !l.trim().is_empty()) {
        own
    } else if above.iter().any(|l| !l.trim().is_empty()) {
        above
    } else {
        // Nothing but quoted mail: the quote is the message.
        lines
    };
    tidy(&kept.join("\n"))
}

/// Whether line `i` is where a mail program starts quoting the earlier message.
fn starts_quote(lines: &[&str], i: usize) -> bool {
    let line = lines[i].trim();
    if line.is_empty() {
        return false;
    }
    let lower = line.to_lowercase();
    let next = lines.get(i + 1).map(|l| l.trim().to_lowercase()).unwrap_or_default();

    // "On Mon, 1 Jan 2024, Alice <a@b.com> wrote:", sometimes broken over two lines.
    if lower.starts_with("on ") && (lower.ends_with("wrote:") || next.ends_with("wrote:")) {
        return true;
    }
    // 在 2024年1月1日，Alice 写道： / Alice 于 2024-01-01 写道：
    if line.ends_with("写道：") || line.ends_with("写道:") || line.ends_with("寫道：") || line.ends_with("寫道:") {
        return true;
    }
    // Le … a écrit : / El … escribió: / Am … schrieb Alice: / Il … ha scritto:
    if lower.ends_with("a écrit :")
        || lower.ends_with("a écrit:")
        || lower.ends_with("escribió:")
        || lower.ends_with("ha scritto:")
        || (lower.starts_with("am ") && lower.contains(" schrieb "))
    {
        return true;
    }
    // -----Original Message----- / ------------------ 原始邮件 ------------------
    let bare = lower.trim_matches(|c: char| c == '-' || c == '_' || c.is_whitespace());
    if line.starts_with("--")
        && matches!(bare, "original message" | "原始邮件" | "原始郵件" | "原始信件" | "message d'origine")
    {
        return true;
    }
    // An Outlook header block: From/发件人 followed by Sent/Date/To/Subject.
    const FROM: &[&str] = &["from:", "发件人:", "发件人：", "寄件者:", "寄件者：", "de :", "de:", "von:"];
    const OTHERS: &[&str] = &[
        "sent:", "date:", "to:", "subject:", "cc:",
        "发送时间:", "发送时间：", "日期:", "日期：", "时间:", "时间：", "收件人:", "收件人：", "主题:", "主题：", "抄送:", "抄送：",
        "寄件日期:", "寄件日期：", "收件者:", "收件者：", "主旨:", "主旨：",
        "envoyé :", "à :", "objet :", "gesendet:", "an:", "betreff:",
    ];
    if FROM.iter().any(|f| lower.starts_with(f)) {
        // A forwarded mail is what the sender wants read, so its header is not a cut.
        let forwarded = lines[..i]
            .iter()
            .rev()
            .find(|l| !l.trim().is_empty())
            .map(|l| {
                let l = l.to_lowercase();
                l.contains("forwarded message") || l.contains("转发的邮件") || l.contains("轉寄的郵件") || l.contains("message transféré")
            })
            .unwrap_or(false);
        if forwarded {
            return false;
        }
        let headers = lines
            .iter()
            .skip(i + 1)
            .take(5)
            .filter(|l| {
                let l = l.trim().to_lowercase();
                OTHERS.iter().any(|h| l.starts_with(h))
            })
            .count();
        return headers >= 2;
    }
    false
}

fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank = 0;
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_an_english_reply_header_and_everything_below() {
        let text = "Sounds good, Friday works.\n\nBest,\nBo\n\nOn Mon, Mar 4, 2024 at 9:12 AM Ann Lee <ann@example.com> wrote:\n> Can we meet on Friday?\n> Ann";
        assert_eq!(own_words(text, "", ""), "Sounds good, Friday works.\n\nBest,\nBo");
    }

    #[test]
    fn cuts_a_reply_header_broken_over_two_lines() {
        let text = "Yes.\n\nOn Mon, Mar 4, 2024 at 9:12 AM Ann Lee <ann@example.com>\nwrote:\n> Ready?";
        assert_eq!(own_words(text, "", ""), "Yes.");
    }

    #[test]
    fn cuts_chinese_reply_headers() {
        let text = "好的，周五见。\n\n在 2024年3月4日 星期一 09:12，安 <ann@example.com> 写道：\n> 周五方便吗？";
        assert_eq!(own_words(text, "", ""), "好的，周五见。");
        let qq = "收到，谢谢\n\n------------------ 原始邮件 ------------------\n发件人: \"安\" <ann@example.com>\n发送时间: 2024年3月4日\n收件人: \"博\" <bo@example.com>\n主题: 会议\n\n周五方便吗？";
        assert_eq!(own_words(qq, "", ""), "收到，谢谢");
    }

    #[test]
    fn cuts_an_outlook_header_block() {
        let text = "Attached is the report.\n\nFrom: Ann Lee <ann@example.com>\nSent: Monday, March 4, 2024 9:12 AM\nTo: Bo <bo@example.com>\nSubject: Report\n\nCould you send the report?";
        assert_eq!(own_words(text, "", ""), "Attached is the report.");
        // A line that merely starts with "From:" is kept.
        let plain = "From: the warehouse, three boxes arrived.\nThanks!";
        assert_eq!(own_words(plain, "", ""), plain);
    }

    #[test]
    fn drops_inline_quoted_lines_but_keeps_the_answers_between_them() {
        let text = "> Is the date fixed?\nYes, the 12th.\n> And the venue?\nStill open.";
        assert_eq!(own_words(text, "", ""), "Yes, the 12th.\nStill open.");
    }

    #[test]
    fn keeps_a_message_that_is_nothing_but_a_quote() {
        let text = "> Only the quote here\n> second line";
        assert_eq!(own_words(text, "", ""), text);
    }

    #[test]
    fn cuts_quoted_html_and_skips_styles() {
        let html = "<html><head><style>p{color:red}</style></head><body><p>Thanks &amp; see you</p><p>Bo</p><div class=\"gmail_quote\"><div>On Mon, Ann wrote:</div><blockquote>Old text</blockquote></div></body></html>";
        assert_eq!(own_words("", html, ""), "Thanks & see you\n\nBo");
        let apple = "<div>Done.</div><br><blockquote type=\"cite\">Please do it</blockquote>";
        assert_eq!(own_words("", apple, ""), "Done.");
        let only_quote = "<blockquote type=\"cite\">Forwarded words</blockquote>";
        assert_eq!(own_words("", only_quote, ""), "Forwarded words");
    }

    #[test]
    fn keeps_a_forwarded_message() {
        let text = "FYI\n\n---------- Forwarded message ---------\nFrom: Ann <ann@example.com>\nDate: Mon\nSubject: Plan\nTo: Bo <bo@example.com>\n\nThe plan is attached.";
        assert_eq!(own_words(text, "", ""), text);
    }

    #[test]
    fn falls_back_to_the_snippet() {
        assert_eq!(own_words("", "", "Short preview"), "Short preview");
    }
}
