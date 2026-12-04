// The welcome scene shown the first time Waft is opened: a letter carried in on a breeze,
// held aloft until the newcomer chooses to enter, then the sky blown aside to uncover the
// mailbox. Every value is a pure function of the frame it is given, so a frame can be
// drawn at any window size or frozen for inspection.

export interface IntroPalette {
  skyTop: string;
  skyBottom: string;
  /** Soft light behind the letter, as "r, g, b". */
  glow: string;
  glowAlpha: number;
  paperTop: string;
  paperBottom: string;
  fold: string;
  /** The crease's shadow on the paper, as "r, g, b". */
  crease: string;
  shadow: string;
  /** Wind and wordmark ink, as "r, g, b". */
  ink: string;
  /** Label colour of the enter button, which sits on a paper-white pill. */
  buttonText: string;
}

// Daylight uses the app icon's own blues; the night sky keeps a dark window dark.
const DAY: IntroPalette = {
  skyTop: "#01aefb",
  skyBottom: "#0033e9",
  glow: "150, 222, 255",
  glowAlpha: 0.34,
  paperTop: "#ffffff",
  paperBottom: "#e8f1ff",
  fold: "#0a86fb",
  crease: "0, 60, 170",
  shadow: "rgba(0, 24, 130, 0.38)",
  ink: "255, 255, 255",
  buttonText: "#0a4fe6",
};

const NIGHT: IntroPalette = {
  skyTop: "#123a94",
  skyBottom: "#050a22",
  glow: "70, 132, 255",
  glowAlpha: 0.3,
  paperTop: "#f7f9ff",
  paperBottom: "#d3e0fb",
  fold: "#2057c4",
  crease: "10, 30, 100",
  shadow: "rgba(0, 3, 22, 0.6)",
  ink: "232, 240, 255",
  buttonText: "#143c9c",
};

export function paletteFor(mode: "light" | "dark"): IntroPalette {
  return mode === "dark" ? NIGHT : DAY;
}

/** Seconds. The enter button comes in at BUTTON_AT; nothing moves into place after SETTLED_AT. */
export const BUTTON_AT = 2.8;
export const SETTLED_AT = 3.4;
export const EXIT_DURATION = 0.85;

const ENTER_START = 0.5;
const ENTER_DURATION = 1.3;
const SWOOSH_START = 1.5;
const SWOOSH_DURATION = 0.55;
const WORD_START = 1.7;
const LETTER_STAGGER = 0.07;
const LETTER_DURATION = 0.55;
const TAGLINE_START = 2.3;
const TAGLINE_DURATION = 0.6;
const WORDMARK = "Waft";
// The letter leans into the wind, as it does in the icon; the wordmark leans with it.
const LEAN = -0.14;
const REST_ANGLE = -0.113;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const easeOutCubic = (p: number) => 1 - (1 - p) ** 3;
const easeInCubic = (p: number) => p * p * p;
const easeInOutQuad = (p: number) =>
  p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
const smoothstep = (from: number, to: number, v: number) => {
  const p = clamp01((v - from) / (to - from));
  return p * p * (3 - 2 * p);
};
const wrap = (v: number) => v - Math.floor(v);

export interface IntroLayout {
  /** One unit is a CSS pixel at the default window size; small windows scale the scene down. */
  unit: number;
  centerX: number;
  /** Centre of the letter. */
  centerY: number;
  wordBaseline: number;
  taglineBaseline: number;
  /** Centre of the enter button. */
  buttonY: number;
}

export function introLayout(width: number, height: number): IntroLayout {
  const unit = Math.min(1.2, Math.max(0.7, Math.min(width / 1180, height / 760)));
  const centerY = height / 2 - 110 * unit;
  return {
    unit,
    centerX: width / 2,
    centerY,
    wordBaseline: centerY + 178 * unit,
    taglineBaseline: centerY + 216 * unit,
    buttonY: centerY + 290 * unit,
  };
}

