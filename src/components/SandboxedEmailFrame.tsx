import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  applyDarkLuminanceInversion,
  transformHtmlForDarkModeCached,
} from "@/lib/darkFormatter";
import { createFrameCoalescer, frameOrTimeout, type FrameCoalescer } from "@/lib/frameCoalescer";
import { jsonEqual } from "@/lib/jsonEqual";
import { perfMeasureFromMark, perfMeasureSince, perfNow, perfTime } from "@/lib/perf";
import {
  applyTranslatedRecord,
  collectAndWrapParagraphs,
  providerLabel as formatProviderLabel,
  restoreDocumentTranslation,
} from "@/lib/emailTranslator";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { MoveHorizontal } from "lucide-react";
import { toast } from "sonner";
import { openMailLink } from "@/lib/mailConfirmation";
import { dispatchMailTextAction } from "@/lib/mailTextSelection";
import { api } from "@/lib/tauri";
import { cn } from "@/lib/cn";
import type { AttachmentInfo } from "@/types/mail";

interface RenderedLink {
  href: string;
  label: string;
  rects: { left: number; top: number; width: number; height: number }[];
}

const OVERFLOW_TOLERANCE = 4;

function horizontalBounds(scroll: Element) {
  const overflow = scroll.scrollWidth - scroll.clientWidth;
  if (overflow <= OVERFLOW_TOLERANCE) return null;
  const rtl = scroll.ownerDocument.defaultView?.getComputedStyle(scroll).direction === "rtl";
  return rtl ? { min: -overflow, max: 0 } : { min: 0, max: overflow };
}

function keepWideTablesReachable(doc: Document, viewportWidth: number) {
  const view = doc.defaultView;
  if (!view) return;
  const clipped = new Set<HTMLElement>();
  const centered = new Set<HTMLElement>();
  for (const table of doc.querySelectorAll("table")) {
    const bounds = table.getBoundingClientRect();
    if (bounds.width <= viewportWidth + OVERFLOW_TOLERANCE || bounds.height === 0) continue;
    for (let wrapper = table.parentElement; wrapper && wrapper !== doc.body; wrapper = wrapper.parentElement) {
      if (clipped.has(wrapper) || !wrapper.clientWidth || !wrapper.clientHeight) continue;
      const left = wrapper.getBoundingClientRect().left + wrapper.clientLeft;
      const right = left + wrapper.clientWidth;
      if (bounds.left >= left - OVERFLOW_TOLERANCE && bounds.right <= right + OVERFLOW_TOLERANCE) continue;
      const style = view.getComputedStyle(wrapper);
      if (wrapper === table.parentElement &&
          (style.display === "flex" || style.display === "inline-flex") &&
          style.flexDirection === "row" && style.justifyContent === "center") {
        centered.add(wrapper);
      }
      if ((style.overflowX === "hidden" || style.overflowX === "clip") &&
          style.overflowY !== "auto" && style.overflowY !== "scroll" &&
          wrapper.scrollHeight <= wrapper.clientHeight + OVERFLOW_TOLERANCE) {
        clipped.add(wrapper);
      }
    }
  }
  // A fixed-width table can otherwise be cut off before it reaches the iframe's scroll area.
  for (const wrapper of clipped) wrapper.style.setProperty("overflow", "visible", "important");
  // A centered flex child can protrude past the start of the scroll area.
  for (const wrapper of centered) wrapper.style.setProperty("justify-content", "safe center", "important");
}

function renderedLinks(doc: Document): RenderedLink[] {
  const links: RenderedLink[] = [];
  for (const node of doc.querySelectorAll("a[data-waftmail-link], area[data-waftmail-link]")) {
    const href = node.getAttribute("data-waftmail-link")!;
    const el = node as HTMLElement;
    const visibleText = (el.childElementCount === 0 ? el.textContent : el.innerText)?.trim() ?? node.textContent?.trim();
    const label = visibleText || node.getAttribute("alt") || node.querySelector("img")?.alt || href;
    const style = doc.defaultView?.getComputedStyle(node);
    if (style?.visibility === "hidden" || style?.opacity === "0" || style?.pointerEvents === "none") continue;
    const pictures = Array.from(node.querySelectorAll("img"), (img) => img.getBoundingClientRect());
    const boxes = pictures.length && !node.textContent?.trim() ? pictures : [...node.getClientRects(), ...pictures];
    const rects = boxes.filter((r) => r.width > 0 && r.height > 0)
      .map(({left, top, width, height}) => ({left, top, width, height}));
    if (rects.length) links.push({href, label, rects});
  }
  return links;
}

