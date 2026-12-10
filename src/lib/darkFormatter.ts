/**
 * Two-layer hue-preserving WCAG contrast engine for email HTML in dark mode.
 *
 * Layer 1 (`transformHtmlForDarkMode`): deterministic pre-pass via DOMParser before
 * writing `srcDoc` — immune to WKWebView sandboxed-iframe cross-realm quirks.
 * Layer 2 (`applyDarkLuminanceInversion`): post-load computed-style audit inside the
 * iframe to catch any residual low-contrast foreground text (< 4.5:1).
 */

import { createAncestorResolver, createAncestorWalker, cssMayUseHas } from "./ancestorMemo.ts";
import { createLruCache } from "./lru.ts";
import { perfTime } from "./perf.ts";

export interface Rgba {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

const DEFAULT_DARK_CANVAS: Rgba = { r: 23, g: 24, b: 28, a: 1 }; // #17181c

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  mediumblue: [0, 0, 205],
  blue: [0, 0, 255],
  royalblue: [65, 105, 225],
  red: [255, 0, 0],
  darkred: [139, 0, 0],
  crimson: [220, 20, 60],
  green: [0, 128, 0],
  darkgreen: [0, 100, 0],
  teal: [0, 128, 128],
  purple: [128, 0, 128],
  indigo: [75, 0, 130],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  brown: [165, 42, 42],
  orange: [255, 165, 0],
  yellow: [255, 255, 0],
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function parseAlpha(raw: string | undefined): number {
  if (!raw) return 1;
  const s = raw.trim();
  if (s.endsWith("%")) {
    const n = parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? clamp01(n / 100) : 1;
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? clamp01(n) : 1;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = clamp01(s);
  const lig = clamp01(l);
  if (sat === 0) {
    const v = clamp255(lig * 255);
    return [v, v, v];
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const hue2rgb = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    clamp255(hue2rgb(hue + 1 / 3) * 255),
    clamp255(hue2rgb(hue) * 255),
    clamp255(hue2rgb(hue - 1 / 3) * 255),
  ];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return [h, s, l];
}

const COLOR_CACHE_LIMIT = 512;
const parsedColorCache = new Map<string, Rgba | null>();
const darkenedBgCache = new Map<string, Rgba>();
const liftedFgCache = new Map<string, Rgba>();

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V) {
  if (cache.size >= COLOR_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function parseCssColor(raw: string): Rgba | null {
  const s = raw.trim().toLowerCase();
  const cached = parsedColorCache.get(s);
  if (cached !== undefined) return cached ? { ...cached } : null;
  const parsed = parseCssColorImpl(s);
  setBoundedCache(parsedColorCache, s, parsed);
  return parsed ? { ...parsed } : null;
}

function parseCssColorImpl(s: string): Rgba | null {
  if (!s || s === "transparent" || s === "inherit" || s === "initial" || s === "currentcolor") {
    if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    return null;
  }

  if (NAMED_COLORS[s]) {
    const [r, g, b] = NAMED_COLORS[s];
    return { r, g, b, a: 1 };
  }

  // Hex (#rgb, #rgba, #rrggbb, #rrggbbaa)
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: parseInt(hex[3] + hex[3], 16) / 255,
      };
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  // CSS Color 4: color(srgb r g b [/ a])
  const srgbMatch = s.match(
    /^color\(\s*srgb\s+([\d.+-]+)\s+([\d.+-]+)\s+([\d.+-]+)(?:\s*\/\s*([\d.%+-]+))?\s*\)$/
  );
  if (srgbMatch) {
    return {
      r: clamp255(parseFloat(srgbMatch[1]) * 255),
      g: clamp255(parseFloat(srgbMatch[2]) * 255),
      b: clamp255(parseFloat(srgbMatch[3]) * 255),
      a: parseAlpha(srgbMatch[4]),
    };
  }

  // rgb() / rgba() supporting both comma and CSS Color 4 space/slash syntax + floats/%
  const rgbMatch = s.match(/^rgba?\(\s*([^)]+)\s*\)$/);
  if (rgbMatch) {
    const inner = rgbMatch[1].trim();
    let channels: string[] = [];
    let alphaPart: string | undefined;
    if (inner.includes(",")) {
      const parts = inner.split(",").map((x) => x.trim());
      channels = parts.slice(0, 3);
      alphaPart = parts[3];
    } else {
      const slash = inner.split("/").map((x) => x.trim());
      channels = slash[0].split(/\s+/);
      alphaPart = slash[1];
    }
    if (channels.length >= 3) {
      const parseChan = (tok: string): number => {
        if (tok.endsWith("%")) {
          return clamp255((parseFloat(tok.slice(0, -1)) / 100) * 255);
        }
        return clamp255(parseFloat(tok));
      };
      const r = parseChan(channels[0]);
      const g = parseChan(channels[1]);
      const b = parseChan(channels[2]);
      if ([r, g, b].every((n) => Number.isFinite(n))) {
        return { r, g, b, a: parseAlpha(alphaPart) };
      }
    }
  }

  // hsl() / hsla()
  const hslMatch = s.match(/^hsla?\(\s*([^)]+)\s*\)$/);
  if (hslMatch) {
    const inner = hslMatch[1].trim();
    let channels: string[] = [];
    let alphaPart: string | undefined;
    if (inner.includes(",")) {
      const parts = inner.split(",").map((x) => x.trim());
      channels = parts.slice(0, 3);
      alphaPart = parts[3];
    } else {
      const slash = inner.split("/").map((x) => x.trim());
      channels = slash[0].split(/\s+/);
      alphaPart = slash[1];
    }
    if (channels.length >= 3) {
      const h = parseFloat(channels[0]);
      const sat = parseFloat(channels[1]) / 100;
      const lig = parseFloat(channels[2]) / 100;
      if ([h, sat, lig].every((n) => Number.isFinite(n))) {
        const [r, g, b] = hslToRgb(h, sat, lig);
        return { r, g, b, a: parseAlpha(alphaPart) };
      }
    }
  }