interface Streak {
  y: number;
  speed: number;
  length: number;
  width: number;
  alpha: number;
  offset: number;
  phase: number;
  wave: number;
}

interface Mote {
  y: number;
  speed: number;
  offset: number;
  radius: number;
  alpha: number;
  phase: number;
}

// A fixed seed keeps the sky identical every time.
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let v = Math.imul(s ^ (s >>> 15), 1 | s);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSky() {
  const rand = seeded(20261130);
  const streaks: Streak[] = [];
  const add = (count: number, near: boolean) => {
    for (let i = 0; i < count; i++) {
      // Spread evenly down the window, then jitter, so no band is left empty.
      const lane = (i + 0.15 + rand() * 0.7) / count;
      streaks.push({
        y: lane,
        speed: near ? lerp(0.4, 0.6, rand()) : lerp(0.2, 0.32, rand()),
        length: near ? lerp(0.2, 0.36, rand()) : lerp(0.09, 0.2, rand()),
        width: near ? lerp(1.5, 2.3, rand()) : lerp(0.8, 1.2, rand()),
        alpha: near ? lerp(0.3, 0.52, rand()) : lerp(0.12, 0.26, rand()),
        offset: rand(),
        phase: rand() * Math.PI * 2,
        wave: near ? lerp(7, 16, rand()) : lerp(4, 10, rand()),
      });
    }
  };
  add(26, false);
  add(11, true);

  // Specks of light adrift in the air.
  const motes: Mote[] = [];
  for (let i = 0; i < 18; i++) {
    motes.push({
      y: rand(),
      speed: lerp(0.05, 0.13, rand()),
      offset: rand(),
      radius: lerp(0.8, 2.1, rand()),
      alpha: lerp(0.18, 0.5, rand()),
      phase: rand() * Math.PI * 2,
    });
  }
  return { streaks, motes };
}

const { streaks: STREAKS, motes: MOTES } = makeSky();

// Broad, faint currents behind everything, in window fractions. Each crosses the sky,
// leaves, and comes round again.
const CURRENTS = [
  { path: [-0.25, 0.25, 0.22, 0.08, 0.62, 0.36, 1.25, 0.13], width: 54, alpha: 0.085, speed: 0.5, delay: -0.75 },
  { path: [-0.25, 0.76, 0.3, 0.95, 0.6, 0.6, 1.25, 0.82], width: 72, alpha: 0.07, speed: 0.46, delay: -0.2 },
  { path: [-0.25, 0.47, 0.24, 0.6, 0.7, 0.38, 1.25, 0.55], width: 38, alpha: 0.075, speed: 0.56, delay: 0.5 },
];
const CURRENT_CYCLE = 2.7;

// Other letters, far off, riding the same wind. Kept clear of the words in the middle.
const FAR_LETTERS = [
  { y: 0.135, size: 0.15, speed: 0.05, offset: 0.16, alpha: 0.3, tilt: -0.3, sway: 1.1, depth: 0.5 },
  { y: 0.35, size: 0.1, speed: 0.034, offset: 0.77, alpha: 0.2, tilt: -0.16, sway: 0.8, depth: 0.25 },
  { y: 0.87, size: 0.19, speed: 0.062, offset: 0.4, alpha: 0.27, tilt: -0.22, sway: 1.3, depth: 0.7 },
  { y: 0.93, size: 0.11, speed: 0.04, offset: 0.93, alpha: 0.18, tilt: -0.1, sway: 0.9, depth: 0.3 },
];

interface Point {
  x: number;
  y: number;
}

function cubic(a: Point, b: Point, c: Point, d: Point, s: number): Point {
  const m = 1 - s;
  const k0 = m * m * m;
  const k1 = 3 * m * m * s;
  const k2 = 3 * m * s * s;
  const k3 = s * s * s;
  return {
    x: a.x * k0 + b.x * k1 + c.x * k2 + d.x * k3,
    y: a.y * k0 + b.y * k1 + c.y * k2 + d.y * k3,
  };
}