export interface EmailTranslationState {
  status: "idle" | "working" | "done" | "failed";
  detectedLanguage?: string | null;
  providerLabel?: string;
  error?: string | null;
  translatedCount?: number;
}

export const SandboxedEmailFrame = memo(function SandboxedEmailFrame({
  html,
  allowRemoteImages,
  darken,
  isDark,
  declaresDarkScheme,
  inlineImages,
  textZoom,
  messageId,
  translationTarget,
  translationNonce = 0,
  translationForceRefresh = false,
  translationProvider = "google",
  onTranslationUpdate,
}: {
  html: string;
  allowRemoteImages: boolean;
  darken: boolean;
  isDark: boolean;
  declaresDarkScheme: boolean;
  inlineImages?: readonly AttachmentInfo[];
  textZoom: number;
  messageId?: string;
  translationTarget?: string | null;
  translationNonce?: number;
  translationForceRefresh?: boolean;
  translationProvider?: string;
  onTranslationUpdate?: (state: EmailTranslationState) => void;
}) {
  useUiLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const quotesExpandedRef = useRef(false);
  const scaleRef = useRef(1);
  const lastWidthRef = useRef(0);
  const translationJobRef = useRef(0);
  const translationTargetRef = useRef<string | null | undefined>(translationTarget);
  const translationNonceRef = useRef(translationNonce);
  const translationForceRef = useRef(translationForceRefresh);
  const translationProviderRef = useRef(translationProvider);
  const messageIdRef = useRef(messageId);
  const onTranslationUpdateRef = useRef(onTranslationUpdate);

  translationTargetRef.current = translationTarget;
  translationNonceRef.current = translationNonce;
  translationForceRef.current = translationForceRefresh;
  translationProviderRef.current = translationProvider;
  messageIdRef.current = messageId;
  onTranslationUpdateRef.current = onTranslationUpdate;

  const [links, setLinks] = useState<RenderedLink[]>([]);
  const [hoveredHref, setHoveredHref] = useState("");
  const [focusedHref, setFocusedHref] = useState("");
  const activeHref = hoveredHref || focusedHref;
  const previewId = useId();
  const [lastPreview, setLastPreview] = useState<{
    href: string;
    value: Awaited<ReturnType<typeof api.previewMailLink>>;
  } | null>(null);
  const preview = lastPreview?.href === activeHref ? lastPreview.value : null;
  useEffect(() => {
    setHoveredHref("");
    setFocusedHref("");
  }, [messageId, html]);
  useEffect(() => {
    let current = true;
    if (activeHref) void api.previewMailLink(activeHref).then((value) => {
      if (current) setLastPreview({ href: activeHref, value });
    }).catch(() => {});
    return () => { current = false; };
  }, [activeHref]);
  const menuLink = useRef<RenderedLink | null>(null);
  const [height, setHeight] = useState(140);
  const [horizontalScroll, setHorizontalScroll] = useState<{ min: number; max: number; left: number } | null>(null);
  const [quotesExpanded, setQuotesExpanded] = useState(false);
  // Height changes animate only after the first measurement, so a freshly opened mail
  // appears at its real size instead of visibly growing from the placeholder height.
  const [settled, setSettled] = useState(false);
  const inlineImagesRef = useRef(inlineImages);
  inlineImagesRef.current = inlineImages;

  const isDarkActive = darken && isDark;
  // When user disables "调暗邮件" while app is dark, render email on a true light paper card
  const isLightPaperInDark = isDark && !darken;
  const colorScheme = isDark && !isLightPaperInDark ? "dark" : "light";

  const preparedHtml = useMemo(() => {
    if (isDarkActive) {
      return transformHtmlForDarkModeCached(html, declaresDarkScheme);
    }
    return html;
  }, [html, isDarkActive, declaresDarkScheme]);

  const srcDocBuiltAt = useRef(0);
  // Never rebuild srcDoc when toggling quotes — keeps iframe zero-flash!
  const srcDoc = useMemo(() => {
    srcDocBuiltAt.current = perfNow();
    const bodyBg = isLightPaperInDark ? "#ffffff" : "transparent";
    const bodyPadding = isLightPaperInDark ? "18px 20px" : "2px 0";
    const textColor = colorScheme === "dark" ? "#eceef2" : "#18181c";
    const linkColor = colorScheme === "dark" ? "#7cb3ff" : "#1d4ed8";

    // A different scheme on the iframe and its document gives the transparent canvas an opaque backdrop.
    return `<!doctype html>
<html style="color-scheme: ${colorScheme} !important;">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: ${allowRemoteImages ? "https:" : ""}; font-src data:; media-src 'none'; frame-src 'none'; form-action 'none';">
<base target="_blank">
<style>
  html, body {
    margin: 0;
    padding: ${bodyPadding};
    height: auto !important;
    min-height: 0 !important;
    background: ${bodyBg};
    color: ${textColor};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    font-size: ${Math.round(14.5 * textZoom * 10) / 10}px;
    line-height: 1.7;
    word-wrap: break-word;
    -webkit-font-smoothing: auto;
  }
  html { overflow-x: auto !important; overflow-y: hidden !important; }
  body { overflow: visible !important; }
  ::selection { background-color: ${colorScheme === "dark" ? "rgba(89,143,255,0.40)" : "rgba(59,130,246,0.25)"}; }
  font.waftmail-tr { font: inherit; color: inherit; }
  table { max-width: 100%; }
  img { max-width: 100%; border-radius: 6px; }
  img:not([height]) { height: auto; }
  a { color: ${linkColor}; text-decoration: none; }
  [data-waftmail-link] { cursor: pointer; }
  a:hover { text-decoration: underline; }
  pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .waftmail-quote-block { display: none; }
  html.waftmail-quotes-open .waftmail-quote-block { display: block; margin-top: 12px; }
</style>
</head>
<body>${preparedHtml}</body>
</html>`;
  }, [
    preparedHtml,
    allowRemoteImages,
    colorScheme,
    isLightPaperInDark,
    textZoom,
  ]);

  const measureNow = useCallback((doc: Document) => {
    if (!doc.body || doc !== iframeRef.current?.contentDocument) return;
    perfTime("waft:mail-measure", () => {
      const scroll = doc.scrollingElement ?? doc.documentElement;
      const bounds = horizontalBounds(scroll);
      const horizontal = bounds
        ? { ...bounds, left: Math.round(Math.min(bounds.max, Math.max(bounds.min, scroll.scrollLeft))) }
        : null;
      setHorizontalScroll((old) => jsonEqual(old, horizontal) ? old : horizontal);
      const nextLinks = renderedLinks(doc);
      setLinks((old) => jsonEqual(old, nextLinks) ? old : nextLinks);
      // Measure body rather than documentElement so shrinking translated text contracts iframe cleanly
      const rectHeight = doc.body.getBoundingClientRect().height;
      const scaledScroll = doc.body.scrollHeight * scaleRef.current;
      const next = Math.max(40, Math.ceil(Math.max(rectHeight, scaledScroll)) + 16);
      setHeight((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    });
  }, []);

  // Loading, timers, every image and the resize observer all ask for a measurement, often
  // several within one frame, and each one lays the mail out and visits every link. The
  // first request of a frame is measured at once, as before; the rest of that frame is
  // answered by one measurement at the start of the next.
  const measureQueue = useRef<FrameCoalescer<Document> | null>(null);
  if (!measureQueue.current) {
    measureQueue.current = createFrameCoalescer<Document>(
      (doc) => measureNow(doc),
      frameOrTimeout(window, 100)
    );
  }
  const measureHeight = useCallback((doc: Document) => {
    if (!doc.body || doc !== iframeRef.current?.contentDocument) return;
    measureQueue.current?.request(doc);
  }, []);
  useEffect(() => () => measureQueue.current?.cancel(), []);

  const recomputeScale = useCallback(
    (doc: Document) => {
      const iframe = iframeRef.current;
      const container = containerRef.current;
      if (!doc.body || !iframe || doc !== iframe.contentDocument) return;

      const viewportWidth = () => container?.clientWidth || iframe.clientWidth || 680;
      const contentWidth = () => Math.max(doc.body.scrollWidth, doc.documentElement.scrollWidth);
      let availWidth = viewportWidth();
      doc.documentElement.style.zoom = "1";
      keepWideTablesReachable(doc, availWidth);
      let naturalWidth = contentWidth();
      if (container && container.dataset.mailWide === undefined &&
          availWidth > 120 && naturalWidth > availWidth + OVERFLOW_TOLERANCE) {
        // Measure the fit against the expanded column before rendering its scroll control.
        container.dataset.mailWide = "";
        availWidth = viewportWidth();
        naturalWidth = contentWidth();
      }
      lastWidthRef.current = availWidth;
      const fit = availWidth > 120 && naturalWidth > availWidth + OVERFLOW_TOLERANCE ? availWidth / naturalWidth : 1;
      // Once fitting would make the whole message too small, keep its text at full size.
      const scale = fit >= 0.55 ? fit : 1;
      scaleRef.current = scale;
      doc.documentElement.style.zoom = String(scale);
      measureHeight(doc);
    },
    [measureHeight]
  );

  const fillInlineImages = useCallback((doc: Document) => {
    const images = inlineImagesRef.current;
    if (!images?.length) return;
    const key = (value: string) => value.trim().replace(/^<|>$/g, "").toLowerCase();
    const byCid = new Map<string, string>();
    for (const { contentId, previewDataUrl } of images) {
      if (contentId && previewDataUrl && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(previewDataUrl)) {
        byCid.set(key(contentId), previewDataUrl);
      }
    }
    for (const img of doc.querySelectorAll<HTMLImageElement>("img[src]")) {
      const src = img.getAttribute("src") ?? "";
      const data = /^cid:/i.test(src) ? byCid.get(key(src.slice(4))) : undefined;
      if (!data) continue;
      img.addEventListener("load", () => recomputeScale(doc), { once: true });
      img.src = data;
    }
  }, [recomputeScale]);

  useEffect(() => {
    const doc = iframeRef.current?.contentDocument;
    if (doc) fillInlineImages(doc);
  }, [inlineImages, fillInlineImages]);

  const runLiveTranslation = useCallback(
    async (
      doc: Document,
      targetLang: string | null | undefined,
      forceRefresh: boolean
    ) => {
      const jobId = ++translationJobRef.current;

      if (!targetLang) {
        const restored = restoreDocumentTranslation(doc);
        if (restored) {
          recomputeScale(doc);
        }
        onTranslationUpdateRef.current?.({ status: "idle" });
        return;
      }

      const records = collectAndWrapParagraphs(doc, targetLang);
      const activeProviderLabel = formatProviderLabel(
        translationProviderRef.current
      );

      if (records.length === 0) {
        onTranslationUpdateRef.current?.({
          status: "done",
          providerLabel: activeProviderLabel,
          translatedCount: 0,
        });
        return;
      }

      onTranslationUpdateRef.current?.({
        status: "working",
        providerLabel: activeProviderLabel,
      });

      const isLlm =
        translationProviderRef.current === "ai" ||
        translationProviderRef.current === "custom_llm";
      const batchSize = isLlm ? 12 : 30;
      let detectedLanguage: string | null = null;
      let resolvedLabel = activeProviderLabel;
      let failedCount = 0;
      let firstError: string | null = null;

      const batches: (typeof records)[] = [];
      for (let start = 0; start < records.length; start += batchSize) {
        batches.push(records.slice(start, start + batchSize));
      }
      // An AI service answers each batch slowly but takes several at once. Batches are
      // started in reading order, so the top of the mail still turns over first.
      const lanes = isLlm ? 3 : 1;
      let next = 0;
      const translateNext = async () => {
        while (next < batches.length) {
          if (jobId !== translationJobRef.current) return;
          const slice = batches[next++];
          try {
            const res = await api.translateSegments({
              messageId: messageIdRef.current || "inline-mail",
              targetLang,
              segments: slice.map((r) => r.html),
              forceRefresh,
            });
            if (jobId !== translationJobRef.current) return;
            if (!detectedLanguage && res.detectedLanguage) {
              detectedLanguage = res.detectedLanguage;
            }
            if (res.providerLabel) {
              resolvedLabel = res.providerLabel;
            }
            res.translations.forEach((tr, idx) => {
              const rec = slice[idx];
              if (rec && tr && tr.trim().length > 0) {
                applyTranslatedRecord(doc, rec, tr);
              }
            });
            measureHeight(doc);
          } catch (err) {
            if (jobId !== translationJobRef.current) return;
            failedCount += 1;
            if (!firstError) firstError = String(err);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(lanes, batches.length) }, translateNext));

      if (jobId !== translationJobRef.current) return;
      recomputeScale(doc);

      if (failedCount > 0 && failedCount === batches.length) {
        restoreDocumentTranslation(doc);
        recomputeScale(doc);
        onTranslationUpdateRef.current?.({
          status: "failed",
          providerLabel: resolvedLabel,
          error: firstError || uiText("翻译失败，请重试"),
        });
      } else {
        onTranslationUpdateRef.current?.({
          status: "done",
          detectedLanguage,
          providerLabel: resolvedLabel,
          translatedCount: records.length,
          error: firstError,
        });
      }
    },
    [measureHeight, recomputeScale]
  );

  const attachDocument = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!doc || !doc.body || !doc.body.childNodes.length) return false;

    if (doc.documentElement.dataset.waftmailBound !== "1") {
      doc.documentElement.dataset.waftmailBound = "1";
      // Keep the column expanded until this document is replaced, including after it fits.
      if (containerRef.current) delete containerRef.current.dataset.mailWide;

      if (isDarkActive) {
        perfTime("waft:dark-layer2", () => applyDarkLuminanceInversion(doc, declaresDarkScheme));
      }

      doc.documentElement.classList.toggle(
        "waftmail-quotes-open",
        quotesExpandedRef.current
      );

      recomputeScale(doc);

      fillInlineImages(doc);
      const imgs = Array.from(doc.querySelectorAll("img"));
      // Link hit areas live outside the iframe, so horizontal scrolling moves them too.
      doc.addEventListener("scroll", () => measureHeight(doc), { passive: true });
      // On script-disabled WebKit mail the native host routes this click instead.
      doc.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        dispatchMailTextAction(iframe, "menu", { x: event.clientX, y: event.clientY });
      });
      doc.addEventListener("keydown", (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          if (dispatchMailTextAction(iframe, "menu")) event.preventDefault();
        } else if (!event.shiftKey && event.key.toLowerCase() === "t") {
          if (dispatchMailTextAction(iframe, "translate")) event.preventDefault();
        }
      });
      for (const img of imgs) {
        if (!img.complete) {
          img.addEventListener("load", () => recomputeScale(doc), { once: true });
          img.addEventListener("error", () => measureHeight(doc), { once: true });
        }
      }

      roRef.current?.disconnect();
      const ro = new ResizeObserver((entries) => {
        const containerWidth = containerRef.current?.clientWidth || 0;
        const widthChanged =
          entries.some((e) => e.target === containerRef.current) &&
          Math.abs(containerWidth - lastWidthRef.current) >= 4;
        if (widthChanged) {
          recomputeScale(doc);
        } else {
          measureHeight(doc);
        }
      });
      ro.observe(doc.body);
      if (containerRef.current) {
        ro.observe(containerRef.current);
      }
      roRef.current = ro;

      if (translationTargetRef.current) {
        void runLiveTranslation(
          doc,
          translationTargetRef.current,
          translationForceRef.current
        );
      }
    } else {
      measureHeight(doc);
    }
    return true;
  }, [
    isDarkActive,
    declaresDarkScheme,
    fillInlineImages,
    measureHeight,
    recomputeScale,
    runLiveTranslation,
  ]);

  useEffect(() => {
    // A measurement still waiting for its frame belongs to the mail shown until now.
    measureQueue.current?.flush();
    quotesExpandedRef.current = false;
    setLinks([]);
    setHorizontalScroll(null);
    menuLink.current = null;
    setQuotesExpanded(false);
    setSettled(false);
    scaleRef.current = 1;
    translationJobRef.current += 1;

    const raf = window.requestAnimationFrame(() => {
      attachDocument();
    });
    const timers = [30, 120, 350, 900].map((ms) =>
      window.setTimeout(() => {
        if (attachDocument() && ms >= 350) setSettled(true);
      }, ms)
    );

    return () => {
      window.cancelAnimationFrame(raf);
      timers.forEach((t) => window.clearTimeout(t));
      roRef.current?.disconnect();
      translationJobRef.current += 1;
    };
  }, [srcDoc, attachDocument]);

  useEffect(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc || doc.documentElement?.dataset.waftmailBound !== "1") return;
    void runLiveTranslation(doc, translationTarget, translationForceRefresh);
  }, [
    translationTarget,
    translationNonce,
    translationForceRefresh,
    runLiveTranslation,
  ]);

  useEffect(() => {
    quotesExpandedRef.current = quotesExpanded;
    const doc = iframeRef.current?.contentDocument;
    if (!doc || doc.documentElement?.dataset.waftmailBound !== "1") return;
    doc.documentElement.classList.toggle("waftmail-quotes-open", quotesExpanded);
    recomputeScale(doc);
  }, [quotesExpanded, recomputeScale]);

  const hasQuoteMarker = html.includes("waftmail-quote-block");
  const activate = (link: RenderedLink) => {
    if (messageId) void openMailLink(messageId, link.href, link.label);
  };
  const linkAtPointer = (link: RenderedLink, x: number, y: number) => {
    const frame = iframeRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc) return false;
    const bounds = frame.getBoundingClientRect();
    const target = doc.elementFromPoint(x - bounds.left, y - bounds.top)?.closest("a[data-waftmail-link],area[data-waftmail-link]");
    if (target?.getAttribute("data-waftmail-link") === link.href) return true;
    // An image, translation or layout change may have moved the original link.
    measureHeight(doc);
    return false;
  };

  return (
    <div ref={containerRef} className="w-full min-w-0">
      {horizontalScroll && (
        <div className="mb-2 flex items-center gap-2 text-[var(--waftmail-ink-3)]">
          <MoveHorizontal aria-hidden="true" className="size-4 shrink-0" />
          <input
            type="range"
            min={horizontalScroll.min}
            max={horizontalScroll.max}
            value={horizontalScroll.left}
            aria-label={uiText("横向滚动邮件正文")}
            title={uiText("横向滚动邮件正文")}
            className="waftmail-mail-scroll h-5 min-w-0 flex-1 cursor-ew-resize rounded-md focus-visible:outline-2 focus-visible:outline-[var(--waftmail-accent)]"
            onChange={(event) => {
              const doc = iframeRef.current?.contentDocument;
              const scroll = doc?.scrollingElement;
              if (!doc || !scroll) return;
              const fraction = (event.currentTarget.valueAsNumber - horizontalScroll.min) /
                (horizontalScroll.max - horizontalScroll.min);
              const width = containerRef.current?.clientWidth;
              if (width && Math.abs(width - lastWidthRef.current) >= OVERFLOW_TOLERANCE) {
                recomputeScale(doc);
              }
              // Resizing or late content can change the range before React paints its new bounds.
              const bounds = horizontalBounds(scroll);
              if (bounds) scroll.scrollLeft = bounds.min + fraction * (bounds.max - bounds.min);
              measureHeight(doc);
            }}
          />
        </div>
      )}
      <div className="relative isolate">
      <iframe
        ref={iframeRef}
        data-mail-selection-source={messageId}
        title={uiText("邮件正文")}
        srcDoc={srcDoc}
        onLoad={() => {
          const doc = iframeRef.current?.contentDocument;
          if (!doc) return;
          perfMeasureSince("waft:mail-frame-load", srcDocBuiltAt.current);
          perfMeasureFromMark("waft:thread-open-to-body", "waft:thread-open");
          if (!attachDocument()) return;
          recomputeScale(doc);
        }}
        sandbox="allow-same-origin"
        style={{ height: `${height}px`, colorScheme }}
        className={cn(
          "w-full border-0 block opacity-100",
          settled &&
            "transition-[height] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
          isLightPaperInDark
            ? "rounded-xl bg-white shadow-[0_1px_3px_rgba(0,0,0,0.28)]"
            : "bg-transparent"
        )}
      />
      {/* WebKit blocks script callbacks inside script-disabled mail. The app owns the clickable
          rectangles while the actual message remains in its sandbox. */}
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {links.flatMap((link, index) => link.rects.map((rect, part) => (
              <button type="button" role="link" key={index + "-" + part} aria-label={link.label}
                aria-describedby={activeHref === link.href && preview ? previewId : undefined}
                onMouseEnter={() => setHoveredHref(link.href)} onMouseLeave={() => setHoveredHref("")}
                onFocus={() => setFocusedHref(link.href)} onBlur={() => setFocusedHref("")}
                title={link.href} tabIndex={part === 0 ? 0 : -1} aria-hidden={part !== 0 || undefined}
                className="absolute cursor-pointer pointer-events-auto bg-transparent border-0 p-0 focus-visible:outline-2 focus-visible:outline-[var(--waftmail-accent)]"
                style={rect}
                onClick={(e) => {
                  if (!e.detail || linkAtPointer(link, e.clientX, e.clientY)) activate(link);
                }}
                onAuxClick={(e) => {
                  if (e.button !== 1) return;
                  e.preventDefault();
                  if (linkAtPointer(link, e.clientX, e.clientY)) activate(link);
                }}
                onContextMenu={(e) => {
                  const frame = iframeRef.current;
                  const bounds = frame?.getBoundingClientRect();
                  if (frame && bounds && dispatchMailTextAction(frame, "menu", {
                    x: e.clientX - bounds.left, y: e.clientY - bounds.top,
                  })) {
                    e.preventDefault();
                    return;
                  }
                  if (linkAtPointer(link, e.clientX, e.clientY)) menuLink.current = link;
                  else e.preventDefault();
                }}
              />
            )))}
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="waftmail-dropdown-menu z-[230] min-w-32 rounded-xl p-1.5 text-sm">
            <ContextMenu.Item className="rounded-md px-2 py-1 outline-none focus:bg-[var(--waftmail-wash)]"
              onSelect={() => { if (menuLink.current) activate(menuLink.current); }}>{uiText("打开链接")}</ContextMenu.Item>
            <ContextMenu.Item className="rounded-md px-2 py-1 outline-none focus:bg-[var(--waftmail-wash)]"
              onSelect={() => {
                if (menuLink.current) void navigator.clipboard.writeText(menuLink.current.href)
                  .then(() => toast.success(uiText("链接地址已复制"))).catch((e) => toast.error(uiDiagnostic(e)));
              }}>{uiText("复制链接地址")}</ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      </div>
      {activeHref && preview && (
        <div id={previewId} role="status" dir="ltr" className="pointer-events-none fixed bottom-3 right-3 z-[220] max-w-[min(75vw,40rem)] break-all rounded-md border border-[var(--waftmail-border)] bg-[var(--waftmail-surface)] px-3 py-1.5 text-xs text-[var(--waftmail-ink)] shadow">
          {preview.via && <span>{uiText("经 {0} ·", preview.via)} </span>}
          {preview.unknownDestination ? uiText("最终网站未知") : <><strong>{preview.site}</strong>{preview.host !== preview.site && `（${preview.host}）`}</>}
        </div>
      )}
      {hasQuoteMarker && (
        <button
          type="button"
          onClick={() => setQuotesExpanded((v) => !v)}
          className="mt-2 inline-flex items-center gap-1 rounded-full border border-[var(--waftmail-border)] bg-[var(--waftmail-wash)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash-strong)] press-scale cursor-default"
        >
          <span>{quotesExpanded ? uiText("收起引用内容") : uiText("··· 展开历史引用")}</span>
        </button>
      )}
    </div>
  );
});
