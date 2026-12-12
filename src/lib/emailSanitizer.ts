import DOMPurify from "dompurify";
import trackerRules from "./trackerRules.json";
import { perfTime } from "./perf.ts";
import { createSanitizeCache, sanitizeInputs } from "./sanitizeCache.ts";
import type { AttachmentInfo } from "@/types/mail";

export interface SanitizedEmailResult {
  html: string;
  blockedImageCount: number;
  blockedTrackerCount: number;
  blockedTrackerVendors: string[];
  hasQuotes: boolean;
  declaresDarkScheme: boolean;
}

const trackerVendors = trackerRules.vendors.map(({ name, host, path }) => ({
  name, host: new RegExp(host), path: new RegExp(path),
}));
const tinyDimension = new RegExp(trackerRules.tinyDimension, "i");

function remoteUrl(value: string): URL | null {
  try {
    const url = new URL(value.startsWith("//") ? "https:" + value : value);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch { return null; }
}

const TINY_TRANSPARENT_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"></svg>'
  );

const BLOCKED_IMAGE_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="72" viewBox="0 0 160 72">' +
      '<rect x="0.5" y="0.5" width="159" height="71" rx="8" fill="rgba(128,128,128,0.08)" stroke="rgba(128,128,128,0.22)"/>' +
      '<rect x="68" y="24" width="24" height="18" rx="3" fill="none" stroke="rgba(128,128,128,0.5)" stroke-width="1.5"/>' +
      '<circle cx="75" cy="30" r="2" fill="rgba(128,128,128,0.5)"/>' +
      '<path d="M70 40l6-6 4 4 4-3 6 5" fill="none" stroke="rgba(128,128,128,0.5)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>"
  );

// A forwarded-header separator starts the history, including the siblings beneath it.
function wrapReplyHistory(doc: Element): boolean {
  const headingLabels = [
    /^(from|von|de|da|发件人|寄件者|差出人)$/i,
    /^(sent|date|gesendet|enviado|envoyé|inviato|发送时间|寄件日期|送信日時)$/i,
    /^(to|an|para|à|a|收件人|收件者|宛先)$/i,
    /^(subject|betreff|asunto|objet|oggetto|主题|主旨|件名)$/i,
  ];
  let start = doc.querySelector("#divRplyFwdMsg");
  if (!start) {
    start = Array.from(doc.querySelectorAll('div[style*="border-top" i]')).find((node) => {
      if (!node.querySelector("br")) return false;
      const labels = Array.from(node.querySelectorAll("b,strong"), (label) =>
        (label.textContent ?? "").trim().replace(/[:：]$/, "").trim()
      );
      return headingLabels.every((pattern) => labels.some((label) => pattern.test(label)));
    }) ?? null;
  }
  if (!start) return false;
  while (start.parentElement?.tagName === "DIV" && start.parentElement.childElementCount === 1 &&
      !Array.from(start.parentElement.childNodes).some((node) => node.nodeType === 3 && node.textContent?.trim())) {
    start = start.parentElement;
  }
  const quote = doc.ownerDocument.createElement("div");
  quote.className = "waftmail-quote-block";
  start.before(quote);
  while (quote.nextSibling) quote.append(quote.nextSibling);
  return true;
}

function cleanMailBody(rawHtml: string): Element {
  const rules = {
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "meta",
      "base",
      "link",
    ],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus"],
    ADD_ATTR: ["target", "data-waftmail-src"],
  };

  // Keep the entire pass in one detached document. Moving each mail through a
  // fragment and a template left many more old documents resident in WebKit.
  const body = new DOMParser().parseFromString(rawHtml, "text/html").body;
  if (body instanceof HTMLBodyElement && DOMPurify.isSupported) {
    // Match DOMPurify's string parser, including whitespace before a full document.
    const prefix = rawHtml.match(/^[\r\n\t ]+/)?.[0];
    if (prefix) body.prepend(prefix);
    if (DOMPurify.sanitize(body, { ...rules, IN_PLACE: true }) === body) return body;
  }
  return DOMPurify.sanitize(rawHtml, { ...rules, RETURN_DOM: true });
}

