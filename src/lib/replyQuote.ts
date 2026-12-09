import type { QuotedReply } from "../types/mail.ts";

export function escapeQuoteHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatQuotedSender(from: { name?: string | null; email?: string | null }): string {
  const name = (from.name ?? "").trim();
  const email = (from.email ?? "").trim();
  if (name && email && name.toLowerCase() !== email.toLowerCase()) {
    return `${name} <${email}>`;
  }
  return email || name;
}

export function plainTextToQuoteHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trimEnd();
  if (!normalized.trim()) return "";
  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeQuoteHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function formatQuotedPlainText(quote: QuotedReply): string {
  const lines = quote.text
    .replace(/\r\n?/g, "\n")
    .trimEnd()
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"));
  return quote.attribution ? `${quote.attribution}\n${lines.join("\n")}` : lines.join("\n");
}

export function appendQuotedText(
  authoredText: string,
  quote: QuotedReply | null | undefined
): string {
  if (!quote) return authoredText;
  const quotedBlock = formatQuotedPlainText(quote);
  const body = authoredText.replace(/\s+$/, "");
  return body.trim() ? `${body}\n\n${quotedBlock}` : quotedBlock;
}

export function appendQuotedHtml(
  authoredHtml: string,
  quote: QuotedReply | null | undefined
): string {
  if (!quote) return authoredHtml;
  return (
    authoredHtml +
    `<div class="gmail_quote" data-waftmail-reply-quote="1" style="margin-top:16px">` +
    `<div class="gmail_attr" data-waftmail-quote-attr="1" style="margin-bottom:6px;color:#6e6e73;font-size:12.5px">${escapeQuoteHtml(quote.attribution)}</div>` +
    `<blockquote type="cite" data-waftmail-quote-body="1" style="margin:0 0 0 0.8ex;border-left:2px solid #d1d5db;padding-left:1ex">${quote.html}</blockquote>` +
    `</div>`
  );
}
