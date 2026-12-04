import { uiText } from "@/i18n";
import DOMPurify from "dompurify";
import type { MessageDetail } from "@/types/mail";

export type ReplyMode = "reply" | "replyAll" | "forward";

export function latestReplyMessage(messages: MessageDetail[]) {
  return [...messages].reverse().find((m) => !m.isDraft) ?? messages[messages.length - 1];
}

export function replyFields(
  msg: MessageDetail,
  mode: ReplyMode,
  ownAddress = ""
) {
  const seen = new Set([ownAddress.trim().toLowerCase()]);
  const distinct = (addresses: string[]) =>
    addresses
      .map((a) => a.trim())
      .filter((a) => {
        const key = a.toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  const all = mode === "replyAll";
  const own = ownAddress.trim().toLowerCase();
  const fromSelf = !!own && msg.from.email.trim().toLowerCase() === own;
  const preferred = fromSelf ? msg.to : msg.replyTo?.length ? msg.replyTo : [msg.from];
  const to = mode === "forward" ? [] : distinct([
    ...preferred.map((p) => p.email),
    ...(all ? msg.to.map((p) => p.email) : []),
  ]);
  const redirected = !fromSelf && msg.replyTo?.some(
    (p) => p.email.trim().toLowerCase() !== msg.from.email.trim().toLowerCase()
  );
  let replyNotice = "";
  if (mode !== "forward" && redirected) {
    replyNotice = uiText("原发件人是 {0}。这封邮件指定回复到 {1}。", msg.from.email, msg.replyTo!.map((p) => p.email).join("、"));
  } else if (mode !== "forward" && msg.replyTo == null) {
    replyNotice = uiText("这封旧邮件的回复地址尚未同步，请核对实际收件人。");
  }
  const cc = all ? distinct(msg.cc.map((p) => p.email)) : [];
  const prefix = mode === "forward" ? "Fwd:" : "Re:";
  const subject = msg.subject.toLowerCase().startsWith(prefix.toLowerCase())
    ? msg.subject
    : prefix + " " + msg.subject;
  const htmlBody =
    mode === "forward"
      ? "<p><br></p><blockquote>" +
        DOMPurify.sanitize(msg.htmlBody || escapeText(msg.textBody), {
          ALLOWED_TAGS: [
            "p",
            "br",
            "strong",
            "em",
            "u",
            "blockquote",
            "b",
            "i",
            "ol",
            "ul",
            "li",
            "pre",
            "a",
            "table",
            "tr",
            "td",
            "th",
          ],
          ALLOWED_ATTR: ["href"],
        }) +
        "</blockquote>"
      : "";
  return {
    mode,
    replyNotice,
    accountId: msg.accountId,
    to,
    cc,
    subject,
    htmlBody,
    threadId: msg.threadId,
    inReplyTo: mode === "forward" ? null : msg.rfcMessageId,
    references: mode === "forward" ? null : msg.rfcMessageId,
  };
}

export function escapeText(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
