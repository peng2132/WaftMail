// Runs inside a real browser engine (see engines.mjs). Every suite puts a fast path of the
// current code next to its plain path on the same synthetic input: the result must be the
// same, and the fast path must actually have been taken.

import DOMPurify from "dompurify";
import {
  applyDarkLuminanceInversion,
  clearDarkHtmlCache,
  transformHtmlForDarkMode,
  transformHtmlForDarkModeCached,
} from "@/lib/darkFormatter";
import { clearSanitizeCache, sanitizeEmailHtml, sanitizeMessageHtml } from "@/lib/emailSanitizer";
import { translate, translateDiagnostic } from "@/i18n/catalog";
import { DEFAULT_UI_LANGUAGE, UI_LANGUAGES, type UiLanguage } from "@/i18n/languages";
import { cssMayUseHas } from "@/lib/ancestorMemo";
import { jsonEqual } from "@/lib/jsonEqual";
import { formatListTime } from "@/lib/listTime";
import en from "@/i18n/messages/en.json";
import { buildCorpus, PIXEL, type SyntheticMail } from "./corpus";
import { formatListTimePlainly } from "../support/plainListTime";
import { mutateJsonValue, randomJsonValue, seededRandom } from "../support/random";

interface SuiteResult {
  checks: number;
  failures: string[];
  notes: Record<string, unknown>;
}

function suite(body: (check: (ok: boolean, message: () => string) => void, notes: Record<string, unknown>) => void): SuiteResult {
  const failures: string[] = [];
  const notes: Record<string, unknown> = {};
  let checks = 0;
  const check = (ok: boolean, message: () => string) => {
    checks++;
    if (!ok && failures.length < 20) failures.push(message());
  };
  try {
    body(check, notes);
  } catch (error) {
    failures.push("threw: " + (error instanceof Error ? error.stack || error.message : String(error)));
  }
  return { checks, failures, notes };
}

const firstDifference = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return `at ${i}: …${JSON.stringify(a.slice(Math.max(0, i - 60), i + 80))} vs …${JSON.stringify(b.slice(Math.max(0, i - 60), i + 80))}`;
};

// How often each timing was recorded, which is how often the timed work actually ran.
// (The timeline itself is trimmed, so its length cannot be used for this.)
const measured: Record<string, number> = {};
const recordMeasure = performance.measure.bind(performance);
performance.measure = ((name: string, ...rest: unknown[]) => {
  measured[name] = (measured[name] ?? 0) + 1;
  return (recordMeasure as (...args: unknown[]) => PerformanceMeasure)(name, ...rest);
}) as typeof performance.measure;
const measureCount = (name: string) => measured[name] ?? 0;

const corpus = buildCorpus();
const SWITCHES = [
  { allowRemoteImages: false, blockTrackers: true },
  { allowRemoteImages: true, blockTrackers: true },
  { allowRemoteImages: false, blockTrackers: false },
  { allowRemoteImages: true, blockTrackers: false },
];

let messageSerial = 0;
/** A message object as the reader builds it: a new one every time, same content. */
function messageFor(mail: SyntheticMail, id: string, bodyVersion: number | undefined) {
  return {
    id,
    bodyVersion,
    htmlBody: mail.html,
    textBody: mail.text ?? "",
    attachments: (mail.attachments ?? []).map((attachment) => ({ ...attachment })),
    // Fields the sanitizer does not read; they change between refreshes.
    isUnread: messageSerial++ % 2 === 0,
  };
}

/** The sanitizer called directly, with nothing remembered. */
const sanitizeDirectly = (mail: SyntheticMail, switches: (typeof SWITCHES)[number]) =>
  JSON.stringify(sanitizeEmailHtml(mail.html || (mail.text ?? ""), { ...switches, attachments: mail.attachments as never }));

