import { uiText } from "@/i18n";
import {
  BUTTON_AT,
  EXIT_DURATION,
  SETTLED_AT,
  drawIntro,
  introLayout,
  paletteFor,
} from "./scene";

// Someone who clicks or types before the scene has finished arriving wants it sooner.
const HURRY_RATE = 3.4;
const REDUCED_FADE = 0.28;

interface IntroControls {
  /** Freezes the scene on one frame. */
  seek: (time: number, exitAt?: number, pointerX?: number, pointerY?: number) => void;
  stop: () => void;
}

function play(onEnter: () => void): IntroControls | undefined {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const palette = paletteFor(
    document.documentElement.classList.contains("dark") ? "dark" : "light"
  );

  const host = document.createElement("div");
  host.setAttribute("role", "dialog");
  host.setAttribute("aria-modal", "true");
  host.style.cssText =
    "position:fixed;inset:0;z-index:2147483646;contain:strict;cursor:default;";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "display:block;width:100%;height:100%;";
  // The title-bar strip still moves the window while the scene covers it.
  const dragStrip = document.createElement("div");
  dragStrip.setAttribute("data-tauri-drag-region", "");
  dragStrip.style.cssText = "position:absolute;top:0;left:0;right:0;height:52px;";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "waftmail-intro-enter";
  button.style.setProperty("--intro-button-text", palette.buttonText);
  host.append(canvas, dragStrip, button);
  document.body.append(host);

  let time = 0;
  let rate = 1;
  let exitAt = Infinity;
  let last = performance.now();
  let frame = 0;
  let finished = false;
  let frozen = false;
  let entered = false;
  let buttonShown = false;
  // The scene leans toward the pointer and the wind quickens over the button; both are
  // eased so nothing snaps.
  let targetX = 0;
  let targetY = 0;
  let pointerX = 0;
  let pointerY = 0;
  let hovering = false;
  let quicken = 0;
  let drift = 0;
  let laidOutFor = "";
  let enterLabel = "";

  const paint = (at: number, leaveAt: number) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    if (laidOutFor !== `${width}x${height}`) {
      laidOutFor = `${width}x${height}`;
      const layout = introLayout(width, height);
      button.style.top = `${layout.buttonY}px`;
      // Never smaller than the app's own body text, however small the window.
      button.style.fontSize = `${Math.max(13, 15 * layout.unit)}px`;
    }
    // The saved interface language can arrive a moment after the scene starts.
    const label = uiText("开始使用");
    if (label !== enterLabel) {
      enterLabel = label;
      button.textContent = label;
      host.setAttribute("aria-label", uiText("欢迎使用 Waft"));
    }
    const tagline = uiText("让邮件轻一点");
    if (reduced) {
      // No movement: show the settled scene, then let it fade.
      drawIntro(ctx, {
        width,
        height,
        dpr,
        time: SETTLED_AT,
        exitAt: Infinity,
        drift: 0,
        pointerX: 0,
        pointerY: 0,
        tagline,
        palette,
      });
      const fade = Math.min(1, Math.max(0, (at - leaveAt) / REDUCED_FADE));
      host.style.opacity = String(1 - fade);
    } else {
      drawIntro(ctx, {
        width,
        height,
        dpr,
        time: at,
        exitAt: leaveAt,
        drift,
        pointerX,
        pointerY,
        tagline,
        palette,
      });
    }
  };

  const showButton = () => {
    if (buttonShown) return;
    buttonShown = true;
    button.dataset.state = "shown";
    button.focus({ preventScroll: true });
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    window.cancelAnimationFrame(frame);
    window.removeEventListener("keydown", onKey, true);
    host.remove();
  };

  // Reaching the mailbox must never depend on the scene working.
  const giveWay = () => {
    finish();
    if (!entered) {
      entered = true;
      onEnter();
    }
  };

  const enter = () => {
    if (frozen || entered || !buttonShown) return;
    entered = true;
    exitAt = time;
    button.dataset.state = "gone";
    onEnter();
  };

  const hurry = () => {
    if (!buttonShown) rate = HURRY_RATE;
  };

  const onKey = (event: KeyboardEvent) => {
    // The mailbox behind the scene must not react to stray keys.
    event.stopImmediatePropagation();
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Tab") {
      event.preventDefault();
      if (buttonShown && !entered) button.focus({ preventScroll: true });
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (event.repeat) return;
      if (buttonShown) enter();
      else hurry();
      return;
    }
    if (!["Shift", "CapsLock"].includes(event.key)) hurry();
  };

  const step = (now: number) => {
    if (finished || frozen) return;
    // Advance by frames actually shown: a stall while the mailbox mounts pauses the
    // scene instead of cutting a piece out of it.
    const dt = Math.min(now - last, 50) / 1000;
    last = now;
    time += dt * (time < BUTTON_AT ? rate : 1);
    const follow = 1 - Math.exp(-dt * 4.5);
    pointerX += (targetX - pointerX) * follow;
    pointerY += (targetY - pointerY) * follow;
    quicken += ((hovering && !entered ? 1 : 0) - quicken) * (1 - Math.exp(-dt * 3.5));
    drift += dt * quicken * 1.5;
    if (reduced || time >= BUTTON_AT) showButton();
    try {
      paint(time, exitAt);
    } catch {
      giveWay();
      return;
    }
    if (time >= exitAt + (reduced ? REDUCED_FADE : EXIT_DURATION)) finish();
    else frame = window.requestAnimationFrame(step);
  };

  host.addEventListener("pointermove", (event) => {
    targetX = Math.max(-1, Math.min(1, (event.clientX / window.innerWidth) * 2 - 1));
    targetY = Math.max(-1, Math.min(1, (event.clientY / window.innerHeight) * 2 - 1));
  });
  host.addEventListener("pointerleave", () => {
    targetX = 0;
    targetY = 0;
  });
  host.addEventListener("pointerdown", (event) => {
    if (event.target !== dragStrip && event.target !== button) hurry();
  });
  button.addEventListener("pointerenter", () => {
    hovering = true;
  });
  button.addEventListener("pointerleave", () => {
    hovering = false;
  });
  button.addEventListener("click", enter);
  window.addEventListener("keydown", onKey, true);

  try {
    // Painted before the first frame is shown, so the window never opens empty.
    paint(0, Infinity);
  } catch {
    giveWay();
    return undefined;
  }
  frame = window.requestAnimationFrame(step);

  return {
    seek: (at, leaveAt = Infinity, x = 0, y = 0) => {
      if (finished) return;
      frozen = true;
      window.cancelAnimationFrame(frame);
      pointerX = x;
      pointerY = y;
      button.dataset.state =
        leaveAt !== Infinity ? "gone" : at >= BUTTON_AT ? "shown" : "";
      paint(at, leaveAt);
    },
    stop: finish,
  };
}

let controls: IntroControls | undefined;

/**
 * Shows the welcome scene over the window; call before the app renders. `onEnter` runs
 * once, when the newcomer chooses to enter (or at once if the scene cannot be shown).
 */
export function startLaunchIntro(onEnter: () => void) {
  controls = play(onEnter);
  if (!controls) onEnter();
}

/** Development aid for tuning the scene: replay it, or freeze it on a single frame. */
export function installIntroDevTools(reset: () => void) {
  const replay = () => {
    controls?.stop();
    controls = play(() => {});
  };
  Object.assign(window, {
    __waftIntro: {
      replay,
      seek: (at: number, leaveAt?: number, x?: number, y?: number) => {
        replay();
        controls?.seek(at, leaveAt, x, y);
      },
      /** Forget that this computer has seen the welcome, then start over. */
      reset: () => {
        reset();
        window.location.reload();
      },
    },
  });
}