/**
 * Fills a brush stroke along `at` between s0 and s1 whose thickness follows `widthAt`
 * (0..1 over the drawn part), so it tapers to a point at both ends.
 */
function ribbon(
  ctx: CanvasRenderingContext2D,
  at: (s: number) => Point,
  widthAt: (v: number) => number,
  s0: number,
  s1: number,
  steps = 22
) {
  if (s1 - s0 < 0.002) return;
  const left: Point[] = [];
  const right: Point[] = [];
  const eps = 0.004;
  for (let i = 0; i <= steps; i++) {
    const v = i / steps;
    const s = lerp(s0, s1, v);
    const p = at(s);
    const a = at(s - eps);
    const b = at(s + eps);
    const tx = b.x - a.x;
    const ty = b.y - a.y;
    const len = Math.hypot(tx, ty) || 1;
    const half = widthAt(v) / 2;
    const nx = (-ty / len) * half;
    const ny = (tx / len) * half;
    left.push({ x: p.x + nx, y: p.y + ny });
    right.push({ x: p.x - nx, y: p.y - ny });
  }
  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < left.length; i++) ctx.lineTo(left[i].x, left[i].y);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
  ctx.fill();
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function foldPath(ctx: CanvasRenderingContext2D, drop: number) {
  ctx.beginPath();
  ctx.moveTo(-168, -92 + drop);
  ctx.arcTo(0, 30 + drop, 168, -92 + drop, 24);
  ctx.lineTo(168, -92 + drop);
}

/**
 * The letter, 300 by 200 around the origin. `shadowScale` is device pixels per unit of
 * shadow; pass 0 for the distant letters, which cast none and carry no fine detail.
 */
function drawLetter(
  ctx: CanvasRenderingContext2D,
  palette: IntroPalette,
  shadowScale: number
) {
  ctx.save();
  ctx.transform(1, 0, LEAN, 1, 0, 0);
  const paper = ctx.createLinearGradient(0, -100, 0, 100);
  paper.addColorStop(0, palette.paperTop);
  paper.addColorStop(1, palette.paperBottom);
  ctx.fillStyle = paper;
  if (shadowScale > 0) {
    ctx.save();
    ctx.shadowColor = palette.shadow;
    ctx.shadowBlur = 34 * shadowScale;
    ctx.shadowOffsetY = 16 * shadowScale;
    roundedRect(ctx, -150, -100, 300, 200, 31);
    ctx.fill();
    ctx.restore();
  } else {
    roundedRect(ctx, -150, -100, 300, 200, 31);
    ctx.fill();
  }

  roundedRect(ctx, -150, -100, 300, 200, 31);
  ctx.clip();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (shadowScale > 0) {
    // The flap sits on top of the body: it catches the light and shades what is under it.
    ctx.fillStyle = palette.paperTop;
    foldPath(ctx, 0);
    ctx.lineTo(168, -120);
    ctx.lineTo(-168, -120);
    ctx.closePath();
    ctx.fill();
    for (const [drop, width, alpha] of [
      [13, 16, 0.045],
      [8, 12, 0.07],
    ]) {
      ctx.strokeStyle = `rgba(${palette.crease}, ${alpha})`;
      ctx.lineWidth = width;
      foldPath(ctx, drop);
      ctx.stroke();
    }
  }
  ctx.strokeStyle = palette.fold;
  ctx.lineWidth = 13;
  foldPath(ctx, 0);
  ctx.stroke();
  ctx.restore();
}

// The mark under the letter in the icon: a short brush stroke, fullest a third of the way in.
const SWOOSH_A: Point = { x: -176, y: 124 };
const SWOOSH_B: Point = { x: -142, y: 152 };
const SWOOSH_C: Point = { x: -96, y: 150 };
const SWOOSH_D: Point = { x: -50, y: 133 };
const swooshAt = (s: number) => cubic(SWOOSH_A, SWOOSH_B, SWOOSH_C, SWOOSH_D, s);