function sanitizeSuite(): SuiteResult {
  return suite((check, notes) => {
    const embedded = {
      id: "full-document", textBody: "", attachments: [],
      htmlBody: ' \n<!doctype html><html><head><title>Subject</title><meta name="color-scheme" content="dark"></head>' +
        '<body><p>Tea &amp; coffee</p><input><div id="divRplyFwdMsg">From</div><p>Previous reply</p></body></html>',
    };
    const original = sanitizeMessageHtml(embedded, SWITCHES[0]);
    check(original.declaresDarkScheme && original.hasQuotes && original.html ===
      ' \n<p>Tea &amp; coffee</p><div class="waftmail-quote-block"><div id="divRplyFwdMsg">From</div><p>Previous reply</p></div>',
      () => "full-document whitespace, body or reply history changed");
    check(DOMPurify.removed.length === 0, () => "sanitizer diagnostics retained discarded mail nodes");
    clearSanitizeCache();
    const reopened = sanitizeMessageHtml(embedded, SWITCHES[0]);
    check(reopened !== original && JSON.stringify(reopened) === JSON.stringify(original),
      () => "retained message object kept its sanitized body after trimming or reopened differently");

    let hits = 0;
    let runs = 0;
    for (const [index, mail] of corpus.entries()) {
      for (const switches of SWITCHES) {
        const label = `${mail.name} ${JSON.stringify(switches)}`;
        const expected = sanitizeDirectly(mail, switches);

        // A body loaded on demand (bodyVersion set): new objects, one sanitizer run.
        const id = "lazy-" + index;
        const ranBefore = measureCount("waft:sanitize");
        const first = sanitizeMessageHtml(messageFor(mail, id, 7) as never, switches);
        const second = sanitizeMessageHtml(messageFor(mail, id, 7) as never, switches);
        const third = sanitizeMessageHtml(messageFor(mail, id, 7) as never, switches);
        const ran = measureCount("waft:sanitize") - ranBefore;
        runs += ran;
        hits += 3 - ran;
        check(JSON.stringify(first) === expected, () => `${label}: cached result differs ${firstDifference(JSON.stringify(first), expected)}`);
        check(second === first && third === first, () => `${label}: a new object for the same mail was sanitized again`);
        check(ran === 1, () => `${label}: sanitizer ran ${ran} times for three equal messages`);

        // An embedded body (no bodyVersion) is remembered per object only.
        const embedded = messageFor(mail, "embedded-" + index, undefined);
        const embeddedFirst = sanitizeMessageHtml(embedded as never, switches);
        check(sanitizeMessageHtml(embedded as never, switches) === embeddedFirst, () => `${label}: same object was sanitized again`);
        check(JSON.stringify(embeddedFirst) === expected, () => `${label}: embedded result differs`);
        const embeddedAgain = sanitizeMessageHtml(messageFor(mail, "embedded-" + index, undefined) as never, switches);
        check(embeddedAgain !== embeddedFirst && JSON.stringify(embeddedAgain) === expected, () => `${label}: embedded copy`);
      }
    }

    // The first mails have long left the cache by now: they are sanitized again, to the
    // same result, and then remembered again.
    let rerun = 0;
    for (const [index, mail] of corpus.slice(0, 8).entries()) {
      const switches = SWITCHES[0];
      const ranBefore = measureCount("waft:sanitize");
      const again = sanitizeMessageHtml(messageFor(mail, "lazy-" + index, 7) as never, switches);
      const kept = sanitizeMessageHtml(messageFor(mail, "lazy-" + index, 7) as never, switches);
      rerun += measureCount("waft:sanitize") - ranBefore;
      check(JSON.stringify(again) === sanitizeDirectly(mail, switches), () => `${mail.name}: differs after eviction`);
      check(kept === again, () => `${mail.name}: not remembered again after eviction`);
    }
    check(rerun === 8, () => `expected 8 sanitizer runs after eviction, saw ${rerun}`);

    // Under one id and version, different content is never answered from the cache.
    const switches = SWITCHES[0];
    const bodies = [
      `<p>first body <img src="cid:pic"></p>`,
      `<p>second body <img src="cid:pic"></p>`,
      `<p>first body <img src="cid:pic"></p>`,
    ];
    for (const body of bodies) {
      for (const preview of [PIXEL, PIXEL + "AA", null]) {
        for (const contentId of ["<pic>", "<other>", null]) {
          const attachments = [{ id: "a", messageId: "m", filename: "p.png", mimeType: "image/png", size: 1, isInline: true, contentId, previewDataUrl: preview }];
          const got = sanitizeMessageHtml({ id: "same-id", bodyVersion: 1, htmlBody: body, textBody: "", attachments } as never, switches);
          const want = sanitizeEmailHtml(body, { ...switches, attachments: attachments as never });
          check(JSON.stringify(got) === JSON.stringify(want), () => `changed content under one id: ${body} ${preview?.length} ${contentId}`);
        }
      }
    }
    notes.sanitizerRuns = runs;
    notes.cacheHits = hits;
    notes.rerunsAfterEviction = rerun;
  });
}

