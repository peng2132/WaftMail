import assert from "node:assert/strict";
import test from "node:test";
import {
  appendQuotedHtml,
  appendQuotedText,
  formatQuotedPlainText,
  formatQuotedSender,
  plainTextToQuoteHtml,
} from "../../src/lib/replyQuote.ts";

test("formatQuotedSender combines distinct display names and email addresses", () => {
  assert.equal(
    formatQuotedSender({ name: "Lin Zhou", email: "lin@example.test" }),
    "Lin Zhou <lin@example.test>"
  );
  assert.equal(
    formatQuotedSender({ name: "lin@example.test", email: "lin@example.test" }),
    "lin@example.test"
  );
  assert.equal(formatQuotedSender({ name: "", email: "lin@example.test" }), "lin@example.test");
  assert.equal(formatQuotedSender({ name: "Lin Zhou", email: "" }), "Lin Zhou");
});

test("plainTextToQuoteHtml escapes HTML and splits paragraphs while keeping line breaks", () => {
  assert.equal(plainTextToQuoteHtml("   \n "), "");
  assert.equal(
    plainTextToQuoteHtml("Hello <Team>\r\nLine 2\r\n\r\nSecond & last"),
    "<p>Hello &lt;Team&gt;<br>Line 2</p><p>Second &amp; last</p>"
  );
});

test("formatQuotedPlainText prefixes every line with '>' and keeps attribution", () => {
  const quote = {
    attribution: "On Dec 9, 2026, Lin Zhou <lin@example.test> wrote:",
    html: "<p>Hello</p><p>World</p>",
    text: "Hello\n\nWorld\n",
  };
  assert.equal(
    formatQuotedPlainText(quote),
    "On Dec 9, 2026, Lin Zhou <lin@example.test> wrote:\n> Hello\n>\n> World"
  );
});

test("appendQuotedText and appendQuotedHtml append universal quote blocks only when present", () => {
  const quote = {
    attribution: '在 2026年12月9日，林舟 <lin@example.test> & "team" 写道：',
    html: "<p>原文内容</p>",
    text: "原文内容",
  };

  assert.equal(appendQuotedText("收到。\n  ", null), "收到。\n  ");
  assert.equal(
    appendQuotedText("收到。\n  ", quote),
    '收到。\n\n在 2026年12月9日，林舟 <lin@example.test> & "team" 写道：\n> 原文内容'
  );
  assert.equal(
    appendQuotedText("", quote),
    '在 2026年12月9日，林舟 <lin@example.test> & "team" 写道：\n> 原文内容'
  );

  assert.equal(appendQuotedHtml("<p>收到</p>", undefined), "<p>收到</p>");
  const html = appendQuotedHtml("<p>收到</p>", quote);
  assert.ok(html.startsWith("<p>收到</p><div class=\"gmail_quote\" data-waftmail-reply-quote=\"1\""));
  assert.ok(html.includes('data-waftmail-quote-attr="1"'));
  assert.ok(html.includes("&lt;lin@example.test&gt; &amp; &quot;team&quot;"));
  assert.ok(html.includes('<blockquote type="cite" data-waftmail-quote-body="1"'));
  assert.ok(html.includes("<p>原文内容</p></blockquote></div>"));
});