export interface IntroFrame {
  /** CSS pixel size of the window. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel; shadows are specified in device pixels. */
  dpr: number;
  /** Scene time in seconds. */
  time: number;
  /** Scene time at which the sky starts to clear; Infinity while it holds. */
  exitAt: number;
  /** Extra distance the wind has travelled, e.g. while the enter button is hovered. */
  drift: number;
  /** Where the pointer is, -1..1 from the window centre; the scene leans toward it. */
  pointerX: number;
  pointerY: number;
  /** The line under the wordmark, in the interface language. */
  tagline: string;
  palette: IntroPalette;
}

export function drawIntro(ctx: CanvasRenderingContext2D, frame: IntroFrame) {
  const { width: W, height: H, dpr, time: t, exitAt, palette } = frame;
  const out = Math.max(0, t - exitAt);
  const leaving = clamp01(out / EXIT_DURATION);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, W, H);
  if (leaving >= 1) return;

  const { unit: u, centerX: cx, centerY: cy, wordBaseline, taglineBaseline } =
    introLayout(W, H);
  const envWidth = 216 * u;
  const k = envWidth / 300;
  // The scene only answers the pointer once everything has landed.
  const lean = smoothstep(2.2, 3.2, t) * (1 - smoothstep(0, 0.3, out));
  const px = frame.pointerX * lean;
  const py = frame.pointerY * lean;

  // --- Sky -----------------------------------------------------------------------
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, palette.skyTop);
  sky.addColorStop(1, palette.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // It opens a shade darker and brightens, like a morning.
  const dusk = 0.3 * (1 - smoothstep(0, 1.1, t));
  if (dusk > 0.004) {
    ctx.fillStyle = `rgba(0, 6, 40, ${dusk})`;
    ctx.fillRect(0, 0, W, H);
  }

  // --- Where the letter is ---------------------------------------------------------
  const enter = clamp01((t - ENTER_START) / ENTER_DURATION);
  const glide = 1 - (1 - enter) ** 3.6;
  const flight = (s: number) =>
    cubic(
      { x: -0.75 * envWidth, y: cy + 0.34 * H },
      { x: 0.16 * W, y: cy + 0.44 * H },
      { x: cx - 0.2 * W, y: cy - 0.09 * H },
      { x: cx, y: cy },
      s
    );
  const landed = Math.max(0, t - (ENTER_START + 0.62));
  // A sheet of paper settling: it overshoots its tilt, then rocks to rest.
  const rock = Math.exp(-3.2 * landed) * Math.sin(6.8 * landed);
  const hover = smoothstep(1.3, 2.2, t);
  const blown = easeInCubic(clamp01(out / 0.72));

  const pos = flight(glide);
  const envX = pos.x + rock * 9 * u + px * 10 * u + blown * (0.62 * W + envWidth);
  const envY =
    pos.y +
    hover * Math.sin(t * 2.1) * 3.4 * u -
    rock * 8 * u +
    py * 7 * u -
    blown * 0.13 * H;
  const envAngle =
    lerp(-0.5, REST_ANGLE, easeOutCubic(enter)) +
    rock * 0.09 +
    hover * Math.sin(t * 1.55 + 0.8) * 0.013 +
    px * 0.024 -
    blown * 0.3;
  const envScale = lerp(0.7, 1, easeOutCubic(enter)) * k;
  const envAlpha = smoothstep(0, 0.07, enter) * (1 - smoothstep(0.44, 0.72, out));

  // Light gathers behind the letter once it arrives.
  const glowAlpha = palette.glowAlpha * smoothstep(0.7, 1.9, t) * (1 - leaving);
  if (glowAlpha > 0.004) {
    const radius = 360 * u;
    const gx = cx + px * 18 * u;
    const gy = cy + 30 * u + py * 12 * u;
    const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, radius);
    glow.addColorStop(0, `rgba(${palette.glow}, ${glowAlpha})`);
    glow.addColorStop(0.55, `rgba(${palette.glow}, ${glowAlpha * 0.32})`);
    glow.addColorStop(1, `rgba(${palette.glow}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(gx - radius, gy - radius, radius * 2, radius * 2);
  }

  // --- Wind ------------------------------------------------------------------------
  // The breeze picks up into a gust as the sky clears.
  const wind = t + frame.drift + 1.9 * out * out + 0.5 * out;
  const breeze = smoothstep(0, 0.7, t);
  for (const current of CURRENTS) {
    const turn = (wind - current.delay) * current.speed;
    if (turn < 0) continue;
    const head = (turn % CURRENT_CYCLE) - 0.1;
    const from = Math.max(0, head - 0.62);
    const to = Math.min(1, head);
    if (to - from < 0.02) continue;
    const [ax, ay, bx, by, c1x, c1y, dx, dy] = current.path;
    const along = (s: number) =>
      cubic(
        { x: ax * W, y: ay * H },
        { x: bx * W, y: by * H },
        { x: c1x * W, y: c1y * H },
        { x: dx * W, y: dy * H },
        s
      );
    // Nested strokes stand in for a soft edge.
    for (const core of [1, 0.82, 0.64, 0.46, 0.28]) {
      ctx.fillStyle = `rgba(${palette.ink}, ${(current.alpha / 3.4) * breeze})`;
      ribbon(
        ctx,
        along,
        (v) => current.width * core * u * Math.sin(Math.PI * v ** 0.75) ** 1.4,
        from,
        to,
        36
      );
    }
  }

  for (const mote of MOTES) {
    const x = -0.05 * W + wrap(wind * mote.speed + mote.offset) * 1.1 * W;
    const y = mote.y * H + Math.sin(wind * 0.9 + mote.phase) * 16 * u;
    const twinkle = 0.62 + 0.38 * Math.sin(wind * 2.2 + mote.phase * 3);
    const alpha = mote.alpha * twinkle * smoothstep(0, 0.5, t - 0.4 * (x / W));
    if (alpha < 0.01) continue;
    ctx.fillStyle = `rgba(${palette.ink}, ${alpha})`;
    ctx.beginPath();
    ctx.arc(x - px * 4 * u, y - py * 3 * u, mote.radius * u, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < FAR_LETTERS.length; i++) {
    const far = FAR_LETTERS[i];
    const size = far.size * envWidth;
    const x = -0.12 * W + wrap(wind * far.speed + far.offset) * 1.24 * W;
    const y = far.y * H + Math.sin(wind * far.sway + i * 1.7) * 9 * u;
    const alpha = far.alpha * smoothstep(0.1, 1.0, t);
    if (alpha < 0.01) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    // Farther letters shift less against the pointer than the one in front.
    ctx.translate(x - px * 14 * u * far.depth, y - py * 9 * u * far.depth);
    ctx.rotate(far.tilt + Math.sin(wind * far.sway * 0.7 + i) * 0.14);
    ctx.scale(size / 300, size / 300);
    drawLetter(ctx, palette, 0);
    ctx.restore();
  }

  const part = 58 * u * smoothstep(0.8, 1.7, t) * (1 - smoothstep(0, 0.4, out));
  const partRadius = envWidth * 0.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const streak of STREAKS) {
    const length = streak.length * W;
    const travel = W * 1.2 + length;
    const head = -0.1 * W + wrap(wind * streak.speed + streak.offset) * travel;
    const tail = head - length;
    if (tail > W || head < 0) continue;
    // The wind arrives from the left edge rather than appearing everywhere at once.
    const arrive = smoothstep(0, 0.42, t - 0.34 * Math.max(0, head / W));
    const alpha = streak.alpha * arrive;
    if (alpha < 0.01) continue;

    const baseY = streak.y * H;
    const lineAt = (x: number) => {
      let y =
        baseY + streak.wave * u * Math.sin(x * 0.0052 + streak.phase + wind * 0.9);
      if (part > 0.5) {
        // Air parts around the letter and closes behind it.
        const dx = x - envX;
        const dy = y - envY;
        const side = dy / Math.sqrt(dy * dy + (partRadius * 0.3) ** 2);
        y +=
          (part * side * partRadius * partRadius) /
          (dx * dx * 0.55 + dy * dy + partRadius * partRadius * 0.6);
      }
      return y;
    };
    const tailY = lineAt(tail);
    const headY = lineAt(head);
    const ink = ctx.createLinearGradient(tail, tailY, head, headY);
    ink.addColorStop(0, `rgba(${palette.ink}, 0)`);
    ink.addColorStop(0.7, `rgba(${palette.ink}, ${alpha * 0.75})`);
    ink.addColorStop(1, `rgba(${palette.ink}, ${alpha})`);
    ctx.strokeStyle = ink;
    ctx.lineWidth = streak.width * u;
    ctx.beginPath();
    ctx.moveTo(tail, tailY);
    const segments = 12;
    for (let i = 1; i <= segments; i++) {
      const x = lerp(tail, head, i / segments);
      ctx.lineTo(x, lineAt(x));
    }
    ctx.stroke();
  }

  // --- The draught that carries the letter in ----------------------------------------
  const wake = 1 - smoothstep(1.3, 1.85, t);
  if (wake > 0.01 && enter > 0) {
    const trails = [
      { shift: -42, lag: 0.06, reach: 0.36, width: 5.5, alpha: 0.5 },
      { shift: 4, lag: 0.02, reach: 0.46, width: 8.5, alpha: 0.62 },
      { shift: 46, lag: 0.1, reach: 0.32, width: 4.5, alpha: 0.42 },
    ];
    for (const trail of trails) {
      const progress = (lag: number) =>
        1 - (1 - clamp01((t - ENTER_START - lag) / ENTER_DURATION)) ** 3.6;
      const head = progress(trail.lag);
      const tail = progress(trail.lag + trail.reach);
      const along = (s: number) => {
        const p = flight(s);
        const q = flight(Math.min(1, s + 0.01));
        const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        // Offset sideways from the flight path, converging on the letter.
        const spread = trail.shift * u * (1 - s * 0.55);
        return {
          x: p.x - ((q.y - p.y) / len) * spread,
          y: p.y + ((q.x - p.x) / len) * spread,
        };
      };
      ctx.fillStyle = `rgba(${palette.ink}, ${trail.alpha * wake})`;
      ribbon(
        ctx,
        along,
        (v) => trail.width * u * Math.sin(Math.PI * v ** 0.8) ** 1.25,
        tail,
        head,
        30
      );
    }
  }

  // --- Letter and the mark beneath it -------------------------------------------------
  if (envAlpha > 0.004) {
    ctx.save();
    ctx.globalAlpha = envAlpha;
    ctx.translate(envX, envY);
    ctx.rotate(envAngle);
    ctx.scale(envScale, envScale);

    const stroke = easeOutCubic(clamp01((t - SWOOSH_START) / SWOOSH_DURATION));
    if (stroke > 0) {
      ctx.fillStyle = `rgb(${palette.ink})`;
      ribbon(
        ctx,
        swooshAt,
        (v) => {
          const s = v * stroke;
          const body = 10.5 * Math.sin(Math.PI * s ** 0.62) ** 1.15;
          // Keep the moving tip pointed while the stroke is still being drawn.
          return body * Math.min(1, (1 - v) / 0.16 + (stroke > 0.995 ? 1 : 0));
        },
        0,
        stroke,
        26
      );
    }
    drawLetter(ctx, palette, u * dpr);
    ctx.restore();
  }

  // --- Wordmark ----------------------------------------------------------------------
  const size = 46 * u;
  ctx.font = `600 ${size}px ui-rounded, "SF Pro Rounded", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const tracking = size * 0.035;
  const total =
    ctx.measureText(WORDMARK).width + tracking * (WORDMARK.length - 1);
  ctx.save();
  ctx.translate(cx - total / 2 + px * 4 * u, wordBaseline + py * 3 * u);
  ctx.transform(1, 0, LEAN, 1, 0, 0);
  for (let i = 0; i < WORDMARK.length; i++) {
    const rise = easeOutCubic(
      clamp01((t - WORD_START - i * LETTER_STAGGER) / LETTER_DURATION)
    );
    if (rise <= 0) continue;
    // The gust takes the last letter first, so the word peels away downwind.
    const gone = easeInCubic(
      clamp01((out - (WORDMARK.length - 1 - i) * 0.035) / 0.42)
    );
    const alpha = rise * (1 - gone);
    if (alpha < 0.01) continue;
    const x =
      ctx.measureText(WORDMARK.slice(0, i)).width +
      tracking * i -
      (1 - rise) * 22 * u +
      gone * 130 * u;
    ctx.fillStyle = `rgba(${palette.ink}, ${alpha})`;
    ctx.fillText(WORDMARK[i], x, -gone * 10 * u);
  }
  ctx.restore();

  // --- Tagline -----------------------------------------------------------------------
  const said = easeOutCubic(clamp01((t - TAGLINE_START) / TAGLINE_DURATION));
  const unsaid = easeInCubic(clamp01(out / 0.36));
  const taglineAlpha = 0.86 * said * (1 - unsaid);
  if (taglineAlpha > 0.01) {
    const small = 15.5 * u;
    ctx.font = `500 ${small}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif`;
    const y = taglineBaseline + (1 - said) * 8 * u + py * 2 * u;
    const shift = px * 3 * u + unsaid * 70 * u;
    ctx.fillStyle = `rgba(${palette.ink}, ${taglineAlpha})`;
    if (/[\u3040-\u30ff\u3400-\u9fff]/.test(frame.tagline)) {
      // Chinese and Japanese are set with air between the characters.
      const chars = Array.from(frame.tagline);
      const gap = small * 0.34;
      const widths = chars.map((char) => ctx.measureText(char).width);
      const span = widths.reduce((sum, w) => sum + w, 0) + gap * (chars.length - 1);
      let x = cx - span / 2 + shift;
      for (let i = 0; i < chars.length; i++) {
        ctx.fillText(chars[i], x, y);
        x += widths[i] + gap;
      }
    } else {
      // Latin text keeps its own letter fit.
      ctx.textAlign = "center";
      ctx.fillText(frame.tagline, cx + shift, y);
      ctx.textAlign = "left";
    }
  }

  // --- The sky is blown aside ---------------------------------------------------------
  if (leaving > 0) {
    // Mostly even, so the click is answered on the very next frame.
    const sweep = lerp(leaving, easeInOutQuad(leaving), 0.4);
    const angle = -0.2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    // Extent of the window along the wind direction.
    const corners = [0, W * dx, H * dy, W * dx + H * dy];
    const near = Math.min(...corners);
    const far = Math.max(...corners);
    const feather = (far - near) * 0.46;
    const edge = near + sweep * (far - near + feather);
    const veil = ctx.createLinearGradient(
      dx * (edge - feather),
      dy * (edge - feather),
      dx * edge,
      dy * edge
    );
    veil.addColorStop(0, "rgba(0, 0, 0, 1)");
    veil.addColorStop(0.3, "rgba(0, 0, 0, 0.8)");
    veil.addColorStop(0.62, "rgba(0, 0, 0, 0.32)");
    veil.addColorStop(0.86, "rgba(0, 0, 0, 0.07)");
    veil.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "source-over";
  }
}