/** The page the reader shows a mail in, with its dark colours (SandboxedEmailFrame's srcDoc). */
function frameDocument(preparedHtml: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: ; font-src data:; media-src 'none'; frame-src 'none'; form-action 'none';">
<base target="_blank">
<style>
  html, body {
    margin: 0;
    padding: 2px 0;
    height: auto !important;
    min-height: 0 !important;
    overflow: hidden;
    background: transparent;
    color: #eceef2;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    font-size: 14.5px;
    line-height: 1.7;
    word-wrap: break-word;
    -webkit-font-smoothing: auto;
  }
  font.waftmail-tr { font: inherit; color: inherit; }
  table { max-width: 100%; }
  img { max-width: 100%; border-radius: 6px; }
  img:not([height]) { height: auto; }
  a { color: #7cb3ff; text-decoration: none; }
  [data-waftmail-link] { cursor: pointer; }
  a:hover { text-decoration: underline; }
  pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .waftmail-quote-block { display: none; }
  html.waftmail-quotes-open .waftmail-quote-block { display: block; margin-top: 12px; }
</style>
</head>
<body>${preparedHtml}</body>
</html>`;
}

function mountFrame(srcDoc: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.style.cssText = "display:block;width:680px;height:300px;border:0";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(srcDoc);
  doc.close();
  const win = doc.defaultView!;
  const original = win.getComputedStyle;
  let styleReads = 0;
  win.getComputedStyle = function (this: unknown, ...args: Parameters<typeof original>) {
    styleReads++;
    return original.apply(win, args);
  } as typeof original;
  return { doc, styleReads: () => styleReads, remove: () => iframe.remove() };
}

function darkLayer1Suite(): SuiteResult {
  return suite((check, notes) => {
    let computed = 0;
    const prepared: string[] = [];
    for (const mail of corpus) {
      const sanitized = sanitizeEmailHtml(mail.html || (mail.text ?? ""), { allowRemoteImages: false, blockTrackers: true, attachments: mail.attachments as never });
      for (const input of [sanitized.html, mail.html]) {
        const expected = transformHtmlForDarkMode(input, false);
        const before = measureCount("waft:dark-layer1");
        const first = transformHtmlForDarkModeCached(input, false);
        const second = transformHtmlForDarkModeCached(input, false);
        const ran = measureCount("waft:dark-layer1") - before;
        computed += ran;
        check(first === expected && second === expected, () => `${mail.name}: cached layer 1 differs ${firstDifference(first, expected)}`);
        check(ran <= 1, () => `${mail.name}: layer 1 ran ${ran} times for the same HTML`);
        // A mail that declares its own dark colours is passed through untouched.
        check(transformHtmlForDarkModeCached(input, true) === transformHtmlForDarkMode(input, true), () => `${mail.name}: declared dark scheme`);
        prepared.push(input);
      }
    }
    // Long after eviction the answer is still the same.
    for (const [index, input] of prepared.entries()) {
      check(transformHtmlForDarkModeCached(input, false) === transformHtmlForDarkMode(input, false), () => `after eviction: input ${index}`);
    }
    check(transformHtmlForDarkModeCached("", false) === "", () => "empty input");
    // Clearing (the window went out of sight) forgets the result, never changes it.
    const kept = prepared.find((html) => html.length > 0);
    if (kept) {
      const expected = transformHtmlForDarkMode(kept, false);
      transformHtmlForDarkModeCached(kept, false);
      const before = measureCount("waft:dark-layer1");
      check(transformHtmlForDarkModeCached(kept, false) === expected, () => "before clearing");
      check(measureCount("waft:dark-layer1") === before, () => "the kept result was not reused");
      clearDarkHtmlCache();
      check(transformHtmlForDarkModeCached(kept, false) === expected, () => "after clearing");
      check(measureCount("waft:dark-layer1") === before + 1, () => "clearing did not forget the kept result");
    }
    notes.inputs = prepared.length;
    notes.layer1Runs = computed;
  });
}

// The dark-mode pass finds the background an element sits on either by walking its whole
// ancestor chain every time (the plain walk) or by asking each ancestor once and
// remembering the answer. Mail whose style sheets could use `:has()` must take the plain
// walk on its own. (Checked once by hand: with that rule taken out of darkFormatter.ts,
// the `:has()` mails below come out different in both engines.)
function darkLayer2Suite(): SuiteResult {
  return suite((check, notes) => {
    let plainReads = 0;
    let rememberedReads = 0;
    let frames = 0;
    let written = 0;
    let withMailStyleSheet = 0;
    let plainWalk = 0;
    const perMail: Record<string, [number, number]> = {};
    for (const mail of corpus) {
      const sanitized = sanitizeEmailHtml(mail.html || (mail.text ?? ""), { allowRemoteImages: false, blockTrackers: true, attachments: mail.attachments as never });
      const variants: Array<[string, string, boolean]> = [
        // As the reader does it: sanitized, layer 1, then layer 2 in the frame.
        ["after layer 1", transformHtmlForDarkMode(sanitized.html, sanitized.declaresDarkScheme), sanitized.declaresDarkScheme],
        // Layer 2 alone has more left to do.
        ["sanitized only", sanitized.html, false],
        ["raw", mail.html, false],
      ];
      for (const [variant, html, declaresDarkScheme] of variants) {
        const srcDoc = frameDocument(html);
        const plain = mountFrame(srcDoc);
        const remembered = mountFrame(srcDoc);
        const untouched = plain.doc.documentElement.outerHTML;
        check(remembered.doc.documentElement.outerHTML === untouched, () => `${mail.name} (${variant}): the two frames do not start equal`);

        applyDarkLuminanceInversion(plain.doc, declaresDarkScheme, { plainAncestorWalk: true });
        applyDarkLuminanceInversion(remembered.doc, declaresDarkScheme);

        const expected = plain.doc.documentElement.outerHTML;
        const actual = remembered.doc.documentElement.outerHTML;
        check(actual === expected, () => `${mail.name} (${variant}): layer 2 differs ${firstDifference(actual, expected)}`);
        // Style attributes one by one too, so a failure names the element.
        const plainElements = plain.doc.querySelectorAll("*");
        const rememberedElements = remembered.doc.querySelectorAll("*");
        check(plainElements.length === rememberedElements.length, () => `${mail.name} (${variant}): element count`);
        for (let i = 0; i < plainElements.length && i < rememberedElements.length; i++) {
          const a = plainElements[i].getAttribute("style");
          const b = rememberedElements[i].getAttribute("style");
          if (a !== b) {
            check(false, () => `${mail.name} (${variant}): element ${i} <${plainElements[i].tagName.toLowerCase()}> style ${JSON.stringify(b)} instead of ${JSON.stringify(a)}`);
            break;
          }
        }
        if (expected !== untouched) written++;
        frames++;
        plainReads += plain.styleReads();
        rememberedReads += remembered.styleReads();
        perMail[`${mail.name} (${variant})`] = [plain.styleReads(), remembered.styleReads()];
        check(remembered.styleReads() <= plain.styleReads(), () => `${mail.name} (${variant}): more style reads than the plain walk (${remembered.styleReads()} > ${plain.styleReads()})`);
        // The frame's own style sheet is the first; any other came with the mail.
        const sheets = [...remembered.doc.querySelectorAll("style")];
        if (sheets.length > 1) withMailStyleSheet++;
        if (!declaresDarkScheme && sheets.some((sheet) => cssMayUseHas(sheet.textContent ?? ""))) {
          plainWalk++;
          check(remembered.styleReads() === plain.styleReads(), () => `${mail.name} (${variant}): a mail with :has() must take the plain walk (${remembered.styleReads()} vs ${plain.styleReads()} reads)`);
        }
        plain.remove();
        remembered.remove();
      }
    }
    notes.frames = frames;
    notes.framesChangedByLayer2 = written;
    notes.framesWithMailStyleSheet = withMailStyleSheet;
    notes.framesOnPlainWalk = plainWalk;
    notes.computedStyleReadsPlainWalk = plainReads;
    notes.computedStyleReadsRemembered = rememberedReads;
    notes.examples = Object.fromEntries(
      ["nested backgrounds (sanitized only)", "zebra table (sanitized only)", "beyond 4000 elements (sanitized only)", "deep chain (sanitized only)", "style sheet in body (after layer 1)", "has selector in body (after layer 1)"]
        .map((name) => [name, perMail[name]])
    );
  });
}

function listTimeSuite(): SuiteResult {
  return suite((check, notes) => {
    const uiText = (source: string) => "«" + source + "»";
    const random = seededRandom(31);
    const HOUR = 3_600_000;
    const DAY = 86_400_000;
    const nows = ["2026-12-01T03:04:05Z", "2026-03-08T10:01:00Z", "2026-03-29T01:00:30Z", "2026-10-25T01:30:00Z", "2026-01-01T00:00:30Z", "2026-04-04T15:30:00Z"].map((iso) => Date.parse(iso));
    for (const now of nows) {
      const offsets = [0, 59_999, 60_000, HOUR - 1, HOUR, 5 * HOUR, 23 * HOUR, DAY - 1, DAY, DAY + 1, 2 * DAY - 1, 2 * DAY, 9 * DAY, 400 * DAY, -HOUR];
      for (let i = 0; i < 30; i++) offsets.push(random.int(0, 3 * DAY));
      for (const offset of offsets) {
        for (const { value: language } of UI_LANGUAGES) {
          const expected = formatListTimePlainly(now - offset, now, language, uiText);
          const actual = formatListTime(now - offset, now, language, uiText);
          check(actual === expected, () => `${language} now=${new Date(now).toISOString()} -${offset}ms: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
        }
      }
    }
    for (const { value: language } of UI_LANGUAGES) {
      const now = nows[0];
      for (const odd of [NaN, 8.64e15, -8.64e15, Date.parse("1900-01-01T00:00:00Z")]) {
        const expected = formatListTimePlainly(odd, now, language, uiText);
        const actual = formatListTime(odd, now, language, uiText);
        check(actual === expected, () => `${language} odd date ${odd}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
      }
    }
    notes.julyOffsetMinutes = new Date("2026-07-01T00:00:00Z").getTimezoneOffset();
    notes.sample = formatListTime(nows[0] - 5 * HOUR, nows[0], "en", uiText);
  });
}

// ---- Error messages, the plain way: every pattern compiled up front ----
// `translateDiagnostic` builds its pattern list on first use and compiles each expression
// when a message first reaches it. This is the same matching with nothing deferred.
const eagerPatterns = Object.keys(en)
  .filter((key) => /\{\d+\}/.test(key))
  .map((key) => {
    const parts = key.split(/(\{\d+\})/);
    const indexes: number[] = [];
    const source = parts.map((part, index) => {
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      indexes.push(Number(part.slice(1, -1)));
      return "(.+?)";
    }).join("");
    return { key, prefix: parts[0], indexes, pattern: new RegExp("^" + source + "$", "s") };
  });

function translateDiagnosticEagerly(language: UiLanguage, source: string): string {
  if (language === DEFAULT_UI_LANGUAGE || !/\p{Script=Han}/u.test(source)) return source;
  const exact = translate(language, source);
  if (exact !== source) return exact;
  for (const { key, prefix, indexes, pattern } of eagerPatterns) {
    if (!prefix || !source.startsWith(prefix)) continue;
    const match = pattern.exec(source);
    if (match) {
      const values: string[] = [];
      indexes.forEach((index, position) => {
        values[index] = translateDiagnosticEagerly(language, match[position + 1]);
      });
      return translate(language, key, values);
    }
  }
  const separator = source.search(/[:：]/);
  if (separator < 0) return source;
  const heading = source.slice(0, separator);
  if (!/\p{Script=Han}/u.test(heading)) {
    return heading + ": " + translateDiagnosticEagerly(language, source.slice(separator + 1).trimStart());
  }
  const translated = translate(language, heading);
  return heading === translated ? source : translated + " · " + source.slice(separator + 1).trimStart();
}

function catalogSuite(): SuiteResult {
  return suite((check, notes) => {
    const languages = UI_LANGUAGES.map(({ value }) => value);
    const syncError = "未完整同步 1 个文件夹：文件夹 INBOX 有 2 封邮件待读取";
    for (const language of languages) {
      const folderError = translate(language, "文件夹 {0} 有 {1} 封邮件待读取", ["INBOX", "2"]);
      const expected = translate(language, "未完整同步 {0} 个文件夹：{1}", ["1", folderError]);
      check(translateDiagnostic(language, syncError) === expected, () => `Incomplete sync diagnostic: ${language}`);
    }
    const keys = Object.keys(en);
    const withValues = keys.filter((key) => /\{\d+\}/.test(key));
    const fillers = ["sender@example.test", "42", "收件箱", "连接超时：服务器没有响应", "a.b*c+d?(e)[f]{g}|h\\i^j$", "第一行\n第二行", ""];
    const messages: string[] = [];
    for (const key of withValues) {
      for (const [n, filler] of fillers.entries()) {
        messages.push(key.replace(/\{(\d+)\}/g, (_token, index: string) => fillers[(Number(index) + n) % fillers.length] || filler));
      }
    }
    // Messages built from two patterns, headings, account prefixes and plain keys.
    for (let i = 0; i + 1 < withValues.length; i += 7) {
      messages.push(withValues[i].replace(/\{\d+\}/g, withValues[i + 1].replace(/\{\d+\}/g, "值")));
    }
    for (const key of keys.slice(0, 400)) {
      messages.push(key, key + "：附加说明", "reader@example.test: " + key, key + ": detail", "未收录的前缀：" + key);
    }
    messages.push("", "plain English error", "完全未收录的一句话", "：", "::", "错误：", "a: b: 无法连接");
    let compared = 0;
    let translated = 0;
    // Twice: the second pass runs with every expression already compiled.
    for (let pass = 0; pass < 2; pass++) {
      for (const language of languages) {
        for (const message of messages) {
          const expected = translateDiagnosticEagerly(language, message);
          const actual = translateDiagnostic(language, message);
          compared++;
          if (expected !== message) translated++;
          check(actual === expected, () => `${language} ${JSON.stringify(message)}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
        }
      }
    }
    notes.patterns = withValues.length;
    notes.diagnosticsCompared = compared;
    notes.diagnosticsTranslated = translated;
  });
}

