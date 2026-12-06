import * as THREE from "three";
import { createEnvelope, ENVELOPE_W, type LetterCopy } from "./envelope";
import { createLetters } from "./letters";
import { createRibbons, createTrail } from "./ribbons";
import { createSky } from "./sky";
import { hex, MAX_CALM, sampleSky, setSkyStops, shared, type SkyStop } from "./shared";

/** Where something sits on screen, in CSS pixels, with its lean in radians. */
export interface ScreenRect {
  cx: number;
  cy: number;
  width: number;
  height: number;
  angle: number;
}

export interface SceneHandle {
  setLetter(copy: LetterCopy): void;
  /** Start drawing the letter out of the envelope. onLetterOut fires when it is out. */
  openLetter(): void;
  /** Where the drawn-out sheet currently is on screen. */
  sheetRect(): ScreenRect;
  /** Hide the sheet while its stand-in on the page is showing, and bring it back after. */
  setSheetVisible(visible: boolean): void;
  /** Let the letter slide back into the envelope. */
  closeLetter(): void;
  /** Recompute where the sky's bands fall after the page's layout changes. */
  relayout(): void;
}

interface SceneOptions {
  letter: LetterCopy;
  reducedMotion: boolean;
  /** Called once the letter has been drawn out and is ready to be read. */
  onLetterOut(): void;
}

const CAMERA_Z = 12;
const FOV = 32;

