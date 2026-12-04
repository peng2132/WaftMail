import { getUiLanguage, uiText } from "@/i18n";
import type { UiLanguage } from "@/i18n/languages";
import type { SaveTranslationConfigRequest, TranslationConfig } from "@/types/mail";

export interface TranslationLanguageOption {
  code: string;
  label: string;
  shortLabel: string;
}

export const TRANSLATION_LANGUAGES: TranslationLanguageOption[] = [
  { code: "zh-CN", label: "简体中文", shortLabel: "简中" },
  { code: "zh-TW", label: "繁體中文", shortLabel: "繁中" },
  { code: "en", label: "English（英语）", shortLabel: "EN" },
  { code: "ja", label: "日本語（日语）", shortLabel: "日语" },
  { code: "ko", label: "한국어（韩语）", shortLabel: "韩语" },
  { code: "fr", label: "Français（法语）", shortLabel: "法语" },
  { code: "de", label: "Deutsch（德语）", shortLabel: "德语" },
  { code: "es", label: "Español（西班牙语）", shortLabel: "西语" },
  { code: "pt", label: "Português（葡萄牙语）", shortLabel: "葡语" },
  { code: "ru", label: "Русский（俄语）", shortLabel: "俄语" },
  { code: "it", label: "Italiano（意大利语）", shortLabel: "意语" },
  { code: "nl", label: "Nederlands（荷兰语）", shortLabel: "荷语" },
  { code: "pl", label: "Polski（波兰语）", shortLabel: "波兰语" },
  { code: "ar", label: "العربية（阿拉伯语）", shortLabel: "阿语" },
  { code: "uk", label: "Українська（乌克兰语）", shortLabel: "乌语" },
  { code: "id", label: "Bahasa Indonesia（印尼语）", shortLabel: "印尼语" },
  { code: "ca", label: "Català（加泰罗尼亚语）", shortLabel: "加泰" },
];

/** The translation language that matches an interface language. */
export function interfaceTranslationTarget(language: UiLanguage): string {
  return language === "zh-Hant" ? "zh-TW" : language;
}

/** The chosen target, or the interface language while none is chosen (empty or "auto"). */
export function resolveTranslationTarget(
  target: string | null | undefined,
  language: UiLanguage
): string {
  const chosen = target?.trim();
  return chosen && chosen !== "auto" ? chosen : interfaceTranslationTarget(language);
}

export function languageLabel(code?: string | null): string {
  if (!code) return uiText("外语");
  const locale = getUiLanguage();
  if (locale !== "zh-CN") {
    try {
      // Name the Chinese targets by script ("Traditional Chinese"), not by region.
      const tag = code === "zh-CN" ? "zh-Hans" : code === "zh-TW" ? "zh-Hant" : code;
      return new Intl.DisplayNames([locale], { type: "language" }).of(tag) ?? code;
    } catch {
      return code;
    }
  }
  const lower = code.toLowerCase();
  const exact = TRANSLATION_LANGUAGES.find((l) => l.code.toLowerCase() === lower);
  if (exact) return exact.label;
  if (lower.startsWith("zh-tw") || lower.startsWith("zh-hant")) return uiText("繁體中文");
  if (lower.startsWith("zh")) return uiText("中文");
  if (lower.startsWith("en")) return uiText("英语");
  if (lower.startsWith("ja")) return uiText("日语");
  if (lower.startsWith("ko")) return uiText("韩语");
  return code;
}

export function providerLabel(provider?: string | null): string {
  switch (provider) {
    case "ai":
      return uiText("AI 助手");
    case "deepl":
      return "DeepL";
    case "microsoft":
      return uiText("微软翻译");
    case "custom_llm":
      return uiText("自定义 AI 翻译");
    default:
      return uiText("Google 翻译");
  }
}

const SCRIPT_PATTERNS: Record<string, RegExp> = {
  zh: /\p{Script=Han}/gu,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
  ko: /\p{Script=Hangul}/gu,
  ru: /\p{Script=Cyrillic}/gu,
  uk: /\p{Script=Cyrillic}/gu,
  ar: /\p{Script=Arabic}/gu,
};

export function isAlreadyInTarget(text: string, targetLang: string): boolean {
  const letters = text.match(/\p{L}/gu);
  if (!letters || letters.length === 0) return true;
  const base = targetLang.toLowerCase().split("-")[0];
  if (base in SCRIPT_PATTERNS) {
    const matches = text.match(SCRIPT_PATTERNS[base])?.length ?? 0;
    return matches / letters.length > 0.4;
  }
  if (
    base === "en" ||
    base === "fr" ||
    base === "de" ||
    base === "es" ||
    base === "pt" ||
    base === "it" ||
    base === "nl" ||
    base === "pl" ||
    base === "id" ||
    base === "ca"
  ) {
    const nonLatin =
      text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/gu)
        ?.length ?? 0;
    return nonLatin / letters.length < 0.15;
  }
  return false;
}

export function detectNeedsTranslation(text: string, targetLang: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 18) return false;
  return !isAlreadyInTarget(clean, targetLang);
}