function jsonEqualSuite(): SuiteResult {
  return suite((check, notes) => {
    const random = seededRandom(20261201);
    let equal = 0;
    for (let i = 0; i < 20_000; i++) {
      const a = randomJsonValue(random);
      const b = random.chance(0.75) ? mutateJsonValue(random, a) : randomJsonValue(random);
      const expected = JSON.stringify(a) === JSON.stringify(b);
      if (expected) equal++;
      check(jsonEqual(a, b) === expected, () => `pair ${i}: ${String(JSON.stringify(a))} vs ${String(JSON.stringify(b))}`);
      check(jsonEqual(b, a) === expected, () => `pair ${i} reversed`);
    }
    notes.equalPairs = equal;
  });
}

const suites: Record<string, () => SuiteResult> = {
  sanitize: sanitizeSuite,
  darkLayer1: darkLayer1Suite,
  darkLayer2: darkLayer2Suite,
  listTime: listTimeSuite,
  catalog: catalogSuite,
  jsonEqual: jsonEqualSuite,
};

/** Called from the test driver; the result travels back as JSON text. */
export function run(name: string): string {
  const started = performance.now();
  const result = suites[name]
    ? suites[name]()
    : { checks: 0, failures: ["no such suite: " + name], notes: {} };
  return JSON.stringify({ ...result, ms: Math.round(performance.now() - started) });
}

export function environment(): string {
  return JSON.stringify({ userAgent: navigator.userAgent, mails: corpus.length });
}
