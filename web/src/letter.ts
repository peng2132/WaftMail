import type { ScreenRect } from "./scene";

// The letter itself, as a page you can read. The scene draws a sheet out of the
// envelope; this takes over from exactly where that sheet is, unfolds it to full
// size, and lets the words arrive. Putting it away runs the same thing backwards.

interface ReaderOptions {
  /** Where the sheet is on screen right now, or null when there is no scene. */
  from(): ScreenRect | null;
  /** The page letter is showing: the sheet in the scene can be hidden. */
  onShown(): void;
  /** The page letter is gone: the sheet goes back into its envelope. */
  onHidden(): void;
}

export function createLetterReader(options: ReaderOptions) {
  const layer = document.querySelector<HTMLElement>("[data-letter-layer]");
  const sheet = layer?.querySelector<HTMLElement>("[data-letter]");
  if (!layer || !sheet) return { open() {}, close: () => Promise.resolve(), isOpen: () => false };

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let state: "closed" | "opening" | "open" | "closing" = "closed";
  let motion: Animation | null = null;
  let writeTimer = 0;
  let returnFocus: HTMLElement | null = null;

  sheet.querySelectorAll<HTMLElement>("[data-ink]").forEach((el, n) => el.style.setProperty("--n", String(n)));

  /** The transform that lays the full-size page over the small sheet in the scene. */
  function over(rect: ScreenRect) {
    const page = sheet!.getBoundingClientRect();
    // Pinned by the top edge, so the page unfolds downward from the fold.
    const topX = rect.cx + (Math.sin(rect.angle) * rect.height) / 2;
    const topY = rect.cy - (Math.cos(rect.angle) * rect.height) / 2;
    const dx = topX - (page.left + page.width / 2);
    const dy = topY - page.top;
    const sx = rect.width / page.width;
    const sy = rect.height / page.height;
    return `translate(${dx}px, ${dy}px) rotate(${rect.angle}rad) scale(${sx}, ${sy})`;
  }

  function open() {
    if (state !== "closed") return;
    state = "opening";
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    layer!.hidden = false;
    sheet!.scrollTop = 0;
    document.documentElement.style.overflow = "hidden";

    const rect = options.from();
    const keyframes: Keyframe[] =
      rect && !reduced
        ? [{ transform: over(rect), boxShadow: "0 4px 14px rgba(0, 8, 60, 0.18)" }, { transform: "none" }]
        : [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }];
    motion = sheet!.animate(keyframes, {
      duration: reduced ? 1 : rect ? 1250 : 500,
      easing: "cubic-bezier(0.3, 0.9, 0.25, 1)",
      fill: "backwards",
    });
    requestAnimationFrame(() => {
      layer!.classList.add("on");
      options.onShown();
    });
    writeTimer = window.setTimeout(() => sheet!.classList.add("written"), reduced ? 0 : rect ? 620 : 120);
    motion.finished
      .then(() => {
        if (state !== "opening") return;
        state = "open";
        sheet!.focus({ preventScroll: true });
      })
      .catch(() => undefined);
  }

  function close(): Promise<void> {
    if (state !== "open" && state !== "opening") return Promise.resolve();
    state = "closing";
    window.clearTimeout(writeTimer);
    motion?.cancel();
    sheet!.classList.remove("written");
    layer!.classList.remove("on");

    const rect = options.from();
    const keyframes: Keyframe[] =
      rect && !reduced
        ? [{ transform: "none" }, { transform: over(rect), boxShadow: "0 4px 14px rgba(0, 8, 60, 0.18)" }]
        : [{ opacity: 1 }, { opacity: 0 }];
    motion = sheet!.animate(keyframes, {
      duration: reduced ? 1 : rect ? 760 : 260,
      delay: reduced ? 0 : 140,
      easing: "cubic-bezier(0.55, 0, 0.3, 1)",
      fill: "forwards",
    });
    return motion.finished
      .catch(() => undefined)
      .then(() => {
        layer!.hidden = true;
        motion?.cancel();
        motion = null;
        document.documentElement.style.overflow = "";
        state = "closed";
        options.onHidden();
        returnFocus?.focus({ preventScroll: true });
      });
  }

  layer.addEventListener("click", (e) => {
    if ((e.target as Element).closest("[data-letter-close]")) void close();
  });

  document.addEventListener("keydown", (e) => {
    if (state === "closed") return;
    if (e.key === "Escape") {
      e.preventDefault();
      void close();
      return;
    }
    if (e.key !== "Tab") return;
    // Keep the keyboard inside the letter while it is open.
    const stops = Array.from(sheet!.querySelectorAll<HTMLElement>("a[href], button"));
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === sheet)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  });

  return { open, close, isOpen: () => state !== "closed" };
}