const UNTRANSLATED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "PRE",
  "TEXTAREA",
  "SVG",
  "MATH",
  "SELECT",
  "OBJECT",
  "VIDEO",
  "AUDIO",
  "CANVAS",
  "HEAD",
  "TITLE",
]);

const ATOMIC_TAGS = new Set([
  "IMG",
  "CODE",
  "KBD",
  "SAMP",
  "TT",
  "VAR",
  "WBR",
  "INPUT",
  "BUTTON",
  "SVG",
  "MATH",
  "VIDEO",
  "AUDIO",
  "CANVAS",
  "OBJECT",
]);

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

export interface TranslationParagraphRecord {
  wrapper: HTMLElement;
  original: Node[];
  parts: Element[];
  html: string;
  lead: boolean;
  trail: boolean;
}

const translatedStateByDoc = new WeakMap<Document, TranslationParagraphRecord[]>();

function isSkippedElement(el: Element): boolean {
  if (UNTRANSLATED_TAGS.has(el.tagName)) return true;
  if (el.getAttribute("translate")?.toLowerCase() === "no") return true;
  if (
    el.classList.contains("notranslate") ||
    el.classList.contains("waftmail-quote-block") ||
    el.classList.contains("waftmail-tr")
  ) {
    return true;
  }
  return false;
}

function isInlineNode(node: Node, win: Window | null): boolean {
  if (node.nodeType === Node.TEXT_NODE) return true;
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  if (isSkippedElement(el)) return false;
  if (ATOMIC_TAGS.has(el.tagName) || el.tagName === "BR") return true;
  if (win) {
    try {
      const display = win.getComputedStyle(el).display;
      if (display === "none" || display === "contents" || display.startsWith("inline")) {
        return true;
      }
      if (display === "block" || display === "flex" || display === "grid" || display.startsWith("table")) {
        return false;
      }
    } catch {
      // Fallback to tag heuristic
    }
  }
  return !BLOCK_TAGS.has(el.tagName);
}

function isHardWrappedRun(nodes: Node[]): boolean {
  const lines: string[] = [];
  let current = "";
  for (const n of nodes) {
    if (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === "BR") {
      lines.push(current.trim());
      current = "";
    } else {
      current += n.textContent ?? "";
    }
  }
  if (current.trim()) lines.push(current.trim());
  if (lines.length < 3) return false;
  const bodyLines = lines.slice(0, -1).filter((l) => l.length > 0);
  if (bodyLines.length < 2) return false;
  const longCount = bodyLines.filter((l) => l.length >= 50).length;
  return longCount / bodyLines.length >= 0.6;
}

function splitRunOnDoubleBr(nodes: Node[]): Node[][] {
  const segments: Node[][] = [];
  let current: Node[] = [];
  let brStreak = 0;

  for (const node of nodes) {
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === "BR") {
      brStreak += 1;
      if (brStreak >= 2) {
        if (current.length > 0) {
          // Remove trailing single BR before blank line
          if (
            current[current.length - 1]?.nodeType === Node.ELEMENT_NODE &&
            (current[current.length - 1] as Element).tagName === "BR"
          ) {
            current.pop();
          }
          if (current.length > 0) segments.push(current);
          current = [];
        }
        continue;
      }
      current.push(node);
    } else if (node.nodeType === Node.TEXT_NODE && !(node.nodeValue ?? "").trim()) {
      // Whitespace between two <br>s shouldn't break streak
      if (brStreak === 0) current.push(node);
    } else {
      brStreak = 0;
      current.push(node);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function serializeNodes(
  nodes: Node[],
  parts: Element[],
  softBr: boolean
): string {
  let out = "";
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += escapeHtml(node.nodeValue ?? "");
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    if (isSkippedElement(el)) continue;

    if (el.tagName === "BR") {
      if (softBr) {
        out += " ";
      } else {
        const idx = parts.length;
        parts.push(el);
        out += `<br i="${idx}">`;
      }
      continue;
    }

    if (ATOMIC_TAGS.has(el.tagName)) {
      const idx = parts.length;
      parts.push(el);
      const placeholderTag = el.tagName === "IMG" ? "img" : "span";
      out += ` <${placeholderTag} i="${idx}"></${placeholderTag}> `;
      continue;
    }

    const idx = parts.length;
    parts.push(el);
    const tag =
      el.tagName === "A"
        ? "a"
        : el.tagName === "B" || el.tagName === "STRONG"
          ? "b"
          : el.tagName === "I" || el.tagName === "EM"
            ? "i"
            : "span";
    const inner = serializeNodes(Array.from(el.childNodes), parts, softBr);
    out += `<${tag} i="${idx}">${inner}</${tag}>`;
  }
  return out;
}

function hasTranslatableLetters(text: string): boolean {
  const letters = text.match(/\p{L}/gu);
  return Boolean(letters && letters.length >= 2);
}

export function collectAndWrapParagraphs(
  doc: Document,
  targetLang: string
): TranslationParagraphRecord[] {
  restoreDocumentTranslation(doc);
  if (!doc.body) return [];

  const win = doc.defaultView;
  const rawRuns: Node[][] = [];

  const flushRun = (run: Node[]) => {
    if (run.length === 0) return;
    for (const seg of splitRunOnDoubleBr(run)) {
      rawRuns.push(seg);
    }
  };

  const walk = (container: Element) => {
    if (isSkippedElement(container)) return;
    let run: Node[] = [];
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE && isSkippedElement(child as Element)) {
        continue;
      }
      if (isInlineNode(child, win)) {
        run.push(child);
      } else {
        flushRun(run);
        run = [];
        if (child.nodeType === Node.ELEMENT_NODE) {
          walk(child as Element);
        }
      }
    }
    flushRun(run);
  };

  walk(doc.body);

  const records: TranslationParagraphRecord[] = [];
  for (const run of rawRuns) {
    const rawText = run.map((n) => n.textContent ?? "").join("");
    const trimmed = rawText.trim();
    if (!trimmed || !hasTranslatableLetters(trimmed)) continue;
    if (isAlreadyInTarget(trimmed, targetLang)) continue;

    // Skip single-node whitespace/anchor that isn't attached
    const firstParent = run[0]?.parentNode;
    if (!firstParent) continue;

    const parts: Element[] = [];
    const softBr = isHardWrappedRun(run);
    const html = serializeNodes(run, parts, softBr).trim();
    if (!html) continue;

    const lead = /^\s/.test(rawText);
    const trail = /\s$/.test(rawText);

    const wrapper = doc.createElement("font");
    wrapper.className = "waftmail-tr";
    firstParent.insertBefore(wrapper, run[0]);
    for (const node of run) {
      wrapper.appendChild(node);
    }

    records.push({
      wrapper,
      original: run,
      parts,
      html,
      lead,
      trail,
    });
  }

  if (records.length > 0) {
    translatedStateByDoc.set(doc, records);
  }
  return records;
}