export function sanitizeEmailHtml(
  rawHtml: string,
  options: {
    allowRemoteImages: boolean;
    blockTrackers: boolean;
    attachments?: AttachmentInfo[];
  }
): SanitizedEmailResult {
  const declaresDarkScheme =
    /<meta[^>]+name=["']color-scheme["'][^>]+content=["'][^"']*dark/i.test(
      rawHtml
    );
  const doc = cleanMailBody(rawHtml);
  // Removed nodes and attributes can keep their entire owner document alive.
  DOMPurify.removed.length = 0;

  const cidMap = new Map<string, string>();
  if (options.attachments) {
    for (const att of options.attachments) {
      if (att.contentId && att.previewDataUrl) {
        const key = att.contentId.trim().replace(/^<|>$/g, "").toLowerCase();
        if (key) cidMap.set(key, att.previewDataUrl);
      }
    }
  }

  let blockedImageCount = 0;
  let blockedTrackerCount = 0;
  const blockedVendors = new Set<string>();

  // Classify before removing srcset so alternate images obey the same pixel policy.
  for (const node of doc.querySelectorAll("img, picture source[srcset]")) {
    const src = (node.getAttribute("src") || "").trim();
    const candidates = (node.getAttribute("srcset") || "").split(",")
      .map((candidate) => candidate.trim().split(/\s+/, 1)[0]).filter(Boolean);
    const urls = [src, ...candidates].map(remoteUrl);
    const tiny = ["width", "height"].every((attr) => tinyDimension.test((node.getAttribute(attr) || "").trim()));
    const vendors = urls.map((url) => url && trackerVendors.find((rule) =>
      rule.host.test(url.hostname.replace(/\.$/, "")) && rule.path.test(url.pathname)));
    const known = vendors.filter((vendor) => !!vendor);
    if (options.blockTrackers && (known.length || (tiny && urls.some(Boolean)))) {
      blockedTrackerCount++;
      for (const vendor of known) blockedVendors.add(vendor.name);
      if (!known.length) blockedVendors.add("微型远程图片");
      if (tiny || vendors[0] || node.tagName === "SOURCE") {
        node.remove();
        continue;
      }
      node.removeAttribute("srcset");
    }
    if (!options.allowRemoteImages && node.hasAttribute("srcset")) {
      if (!src && candidates.some((value) => remoteUrl(value))) blockedImageCount++;
      node.removeAttribute("srcset");
    }
  }
  if (!options.allowRemoteImages) {
    for (const node of doc.querySelectorAll("[background]"))
      node.removeAttribute("background");
  }

  // Inspect <img> elements for cid inline images, trackers, and remote blocking
  const imgs = Array.from(doc.querySelectorAll("img"));
  for (const img of imgs) {
    const src = (img.getAttribute("src") || "").trim();
    const isExternal = Boolean(src) && !/^(?:data:|cid:|#)/i.test(src);

    if (/^cid:/i.test(src)) {
      const cidKey = src.slice(4).trim().replace(/^<|>$/g, "").toLowerCase();
      const dataUrl = cidMap.get(cidKey);
      if (dataUrl) {
        img.setAttribute("src", dataUrl);
      }
      continue;
    }

    const attrW = parseInt(img.getAttribute("width") || "", 10);
    const attrH = parseInt(img.getAttribute("height") || "", 10);
    if (!options.allowRemoteImages && isExternal) {
      blockedImageCount += 1;
      img.setAttribute("data-waftmail-blocked-src", src);
      const isSmallIcon =
        (Number.isFinite(attrW) && attrW <= 48) ||
        (Number.isFinite(attrH) && attrH <= 48);
      img.setAttribute("src", isSmallIcon ? TINY_TRANSPARENT_SVG : BLOCKED_IMAGE_SVG);
      if (!isSmallIcon) {
        img.style.maxWidth = "100%";
        img.style.height = "auto";
        img.style.borderRadius = "6px";
      }
    } else if (isExternal) {
      img.setAttribute("referrerpolicy", "no-referrer");
      img.setAttribute("loading", "eager");
    }
  }

  for (const link of doc.querySelectorAll("a,area")) {
    const href = (link.getAttribute("href") || link.getAttribute("xlink:href") || "").trim();
    for (const attr of ["href", "xlink:href", "ping", "download", "target", "data-waftmail-link"]) link.removeAttribute(attr);
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      link.setAttribute("data-waftmail-link", href);
      link.removeAttribute("role");
      link.removeAttribute("tabindex");
    }
  }

  // Detect and wrap/mark quoted replies (Fog's 7 quote markers)
  const quoteSelectors = [
    ".gmail_quote",
    "blockquote[type='cite']",
    "#appendonsend",
    ".yahoo_quoted",
    "div[data-marker='__QUOTED_TEXT__']",
    ".moz-cite-prefix",
  ];
  let hasQuotes = wrapReplyHistory(doc);
  for (const sel of quoteSelectors) {
    const found = doc.querySelector(sel);
    if (found) {
      found.classList.add("waftmail-quote-block");
      hasQuotes = true;
    }
  }

  // Strip ancient <font size= face=> overrides
  const fonts = Array.from(doc.querySelectorAll("font"));
  for (const f of fonts) {
    f.removeAttribute("size");
    f.removeAttribute("face");
  }

  return {
    html: doc.innerHTML,
    blockedImageCount,
    blockedTrackerCount,
    blockedTrackerVendors: [...blockedVendors].sort(),
    hasQuotes,
    declaresDarkScheme,
  };
}