export function createScene(canvas: HTMLCanvasElement, options: SceneOptions): SceneHandle | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }

  const still = options.reducedMotion;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 80);
  camera.position.set(0, 0, CAMERA_Z);
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

  const sky = createSky();
  scene.add(sky.mesh);
  const letters = createLetters(small ? 30 : 64);
  scene.add(letters.mesh);
  const ribbons = createRibbons(small ? 64 : 120);
  scene.add(ribbons.group);
  const envelope = createEnvelope(options.letter);
  scene.add(envelope.root);
  const trail = createTrail();
  if (!still) scene.add(trail.mesh);

  // ---- layout -------------------------------------------------------------
  let width = 1;
  let height = 1;
  let pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  let stops: SkyStop[] = [{ y: 0, color: hex("#0a2fd6"), cloud: 0 }];
  const anchors = Array.from(document.querySelectorAll<HTMLElement>("[data-env]"));
  const calmBlocks = Array.from(document.querySelectorAll<HTMLElement>("[data-calm]"));
  const heroStage = document.querySelector<HTMLElement>('[data-env="hero"]');

  const pageTop = (el: Element) => el.getBoundingClientRect().top + window.scrollY;

  function relayout() {
    const vh = window.innerHeight;
    const doc = Math.max(document.documentElement.scrollHeight, vh);
    const daily = document.getElementById("daily");
    const privacy = document.getElementById("privacy");
    const download = document.getElementById("download");
    if (!daily || !privacy || !download) return;
    const dailyTop = pageTop(daily);
    const privacyTop = pageTop(privacy);
    const downloadTop = pageTop(download);
    const downloadH = download.offsetHeight;

    // Clear air, down through the cloud layer, out beneath it at dusk, into night.
    stops = [
      { y: 0, color: hex("#0a2fd6"), cloud: 0 },
      { y: dailyTop * 0.5, color: hex("#0b52ec"), cloud: 0 },
      { y: dailyTop - vh * 0.2, color: hex("#1479f4"), cloud: 0 },
      { y: dailyTop + vh * 0.16, color: hex("#eaf2ff"), cloud: 1 },
      { y: privacyTop - vh * 0.26, color: hex("#eaf2ff"), cloud: 1 },
      { y: privacyTop + vh * 0.14, color: hex("#1c4fc6"), cloud: 0 },
      { y: downloadTop, color: hex("#123a94"), cloud: 0 },
      { y: downloadTop + downloadH * 0.55, color: hex("#0b1f63"), cloud: 0 },
      { y: doc, color: hex("#050a22"), cloud: 0 },
    ];
    setSkyStops(stops);
    sky.uniforms.uCloudEdge.value.set(dailyTop + vh * 0.16, privacyTop - vh * 0.26);

    if (heroStage) {
      const r = heroStage.getBoundingClientRect();
      sky.uniforms.uGlow.value.set(
        r.left + r.width / 2,
        r.top + window.scrollY + r.height / 2,
        Math.max(r.width, 260) * 0.95,
        1,
      );
    }
  }

  function resize() {
    width = canvas.clientWidth || window.innerWidth;
    height = canvas.clientHeight || window.innerHeight;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    shared.uViewport.value.set(width, height);
    shared.uDpr.value = pixelRatio;
    relayout();
  }

  const raycast = new THREE.Vector3();
  /** A point on screen (CSS px) to the z = 0 plane. */
  function toWorld(px: number, py: number, out: THREE.Vector2) {
    raycast.set((px / width) * 2 - 1, 1 - (py / height) * 2, 0.5).unproject(camera);
    raycast.sub(camera.position);
    const t = -camera.position.z / raycast.z;
    out.set(camera.position.x + raycast.x * t, camera.position.y + raycast.y * t);
    return out;
  }

  // ---- pointer ------------------------------------------------------------
  const pointer = {
    x: window.innerWidth * 0.66,
    y: window.innerHeight * 0.4,
    active: false,
    /** Smoothed, for the slow parallax. */
    sx: window.innerWidth * 0.5,
    sy: window.innerHeight * 0.5,
  };
  const pointerWorld = new THREE.Vector2();
  const pointerPrev = new THREE.Vector2();
  const pointerVel = new THREE.Vector2();
  let pointerSeen = false;
  let overEnvelope = false;
  /** The visitor asked to read the letter; it is on its way out or already out. */
  let reading = false;
  let handedOver = false;
  let rippleAge = 99;

  const isControl = (target: EventTarget | null) =>
    target instanceof Element && !!target.closest("a, button, input, textarea, select, label, [data-mock], [data-letter-layer]");

  function envelopeAt(px: number, py: number) {
    const b = envelope.bounds();
    const p = toWorld(px, py, new THREE.Vector2());
    return Math.abs(p.x - b.x) < b.hw && Math.abs(p.y - b.y) < b.hh;
  }

  window.addEventListener(
    "pointermove",
    (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      const over = !reading && !isControl(e.target) && envelopeAt(e.clientX, e.clientY);
      if (over !== overEnvelope) {
        overEnvelope = over;
        document.documentElement.classList.toggle("over-letter", over);
      }
      if (!pointerSeen) {
        pointerSeen = true;
        document.documentElement.classList.add("wind-found");
      }
    },
    { passive: true },
  );
  const release = () => {
    pointer.active = false;
    if (overEnvelope) {
      overEnvelope = false;
      document.documentElement.classList.remove("over-letter");
    }
  };
  document.addEventListener("pointerleave", release);
  window.addEventListener("blur", release);
  window.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "mouse") window.setTimeout(release, 260);
  });

  window.addEventListener("click", (e) => {
    if (isControl(e.target)) return;
    if (envelopeAt(e.clientX, e.clientY)) {
      openLetter();
      return;
    }
    if (still || reading) return;
    const p = toWorld(e.clientX, e.clientY, new THREE.Vector2());
    letters.gust((e.clientX / width) * 2 - 1, 1 - (e.clientY / height) * 2, width / height, 1);
    envelope.gust(p, 1);
    shared.uGust.value = 1;
    sky.uniforms.uRipple.value.set(e.clientX, e.clientY, 0);
    rippleAge = 0;
  });

  // ---- frame --------------------------------------------------------------
  const target = { x: 0, y: 0, scale: 1, open: 0, read: 0 };
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  function openLetter() {
    if (reading) return;
    reading = true;
    handedOver = false;
    document.documentElement.classList.add("letter-out");
    if (overEnvelope) {
      overEnvelope = false;
      document.documentElement.classList.remove("over-letter");
    }
  }

  function sheetRect(): ScreenRect {
    envelope.sheetCorners(corners);
    const pts = corners.map((v) => {
      v.project(camera);
      return { x: (v.x * 0.5 + 0.5) * width, y: (0.5 - v.y * 0.5) * height };
    });
    const [tl, tr, bl, br] = pts;
    return {
      cx: (tl.x + tr.x + bl.x + br.x) / 4,
      cy: (tl.y + tr.y + bl.y + br.y) / 4,
      width: (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2,
      height: (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2,
      angle: Math.atan2(tr.y - tl.y, tr.x - tl.x),
    };
  }
  const scratch = new THREE.Vector2();
  let lastScroll = window.scrollY;
  let last = performance.now();
  let clock = 0;
  let slowFrames = 0;
  let sampled = 0;
  let sampleTime = 0;
  let raf = 0;

  function pickAnchor() {
    let best: HTMLElement | null = null;
    let bestRect: DOMRect | null = null;
    let bestDist = Infinity;
    for (const el of anchors) {
      const r = el.getBoundingClientRect();
      if (r.width < 2) continue;
      const d = Math.abs(r.top + r.height / 2 - height * 0.5);
      if (d < bestDist) {
        bestDist = d;
        best = el;
        bestRect = r;
      }
    }
    if (!best || !bestRect) return;
    const centre = toWorld(bestRect.left + bestRect.width / 2, bestRect.top + bestRect.height / 2, scratch);
    const worldPerPx = (2 * tanHalfFov * CAMERA_Z) / height;
    target.x = centre.x;
    target.y = centre.y;
    target.scale = (bestRect.width * worldPerPx) / ENVELOPE_W;
    // An anchor that asks for an open letter gets one once it is properly in view.
    const inView = bestRect.top < height * 0.82 && bestRect.bottom > height * 0.1;
    const wantsOpen = best.dataset.envOpen === "1" && inView;
    target.open = wantsOpen || reading ? 1 : 0;
    target.read = reading ? 1 : 0;
  }

  function updateCalm() {
    let n = 0;
    for (const el of calmBlocks) {
      if (n >= MAX_CALM) break;
      const r = el.getBoundingClientRect();
      if (r.bottom < -40 || r.top > height + 40 || r.width < 2) continue;
      shared.uCalm.value[n].set(r.left, r.top, r.right, r.bottom);
      n++;
    }
    shared.uCalmCount.value = n;
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    const rawDt = (now - last) / 1000;
    last = now;
    const dt = Math.min(rawDt, 1 / 24);
    if (!still) clock += dt;
    shared.uTime.value = clock;

    const scrollY = window.scrollY;
    const scrollDelta = (scrollY - lastScroll) / height;
    lastScroll = scrollY;
    shared.uScroll.value = scrollY;

    // Slow parallax: the whole sky leans a little toward the pointer.
    const ease = 1 - Math.exp(-dt * 3);
    const px = pointer.active ? pointer.x : width * 0.5;
    const py = pointer.active ? pointer.y : height * 0.5;
    pointer.sx += (px - pointer.sx) * ease;
    pointer.sy += (py - pointer.sy) * ease;
    sky.uniforms.uPointer.value.set(pointer.sx, pointer.sy);
    if (!still) {
      camera.position.x = ((pointer.sx / width) * 2 - 1) * 0.24;
      camera.position.y = (1 - (pointer.sy / height) * 2) * 0.15;
      camera.lookAt(0, 0, 0);
    }

    toWorld(pointer.x, pointer.y, pointerWorld);
    if (pointer.active && dt > 0) {
      scratch.copy(pointerWorld).sub(pointerPrev).divideScalar(Math.max(dt, 1 / 240));
      if (scratch.length() > 16) scratch.setLength(16);
      pointerVel.lerp(scratch, 1 - Math.exp(-dt * 12));
    } else {
      pointerVel.multiplyScalar(Math.exp(-dt * 6));
    }
    pointerPrev.copy(pointerWorld);
    shared.uMouse.value.copy(pointerWorld);
    shared.uMouseVel.value.copy(still ? scratch.set(0, 0) : pointerVel);
    shared.uGust.value *= Math.exp(-dt * 2.2);
    rippleAge += dt;
    sky.uniforms.uRipple.value.z = rippleAge;

    pickAnchor();
    updateCalm();
    envelope.update(dt, clock, target, pointerWorld, pointerVel, pointer.active && !still, overEnvelope, still);
    if (reading && !handedOver && envelope.readProgress() >= 0.999) {
      handedOver = true;
      options.onLetterOut();
    }
    const cloudHere = sampleSky(stops, scrollY + (1 - (envelope.root.position.y / (tanHalfFov * CAMERA_Z)) * 0.5 - 0.5) * height).cloud;
    envelope.setGlow(1 - cloudHere);

    const worldPerPx = (2 * tanHalfFov * CAMERA_Z) / height;
    letters.update({
      dt: still ? 0 : dt,
      time: clock,
      cameraZ: CAMERA_Z,
      tanHalfFov,
      aspect: width / height,
      pointerX: (pointer.x / width) * 2 - 1,
      pointerY: 1 - (pointer.y / height) * 2,
      pointerVX: pointerVel.x / (worldPerPx * height),
      pointerVY: pointerVel.y / (worldPerPx * height),
      pointerActive: pointer.active && !still,
      scrollDelta,
    });
    ribbons.update((width * worldPerPx) / 2, envelope.root.position.x, envelope.root.position.y);
    if (!still) trail.update(dt, clock, pointerWorld.x, pointerWorld.y, pointer.active);

    renderer.render(scene, camera);

    // If the machine cannot keep up, trade sharpness for smoothness.
    if (rawDt < 0.2) {
      sampled++;
      sampleTime += rawDt;
      if (sampled >= 50) {
        const average = sampleTime / sampled;
        sampled = 0;
        sampleTime = 0;
        if (average > 0.024) slowFrames++;
        else slowFrames = 0;
        if (slowFrames >= 2 && pixelRatio > 0.75) {
          pixelRatio = Math.max(0.75, pixelRatio - 0.25);
          slowFrames = 0;
          resize();
        }
      }
    }
  }

  resize();
  window.addEventListener("resize", resize);
  new ResizeObserver(() => relayout()).observe(document.body);
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(raf);
    if (!document.hidden) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  });
  if (coarse) pointer.active = false;
  raf = requestAnimationFrame(frame);

  return {
    setLetter: (copy) => envelope.setLetter(copy),
    relayout,
    openLetter,
    sheetRect,
    setSheetVisible: (visible) => envelope.setSheetVisible(visible),
    closeLetter() {
      envelope.setSheetVisible(true);
      reading = false;
      handedOver = false;
      document.documentElement.classList.remove("letter-out");
    },
  };
}
