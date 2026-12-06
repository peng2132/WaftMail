import "@fontsource/spectral/latin-300.css";
import "@fontsource/spectral/latin-300-italic.css";
import "@fontsource/spectral/latin-400.css";
import "@fontsource/spectral/latin-500.css";
import "@fontsource/spectral/latin-600.css";
import "@fontsource/fragment-mono/latin-400.css";
import "@fontsource-variable/noto-serif-sc/wght.css";
import "./styles.css";

import { detectOs, initDownloads } from "./download";
import { initI18n, lang, onLang, t, type Lang } from "./i18n";
import { createLetterReader } from "./letter";
import { createMock } from "./mock";
import { createScene, type SceneHandle } from "./scene";

const root = document.documentElement;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

initI18n();

// ---- Download: one press starts the right installer -------------------------
const os = detectOs();
const paintDownloadLabels = () => {
  document.querySelectorAll<HTMLElement>("[data-download-label]").forEach((el) => {
    el.textContent = t(`dl.cta.${os}`);
  });
};
paintDownloadLabels();
initDownloads(os);

// ---- The letter -------------------------------------------------------------
// The sheet in the scene is drawn on a canvas. Where the system has a Songti face it
// is used as is; elsewhere the web face is fetched for just the words on the sheet.
function hasLocalFont(name: string) {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return false;
  const sample = "见字如面";
  ctx.font = "40px monospace";
  const plain = ctx.measureText(sample).width;
  ctx.font = `40px "${name}", monospace`;
  return Math.abs(ctx.measureText(sample).width - plain) > 0.5;
}

const songti = hasLocalFont("Songti SC");
const letterFor = (l: Lang) => ({
  greeting: t("letter.hi"),
  body: [t("letter.p1"), t("letter.p2"), t("letter.p3")],
  font:
    l === "zh"
      ? songti
        ? '"Songti SC", serif'
        : '"Noto Serif SC Variable", "SimSun", serif'
      : '"Spectral", Georgia, serif',
});

let scene: SceneHandle | null = null;
const reader = createLetterReader({
  from: () => scene?.sheetRect() ?? null,
  onShown: () => scene?.setSheetVisible(false),
  onHidden: () => scene?.closeLetter(),
});

// ---- The sky ----------------------------------------------------------------
const canvas = document.getElementById("sky") as HTMLCanvasElement;
scene = createScene(canvas, {
  letter: letterFor(lang()),
  reducedMotion,
  onLetterOut: () => reader.open(),
});
if (!scene) root.classList.add("no-webgl");

function inkSheet() {
  if (!scene || !("fonts" in document)) return;
  const copy = letterFor(lang());
  const words = copy.greeting + copy.body.join("");
  const faces =
    lang() === "zh"
      ? songti
        ? []
        : [document.fonts.load('600 64px "Noto Serif SC Variable"', words), document.fonts.load('400 33px "Noto Serif SC Variable"', words)]
      : [document.fonts.load('600 64px "Spectral"', words), document.fonts.load('400 33px "Spectral"', words)];
  Promise.all(faces)
    .then(() => scene?.setLetter(copy))
    .catch(() => undefined);
}
inkSheet();
if (scene && "fonts" in document) document.fonts.ready.then(() => scene?.relayout());

document.querySelector("[data-open-letter]")?.addEventListener("click", () => {
  // With no scene there is no envelope to draw it from: the letter simply appears.
  if (scene) scene.openLetter();
  else reader.open();
});

// ---- Everyday walkthrough ---------------------------------------------------
const story = document.querySelector<HTMLElement>("[data-story]");
const stepItems = Array.from(document.querySelectorAll<HTMLElement>("[data-steps] li"));
const mockRoot = document.querySelector<HTMLElement>("[data-mock]");
const STEPS = stepItems.length;

function scrollToStep(i: number) {
  if (!story) return;
  const top = story.getBoundingClientRect().top + window.scrollY;
  const travel = story.offsetHeight - window.innerHeight;
  window.scrollTo({ top: top + (travel * (i + 0.5)) / STEPS, behavior: reducedMotion ? "auto" : "smooth" });
}

const mock = mockRoot ? createMock(mockRoot, lang, scrollToStep) : null;
let activeStep = -1;

function setStep(i: number) {
  if (i === activeStep) return;
  activeStep = i;
  stepItems.forEach((li, n) => {
    li.classList.toggle("active", n === i);
    li.querySelector("button")?.setAttribute("aria-current", n === i ? "step" : "false");
  });
  mock?.setStep(i);
}

function readStory() {
  if (!story) return;
  const r = story.getBoundingClientRect();
  const travel = Math.max(r.height - window.innerHeight, 1);
  const p = Math.min(0.9999, Math.max(0, -r.top / travel));
  setStep(Math.floor(p * STEPS));
}

let queued = false;
window.addEventListener(
  "scroll",
  () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      readStory();
    });
  },
  { passive: true },
);
window.addEventListener("resize", readStory);
stepItems.forEach((li, i) => li.querySelector("button")?.addEventListener("click", () => scrollToStep(i)));
readStory();

// ---- Language ---------------------------------------------------------------
onLang(() => {
  paintDownloadLabels();
  mock?.refresh();
  inkSheet();
  scene?.relayout();
});

// ---- Reveal on scroll -------------------------------------------------------
const reveals = document.querySelectorAll<HTMLElement>(".reveal");
if ("IntersectionObserver" in window && !reducedMotion) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("in");
        seen.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px", threshold: 0.1 },
  );
  reveals.forEach((el) => seen.observe(el));
} else {
  reveals.forEach((el) => el.classList.add("in"));
}

// ---- In-page links ----------------------------------------------------------
document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!a) return;
  const href = a.getAttribute("href")!;
  const target = document.querySelector<HTMLElement>(href);
  if (!target) return;
  e.preventDefault();
  const go = () => {
    target.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", href);
  };
  // A link inside the open letter puts the letter away first.
  if (reader.isOpen()) void reader.close().then(go);
  else go();
});