let sanitizedByMessage = new WeakMap<
  object,
  Map<string, SanitizedEmailResult>
>();

// A body loaded on demand is merged into a new message object every time its block mounts
// or the thread refreshes, so the object above is never the same one twice. Those mails are
// also remembered by what they contain.
const sanitizedByContent = createSanitizeCache<SanitizedEmailResult>({
  maxEntries: 32,
  maxChars: 6_000_000,
  resultChars: (result) => result.html.length,
});

export function clearSanitizeCache(): void {
  sanitizedByMessage = new WeakMap();
  sanitizedByContent.clear();
}

/**
 * Sanitizing is the most expensive step of showing a mail. The result only depends on the
 * message and two switches, so remember it per message object: refreshes that bring back
 * an unchanged message, or reopening a recent thread, reuse it instead of re-parsing.
 */
export function sanitizeMessageHtml(
  message: {
    id: string;
    bodyVersion?: number;
    htmlBody: string;
    textBody: string;
    attachments: AttachmentInfo[];
  },
  options: { allowRemoteImages: boolean; blockTrackers: boolean }
): SanitizedEmailResult {
  const key = `${options.allowRemoteImages ? 1 : 0}${options.blockTrackers ? 1 : 0}`;
  let perMessage = sanitizedByMessage.get(message);
  if (!perMessage) {
    perMessage = new Map();
    sanitizedByMessage.set(message, perMessage);
  }
  let result = perMessage.get(key);
  if (!result) {
    const sanitize = () =>
      perfTime("waft:sanitize", () =>
        sanitizeEmailHtml(message.htmlBody || message.textBody, {
          ...options,
          attachments: message.attachments,
        })
      );
    if (message.bodyVersion === undefined) {
      result = sanitize();
    } else {
      const inputs = sanitizeInputs(message, options);
      result = sanitizedByContent.lookup(inputs);
      if (!result) {
        result = sanitize();
        sanitizedByContent.store(inputs, result);
      }
    }
    perMessage.set(key, result);
  }
  return result;
}

/** Middle-ellipsis preserving file extension (Fog §4.3) */
export function middleEllipsizeFilename(filename: string, maxLen = 28): string {
  if (filename.length <= maxLen) return filename;
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx > 0 && filename.length - dotIdx <= 8) {
    const ext = filename.slice(dotIdx);
    const stem = filename.slice(0, dotIdx);
    const keep = Math.max(8, maxLen - ext.length - 3);
    const head = Math.ceil(keep * 0.65);
    const tail = keep - head;
    return `${stem.slice(0, head)}…${stem.slice(stem.length - tail)}${ext}`;
  }
  const head = Math.ceil((maxLen - 1) * 0.6);
  const tail = maxLen - 1 - head;
  return `${filename.slice(0, head)}…${filename.slice(filename.length - tail)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