  return null;
}

export function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  const lin = (c: number) => {
    const srgb = c / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

export function contrastRatio(
  fg: { r: number; g: number; b: number },
  bg: { r: number; g: number; b: number }
): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  if (fg.a >= 0.999) return { ...fg, a: 1 };
  const a = fg.a;
  return {
    r: clamp255(fg.r * a + bg.r * (1 - a)),
    g: clamp255(fg.g * a + bg.g * (1 - a)),
    b: clamp255(fg.b * a + bg.b * (1 - a)),
    a: 1,
  };
}

function formatCssColor(c: Rgba): string {
  if (c.a >= 0.999) return `rgb(${c.r}, ${c.g}, ${c.b})`;
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${Number(c.a.toFixed(3))})`;
}

/**
 * Softly darkens a light background surface while keeping brand hue.
 */
export function darkenLightBackground(bg: Rgba): Rgba {
  const key = `${bg.r},${bg.g},${bg.b},${bg.a}`;
  const cached = darkenedBgCache.get(key);
  if (cached) return { ...cached };
  const result = darkenLightBackgroundImpl(bg);
  setBoundedCache(darkenedBgCache, key, result);
  return { ...result };
}

function darkenLightBackgroundImpl(bg: Rgba): Rgba {
  if (bg.a <= 0.12) return bg;
  const lum = relativeLuminance(bg);
  if (lum <= 0.28) return bg;
  const [h, s, l] = rgbToHsl(bg.r, bg.g, bg.b);
  const newL = clamp01(0.1 + (1 - l) * 0.36);
  const newS = s < 0.12 ? s * 0.45 : s * 0.58;
  const [r, g, b] = hslToRgb(h, newS, newL);
  return { r, g, b, a: bg.a };
}

/**
 * Ensures foreground color satisfies `minContrast` against `effBg` while preserving
 * hue identity (or keeping high-contrast white/light text untouched on dark/colored badges).
 */
export function liftForegroundForBackground(
  fg: Rgba,
  effBg: Rgba,
  minContrast?: number
): Rgba {
  const key = `${fg.r},${fg.g},${fg.b},${fg.a}|${effBg.r},${effBg.g},${effBg.b},${effBg.a}|${minContrast ?? ""}`;
  const cached = liftedFgCache.get(key);
  if (cached) return { ...cached };
  const result = liftForegroundForBackgroundImpl(fg, effBg, minContrast);
  setBoundedCache(liftedFgCache, key, result);
  return { ...result };
}

function liftForegroundForBackgroundImpl(
  fg: Rgba,
  effBg: Rgba,
  minContrast?: number
): Rgba {
  const [h, s, l] = rgbToHsl(fg.r, fg.g, fg.b);
  const bgLum = relativeLuminance(effBg);
  const preferLight = bgLum < 0.35;
  const isNeutralInk = s < 0.42;

  // Already light/white foreground on a colored or dark surface (e.g. white text on #2563eb button)
  const blended = compositeOver(fg, effBg);
  const currentRatio = contrastRatio(blended, effBg);
  if (preferLight && l >= 0.72 && currentRatio >= 4.5) {
    return fg;
  }

  // Cap desired contrast by what pure white/black can achieve on this surface
  const maxAchievable = preferLight
    ? contrastRatio({ r: 255, g: 255, b: 255 }, effBg)
    : contrastRatio({ r: 0, g: 0, b: 0 }, effBg);
  const desired =
    minContrast ??
    (preferLight
      ? isNeutralInk
        ? l < 0.35
          ? 11.2
          : 7.5
        : 5.6
      : 5.2);
  const targetContrast = Math.min(desired, Math.max(4.5, maxAchievable * 0.92));

  if (currentRatio >= targetContrast) {
    return fg;
  }

  const adjS = isNeutralInk ? s * 0.15 : Math.min(0.92, s * 0.95);

  if (preferLight) {
    let lo = Math.min(0.96, Math.max(l, 0.52));
    let hi = 0.96;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      const [r, g, b] = hslToRgb(h, adjS, mid);
      const test = compositeOver({ r, g, b, a: fg.a }, effBg);
      if (contrastRatio(test, effBg) >= targetContrast) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    const [r, g, b] = hslToRgb(h, adjS, hi);
    return { r, g, b, a: fg.a };
  } else {
    let lo = 0.06;
    let hi = Math.min(l, 0.45);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      const [r, g, b] = hslToRgb(h, adjS, mid);
      const test = compositeOver({ r, g, b, a: fg.a }, effBg);
      if (contrastRatio(test, effBg) >= targetContrast) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const [r, g, b] = hslToRgb(h, adjS, lo);
    return { r, g, b, a: fg.a };
  }
}

function extractColorFromBackgroundShorthand(bgDecl: string): string | null {
  const s = bgDecl.trim();
  if (!s || /gradient\s*\(/i.test(s) || /url\s*\(/i.test(s)) {
    return null;
  }
  // Extract candidate color token (hex, rgb/rgba/hsl/hsla/color(...), or named token)
  const fnMatch = s.match(/(?:rgba?|hsla?|color)\([^)]+\)/i);
  if (fnMatch) return fnMatch[0];
  const hexMatch = s.match(/#[0-9a-f]{3,8}\b/i);
  if (hexMatch) return hexMatch[0];
  const tokens = s.split(/\s+/);
  for (const tok of tokens) {
    if (NAMED_COLORS[tok.toLowerCase()]) return tok;
  }
  return null;
}

function rewriteStaticCssBlock(css: string): string {
  // Rewrite static declarations outside `@media (prefers-color-scheme: dark)` blocks
  if (/prefers-color-scheme\s*:\s*dark/i.test(css)) {
    return css;
  }
  return css
    .replace(
      /(^|[;{\s])(background-color)\s*:\s*([^;!}]+)(!important)?/gi,
      (_m, prefix, prop, val, imp) => {
        const parsed = parseCssColor(val);
        if (!parsed) return `${prefix}${prop}: ${val}${imp || ""}`;
        const next = darkenLightBackground(parsed);
        return `${prefix}${prop}: ${formatCssColor(next)}${imp || ""}`;
      }
    )
    .replace(
      /(^|[;{\s])(color)\s*:\s*([^;!}]+)(!important)?/gi,
      (_m, prefix, prop, val, imp) => {
        const parsed = parseCssColor(val);
        if (!parsed) return `${prefix}${prop}: ${val}${imp || ""}`;
        const next = liftForegroundForBackground(parsed, DEFAULT_DARK_CANVAS);
        return `${prefix}${prop}: ${formatCssColor(next)}${imp || ""}`;
      }
    );
}

/**
 * Layer 1 deterministic HTML transformation before `srcDoc` serialization.
 */
export function transformHtmlForDarkMode(
  rawHtml: string,
  declaresDarkScheme: boolean
): string {
  if (declaresDarkScheme || !rawHtml) return rawHtml;

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");

  const styleTags = Array.from(doc.querySelectorAll("style"));
  for (const st of styleTags) {
    if (st.textContent) {
      st.textContent = rewriteStaticCssBlock(st.textContent);
    }
  }

  const walk = (node: Element, parentBg: Rgba) => {
    const el = node as HTMLElement;
    let currentBg = parentBg;

    // Skip placeholders already styled cleanly by sanitizer unless text contrast needs help
    const bgAttr = el.getAttribute("bgcolor");
    const inlineBgColor = el.style?.backgroundColor;
    const inlineBgShort = el.style?.background;

    let rawBgStr = inlineBgColor;
    let isFromShort = false;
    if (!rawBgStr && inlineBgShort) {
      const extracted = extractColorFromBackgroundShorthand(inlineBgShort);
      if (extracted) {
        rawBgStr = extracted;
        isFromShort = true;
      }
    }
    if (!rawBgStr && bgAttr) {
      rawBgStr = bgAttr;
    }

    if (rawBgStr) {
      const parsedBg = parseCssColor(rawBgStr);
      if (parsedBg && parsedBg.a > 0.12) {
        const darkened = darkenLightBackground(parsedBg);
        const formatted = formatCssColor(darkened);
        if (darkened.r !== parsedBg.r || darkened.g !== parsedBg.g || darkened.b !== parsedBg.b) {
          if (inlineBgColor || bgAttr) {
            el.style.backgroundColor = formatted;
            if (bgAttr) el.setAttribute("bgcolor", formatted);
          } else if (isFromShort) {
            el.style.backgroundColor = formatted;
          }
        }
        currentBg = compositeOver(darkened, parentBg);
      }
    }

    // Foreground color (inline style or legacy <font color="">)
    const rawFgStr = el.style?.color || el.getAttribute("color") || "";
    if (rawFgStr) {
      const parsedFg = parseCssColor(rawFgStr);
      if (parsedFg) {
        const lifted = liftForegroundForBackground(parsedFg, currentBg);
        if (lifted.r !== parsedFg.r || lifted.g !== parsedFg.g || lifted.b !== parsedFg.b) {
          const formatted = formatCssColor(lifted);
          el.style.color = formatted;
          if (el.hasAttribute("color")) {
            el.setAttribute("color", formatted);
          }
        }
      }
    }

    // Soften glaring light borders
    const borderColor = el.style?.borderColor || el.style?.borderTopColor;
    if (borderColor) {
      const parsedBorder = parseCssColor(borderColor);
      if (parsedBorder && parsedBorder.a > 0.12 && relativeLuminance(parsedBorder) > 0.55) {
        el.style.borderColor = "rgba(255, 255, 255, 0.14)";
      }
    }

    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i], currentBg);
    }
  };

  for (let i = 0; i < doc.body.children.length; i++) {
    walk(doc.body.children[i], DEFAULT_DARK_CANVAS);
  }

  return doc.body.innerHTML;
}

// Layer 1 only depends on the HTML it is given, and the same mail is prepared again every
// time it is reopened or its block mounts. Keep the latest results, bounded by total text.
const darkHtmlCache = createLruCache<string, string>({
  maxEntries: 24,
  maxWeight: 6_000_000,
  weigh: (darkHtml, rawHtml) => rawHtml.length + darkHtml.length,
});

/**
 * Forgets the remembered dark versions. Each entry holds a mail's HTML twice (as given and
 * darkened), so with the window out of sight they are the largest thing still kept.
 */
export function clearDarkHtmlCache(): void {
  darkHtmlCache.clear();
}

/** `transformHtmlForDarkMode`, remembering what it returned for recently shown mail. */
export function transformHtmlForDarkModeCached(
  rawHtml: string,
  declaresDarkScheme: boolean
): string {
  if (declaresDarkScheme || !rawHtml) return rawHtml;
  const kept = darkHtmlCache.get(rawHtml);
  if (kept !== undefined) return kept;
  const darkHtml = perfTime("waft:dark-layer1", () =>
    transformHtmlForDarkMode(rawHtml, declaresDarkScheme)
  );
  darkHtmlCache.set(rawHtml, darkHtml);
  return darkHtml;
}

function styleSheetsMayUseHas(doc: Document): boolean {
  for (const sheet of doc.querySelectorAll("style")) {
    if (cssMayUseHas(sheet.textContent ?? "")) return true;
  }
  return false;
}

/**
 * Layer 2 post-load computed-style contrast audit inside the sandboxed iframe.
 *
 * `plainAncestorWalk` is for tests: it makes every element walk its whole ancestor chain,
 * as mail using `:has()` does, so the result can be compared with the remembered lookup.
 */
export function applyDarkLuminanceInversion(
  doc: Document,
  declaresDarkScheme: boolean,
  options: { plainAncestorWalk?: boolean } = {}
): void {
  const win = doc.defaultView;
  if (!win || !doc.body) return;

  if (!declaresDarkScheme) {
    doc.body.style.backgroundColor = "transparent";
    doc.body.style.color = "#eceef2";
  }
  const rootBackground = declaresDarkScheme
    ? parseCssColor(win.getComputedStyle(doc.documentElement).backgroundColor)
    : null;
  const canvas = rootBackground ? compositeOver(rootBackground, DEFAULT_DARK_CANVAS) : DEFAULT_DARK_CANVAS;

  // The background an element without its own sits on: the nearest ancestor, below the
  // document element, whose computed background is opaque enough.
  //
  // Elements are visited in document order, so when one is reached every ancestor has
  // already had its turn, and an ancestor is only asked while its own descendants are being
  // visited. Writing a style on a descendant does not change the computed background of the
  // element above it: an element is styled from itself, its ancestors and their siblings.
  // Each ancestor is therefore asked once and its answer reused, instead of walking the
  // whole chain again for every descendant. `:has()` is the one selector that lets a
  // descendant restyle an ancestor; a mail whose style sheets could use it keeps the plain
  // walk.
  const ancestors = {
    parentOf: (el: Element) => el.parentElement,
    isBoundary: (el: Element) => el === doc.documentElement,
    valueOf: (el: Element): Rgba | null => {
      const pbg = parseCssColor(win.getComputedStyle(el).backgroundColor);
      return pbg && pbg.a > 0.25 ? compositeOver(pbg, canvas) : null;
    },
  };
  const nearestOpaqueBackground = options.plainAncestorWalk || styleSheetsMayUseHas(doc)
    ? createAncestorWalker(ancestors)
    : createAncestorResolver(ancestors);

  const elements = Array.from(doc.body.querySelectorAll("*")).slice(0, 4000);
  for (const el of elements) {
    if (el.nodeType !== 1) continue;
    const htmlEl = el as HTMLElement;
    if (htmlEl.getAttribute("data-waftmail-dark") === "1") continue;

    const style = win.getComputedStyle(htmlEl);
    const bg = parseCssColor(style.backgroundColor);
    let effBg = canvas;

    if (bg && bg.a > 0.15) {
      const darkened = declaresDarkScheme ? bg : darkenLightBackground(bg);
      if (darkened.r !== bg.r || darkened.g !== bg.g || darkened.b !== bg.b) {
        htmlEl.style.setProperty("background-color", formatCssColor(darkened), "important");
      }
      effBg = compositeOver(darkened, canvas);
    } else {
      // Check nearest opaque ancestor background so white text on dark badges stays untouched
      const inherited = nearestOpaqueBackground(htmlEl.parentElement);
      if (inherited) effBg = inherited;
    }

    const fg = parseCssColor(style.color);
    if (fg && fg.a > 0.15 && (!declaresDarkScheme || contrastRatio(compositeOver(fg, effBg), effBg) < 4.5)) {
      const lifted = liftForegroundForBackground(fg, effBg);
      if (lifted.r !== fg.r || lifted.g !== fg.g || lifted.b !== fg.b) {
        htmlEl.style.setProperty("color", formatCssColor(lifted), "important");
      }
    }

    const border = declaresDarkScheme ? null : parseCssColor(style.borderTopColor);
    if (border && border.a > 0.12 && relativeLuminance(border) > 0.55) {
      htmlEl.style.setProperty("border-color", "rgba(255, 255, 255, 0.14)", "important");
    }

    htmlEl.setAttribute("data-waftmail-dark", "1");
  }
}