export function rebuildFragment(
  doc: Document,
  translatedHtml: string,
  parts: Element[],
  lead: boolean,
  trail: boolean
): DocumentFragment {
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><body>${translatedHtml}`,
    "text/html"
  ).body;
  const fragment = doc.createDocumentFragment();
  const used = new Set<Element>();

  const build = (source: Node, into: Node) => {
    for (const child of Array.from(source.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        into.appendChild(doc.createTextNode(child.nodeValue ?? ""));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      const indexAttr = el.getAttribute("i");
      const idx = indexAttr !== null ? Number(indexAttr) : NaN;
      const part =
        Number.isInteger(idx) && idx >= 0 && idx < parts.length ? parts[idx] : null;

      if (!part) {
        // Untrusted / injected tag without valid placeholder index -> unwrap children only
        build(el, into);
        continue;
      }

      if (part.tagName === "BR" || ATOMIC_TAGS.has(part.tagName)) {
        if (used.has(part)) continue;
        used.add(part);
        into.appendChild(part.cloneNode(true));
        continue;
      }

      used.add(part);
      const copy = part.cloneNode(false) as Element;
      build(el, copy);
      into.appendChild(copy);
    }
  };

  if (lead) fragment.appendChild(doc.createTextNode(" "));
  build(parsed, fragment);

  // Restore any atomic elements (e.g. <img>) dropped by the translator
  for (const part of parts) {
    if (
      !used.has(part) &&
      part.tagName !== "BR" &&
      ATOMIC_TAGS.has(part.tagName) &&
      (part.textContent ?? "").trim() === ""
    ) {
      fragment.appendChild(part.cloneNode(true));
    }
  }
  if (trail) fragment.appendChild(doc.createTextNode(" "));
  return fragment;
}

export function applyTranslatedRecord(
  doc: Document,
  record: TranslationParagraphRecord,
  translatedHtml: string
) {
  if (!record.wrapper.isConnected) return;
  const fragment = rebuildFragment(
    doc,
    translatedHtml,
    record.parts,
    record.lead,
    record.trail
  );
  record.wrapper.replaceChildren(fragment);
}

export function restoreDocumentTranslation(doc: Document): boolean {
  const existing = translatedStateByDoc.get(doc);
  if (!existing || existing.length === 0) return false;
  for (let i = existing.length - 1; i >= 0; i--) {
    const rec = existing[i];
    if (rec.wrapper.isConnected) {
      rec.wrapper.replaceWith(...rec.original);
    }
  }
  translatedStateByDoc.delete(doc);
  return true;
}

/** A save request that keeps everything already configured, including the stored key. */
export function translationConfigRequest(
  config: TranslationConfig,
  change: Partial<SaveTranslationConfigRequest> = {}
): SaveTranslationConfigRequest {
  return {
    provider: config.provider,
    targetLanguage: config.targetLanguage,
    autoTranslate: config.autoTranslate,
    deeplEndpoint: config.deeplEndpoint,
    microsoftRegion: config.microsoftRegion || "global",
    customBaseUrl: config.customBaseUrl,
    customModel: config.customModel,
    apiKey: null,
    ...change,
  };
}
