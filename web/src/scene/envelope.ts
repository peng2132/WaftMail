import * as THREE from "three";

// The letter itself: the envelope from the app icon, built from flat paper panels so
// the flap can lift and a sheet can slide out. It leans into the wind the way the
// icon does, turns toward the pointer, and gets knocked about by a passing gust.

export const ENVELOPE_W = 3.2;
export const ENVELOPE_H = 2.1;
const R = 0.17;
const HW = ENVELOPE_W / 2;
const HH = ENVELOPE_H / 2;
const FLAP_L = 1.16;
const FLAP_OPEN = -Math.PI * 1.045;
const LETTER_RISE = 0.82;
/** How much further the letter travels when it is drawn out to be read. */
const READ_RISE = 1.05;
/** The icon's lean. */
const LEAN = 0.113;

function roundedRect() {
  const s = new THREE.Shape();
  s.moveTo(-HW + R, -HH);
  s.lineTo(HW - R, -HH);
  s.quadraticCurveTo(HW, -HH, HW, -HH + R);
  s.lineTo(HW, HH - R);
  s.quadraticCurveTo(HW, HH, HW - R, HH);
  s.lineTo(-HW + R, HH);
  s.quadraticCurveTo(-HW, HH, -HW, HH - R);
  s.lineTo(-HW, -HH + R);
  s.quadraticCurveTo(-HW, -HH, -HW + R, -HH);
  return s;
}

/** Front panel: full width, with a shallow notch along the top the letter rises behind. */
function pocketShape(dip: number) {
  const s = new THREE.Shape();
  s.moveTo(-HW + R, -HH);
  s.lineTo(HW - R, -HH);
  s.quadraticCurveTo(HW, -HH, HW, -HH + R);
  s.lineTo(HW, HH - R);
  s.quadraticCurveTo(HW, HH, HW - R, HH);
  const k = 0.1;
  const ax = (HW - R) * k;
  const ay = HH - dip + dip * k;
  s.lineTo(ax, ay);
  s.quadraticCurveTo(0, HH - dip, -ax, ay);
  s.lineTo(-HW + R, HH);
  s.quadraticCurveTo(-HW, HH, -HW, HH - R);
  s.lineTo(-HW, -HH + R);
  s.quadraticCurveTo(-HW, -HH, -HW + R, -HH);
  return s;
}

/** The flap, in coordinates hanging from its hinge at y = 0. */
function flapShape(length: number, inset: number) {
  const s = new THREE.Shape();
  const cx = HW - inset;
  const cy = -R * 0.8 - inset * 0.25;
  const k = 0.1;
  s.moveTo(-HW + R, 0);
  s.lineTo(HW - R, 0);
  s.quadraticCurveTo(HW - inset * 0.4, 0, cx, cy);
  s.lineTo(cx * k, -length + (cy + length) * k);
  s.quadraticCurveTo(0, -length, -cx * k, -length + (cy + length) * k);
  s.lineTo(-cx, cy);
  s.quadraticCurveTo(-HW + inset * 0.4, 0, -HW + R, 0);
  return s;
}

interface PaperOptions {
  top: string;
  bottom: string;
  shade?: string;
  y0: number;
  y1: number;
  side?: THREE.Side;
}

/** Matte paper: a soft top-to-bottom wash that cools toward blue as it turns from the light. */
function paper({ top, bottom, shade = "#b4cbf7", y0, y1, side = THREE.FrontSide }: PaperOptions) {
  const rgb = (h: string) => {
    const n = parseInt(h.slice(1), 16);
    return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  };
  return new THREE.ShaderMaterial({
    side,
    uniforms: {
      uTop: { value: rgb(top) },
      uBottom: { value: rgb(bottom) },
      uShade: { value: rgb(shade) },
      uY0: { value: y0 },
      uY1: { value: y1 },
      // three.js draws a BackSide material with the winding flipped, so the face
      // test below cannot tell: the normal has to be turned by hand.
      uFlip: { value: side === THREE.BackSide ? -1 : 1 },
    },
    vertexShader: /* glsl */ `
      uniform float uY0;
      uniform float uY1;
      varying float vY;
      varying vec3 vN;
      void main() {
        vY = clamp((position.y - uY0) / (uY1 - uY0), 0.0, 1.0);
        vN = normalMatrix * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uTop;
      uniform vec3 uBottom;
      uniform vec3 uShade;
      uniform float uFlip;
      varying float vY;
      varying vec3 vN;
      void main() {
        vec3 n = normalize(vN) * uFlip;
        if (uFlip > 0.0 && !gl_FrontFacing) n = -n;
        float l = clamp(dot(n, normalize(vec3(0.34, 0.5, 0.8))), 0.0, 1.0);
        vec3 base = mix(uBottom, uTop, vY);
        vec3 col = mix(uShade, base, smoothstep(-0.05, 0.76, l));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

export interface LetterCopy {
  greeting: string;
  /** The letter's paragraphs. The sheet shows as many as fit. */
  body: string[];
  /** Typeface stack for the sheet, so it matches the letter once it is unfolded. */
  font: string;
}

/** Break a paragraph into lines: Latin by word, Chinese by character. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number) {
  const tokens = text.match(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]|[^\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+\s*|\s+/g) ?? [];
  const lines: string[] = [];
  let line = "";
  for (const token of tokens) {
    // Closing punctuation never starts a line: it hangs on the end of the one before.
    const hangs = /^[，。、：；！？」』）]/.test(token);
    if (line && !hangs && ctx.measureText((line + token).trimEnd()).width > width) {
      lines.push(line.trimEnd());
      line = token.trimStart();
    } else {
      line += token;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function drawLetter(canvas: HTMLCanvasElement, copy: LetterCopy) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const wash = ctx.createLinearGradient(0, 0, 0, h);
  wash.addColorStop(0, "#ffffff");
  wash.addColorStop(1, "#f1f6ff");
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);

  const margin = 88;
  ctx.textBaseline = "top";
  ctx.fillStyle = "#0d2c84";
  ctx.font = `600 64px ${copy.font}`;
  ctx.fillText(copy.greeting, margin, 66);

  ctx.fillStyle = "#24408f";
  ctx.font = `400 33px ${copy.font}`;
  let y = 186;
  for (const paragraph of copy.body) {
    for (const line of wrap(ctx, paragraph, w - margin * 2)) {
      if (y > h - 40) return;
      ctx.fillText(line, margin, y);
      y += 58;
    }
    y += 20;
  }
}

export interface EnvelopeTarget {
  x: number;
  y: number;
  scale: number;
  open: number;
  /** 1 while the letter is being drawn out to be read. */
  read: number;
}

export function createEnvelope(copy: LetterCopy) {
  const root = new THREE.Group();
  const tilt = new THREE.Group();
  root.add(tilt);

  // Light the letter carries with it.
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(9.5, 9.5),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uStrength: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uStrength;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float d = dot(p, p);
          float a = exp(-d * 3.4) * 0.3 + exp(-d * 12.0) * 0.16;
          gl_FragColor = vec4(vec3(0.5, 0.8, 1.0) * a * uStrength, 1.0);
        }
      `,
    }),
  );
  glow.position.z = -0.9;
  glow.renderOrder = -10;
  root.add(glow);

  const back = new THREE.Mesh(
    new THREE.ShapeGeometry(roundedRect(), 10),
    paper({ top: "#cfdcf8", bottom: "#dbe6fb", y0: -HH, y1: HH, side: THREE.DoubleSide }),
  );
  back.position.z = -0.03;
  back.scale.set(0.988, 0.985, 1);
  tilt.add(back);

  const letterCanvas = document.createElement("canvas");
  letterCanvas.width = 1136;
  letterCanvas.height = 736;
  drawLetter(letterCanvas, copy);
  const letterTexture = new THREE.CanvasTexture(letterCanvas);
  letterTexture.colorSpace = THREE.SRGBColorSpace;
  letterTexture.anisotropy = 8;
  const letter = new THREE.Mesh(
    new THREE.PlaneGeometry(2.84, 1.84),
    new THREE.MeshBasicMaterial({ map: letterTexture }),
  );
  const letterRest = -0.07;
  letter.position.set(0, letterRest, 0);
  tilt.add(letter);

  const pocket = new THREE.Mesh(
    new THREE.ShapeGeometry(pocketShape(0.46), 10),
    paper({ top: "#ffffff", bottom: "#e6efff", y0: -HH, y1: HH }),
  );
  pocket.position.z = 0.03;
  tilt.add(pocket);

  // The two glued seams of the lower flap, barely there.
  for (const side of [-1, 1]) {
    const seam = new THREE.Mesh(
      new THREE.PlaneGeometry(1.67, 0.014),
      new THREE.MeshBasicMaterial({ color: 0x0b3aa8, transparent: true, opacity: 0.085, depthWrite: false }),
    );
    seam.position.set(side * 0.8, -0.525, 0.032);
    seam.rotation.z = side * -0.576;
    tilt.add(seam);
  }

  // What the closed flap casts on the panel beneath it.
  const shadowGeometry = new THREE.ShapeGeometry(flapShape(FLAP_L, 0), 10);
  const shadows = [0.035, 0.075, 0.125].map((drop, i) => {
    const mesh = new THREE.Mesh(
      shadowGeometry,
      new THREE.MeshBasicMaterial({
        color: 0x0b3aa8,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
    mesh.position.set(0, HH - drop, 0.034 + i * 0.002);
    mesh.scale.set(1 + i * 0.004, 1 + i * 0.012, 1);
    tilt.add(mesh);
    return mesh;
  });
  const shadowOpacity = [0.075, 0.05, 0.032];

  // The flap hinges on the far panel, so once lifted it stands behind the letter.
  const hinge = new THREE.Group();
  hinge.position.set(0, HH, -0.02);
  tilt.add(hinge);
  const flap = new THREE.Group();
  flap.position.z = 0.07;
  hinge.add(flap);

  const rim = new THREE.Mesh(
    new THREE.ShapeGeometry(flapShape(FLAP_L, 0), 10),
    new THREE.MeshBasicMaterial({ color: 0x0a86fb }),
  );
  flap.add(rim);
  const outer = new THREE.Mesh(
    new THREE.ShapeGeometry(flapShape(FLAP_L - 0.088, 0.078), 10),
    paper({ top: "#ffffff", bottom: "#f2f7ff", y0: -FLAP_L, y1: 0 }),
  );
  outer.position.z = 0.004;
  flap.add(outer);
  const inner = new THREE.Mesh(
    new THREE.ShapeGeometry(flapShape(FLAP_L, 0), 10),
    paper({ top: "#dfe9fc", bottom: "#edf3ff", y0: -FLAP_L, y1: 0, side: THREE.BackSide }),
  );
  inner.position.z = -0.004;
  flap.add(inner);

  // Motion state. The envelope starts off-stage and is carried in.
  const pos = new THREE.Vector2(-9, -3.5);
  const vel = new THREE.Vector2(0, 0);
  const kick = new THREE.Vector2(0, 0);
  const kickVel = new THREE.Vector2(0, 0);
  let spin = 0;
  let spinVel = 0;
  let scale = 1;
  /** Flap and letter progress, 0 shut to 1 with the letter showing. Moves at a steady pace. */
  let open = 0;
  /** 0 to 1 as the letter is drawn the rest of the way out. */
  let read = 0;
  let tiltX = 0;
  let tiltY = 0;
  let hover = 0;
  let seeded = false;

  const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
  const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

  function update(
    dt: number,
    time: number,
    target: EnvelopeTarget,
    pointer: THREE.Vector2,
    pointerVel: THREE.Vector2,
    pointerActive: boolean,
    hovering: boolean,
    still: boolean,
  ) {
    if (!seeded) {
      scale = target.scale;
      seeded = true;
      if (still) pos.set(target.x, target.y);
    }

    // Follow the stage with a soft spring: enough lag to feel carried.
    const k = 26;
    const c = 8.2;
    vel.x += ((target.x - pos.x) * k - vel.x * c) * dt;
    vel.y += ((target.y - pos.y) * k - vel.y * c) * dt;
    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    scale += (target.scale - scale) * (1 - Math.exp(-dt * 5));
    // Unhurried, and in order: the flap lifts, the letter rises, and only then is it
    // drawn out. Putting it away runs the same steps backwards.
    const pace = (v: number, to: number, seconds: number) => v + clamp(to - v, -dt / seconds, dt / seconds);
    if (target.read > 0.5) {
      open = pace(open, 1, 1.5);
      if (open > 0.96) read = pace(read, 1, 1.45);
    } else {
      read = pace(read, 0, 0.75);
      if (read < 0.04) open = pace(open, target.open, 1.5);
    }
    const drawn = ease(read);
    hover += ((hovering ? 1 : 0) - hover) * (1 - Math.exp(-dt * 9));

    // A fast pointer nearby shoves the letter and sets it rocking.
    const rx = pos.x - pointer.x;
    const ry = pos.y - pointer.y;
    const reach = 1.5 * scale + 0.4;
    const near = pointerActive ? Math.exp(-(rx * rx + ry * ry) / (reach * reach)) : 0;
    kickVel.x += pointerVel.x * near * 1.1 * dt;
    kickVel.y += pointerVel.y * near * 1.1 * dt;
    spinVel += (rx * pointerVel.y - ry * pointerVel.x) * near * 0.16 * dt;
    kickVel.x += (-kick.x * 34 - kickVel.x * 4.6) * dt;
    kickVel.y += (-kick.y * 34 - kickVel.y * 4.6) * dt;
    kick.x += kickVel.x * dt;
    kick.y += kickVel.y * dt;
    spinVel += (-spin * 30 - spinVel * 4.2) * dt;
    spin = clamp(spin + spinVel * dt, -0.6, 0.6);

    // Turn to face the pointer.
    // While the letter is out the envelope holds still and square to the reader.
    const calm = 1 - drawn;
    const wantY = pointerActive ? clamp((pointer.x - pos.x) / 4.2, -1, 1) * 0.44 * calm : 0;
    const wantX = pointerActive ? clamp((pointer.y - pos.y) / 3.2, -1, 1) * -0.32 * calm : 0;
    const follow = 1 - Math.exp(-dt * 4.2);
    tiltY += (wantY - tiltY) * follow;
    tiltX += (wantX - tiltX) * follow;

    const t = still ? 0 : time;
    const bobY = Math.sin(t * 1.05) * 0.075 * scale * (1 - drawn * 0.7);
    const bobX = Math.sin(t * 0.61 + 1.3) * 0.045 * scale * (1 - drawn * 0.7);
    // The envelope sinks a little as the letter comes up out of it.
    root.position.set(pos.x + kick.x + bobX, pos.y + kick.y + bobY - drawn * 0.5 * scale, 0);
    root.scale.setScalar(scale * (1 + hover * 0.035));
    tilt.rotation.set(
      tiltX + clamp(vel.y * 0.035, -0.35, 0.35),
      tiltY + Math.sin(t * 0.52) * 0.05 * calm,
      LEAN + Math.sin(t * 0.78 + 0.6) * 0.035 * calm + spin - clamp(vel.x * 0.03, -0.4, 0.4),
    );

    const lift = ease(clamp(open / 0.5, 0, 1));
    hinge.rotation.x = FLAP_OPEN * lift;
    const out = ease(clamp((open - 0.28) / 0.72, 0, 1));
    letter.position.y = letterRest + LETTER_RISE * out + READ_RISE * drawn;
    letter.position.z = drawn * 0.12;
    letter.rotation.z = -0.035 * out * calm - LEAN * drawn * 0.6;
    shadows.forEach((mesh, i) => {
      (mesh.material as THREE.MeshBasicMaterial).opacity = shadowOpacity[i] * (1 - lift) ** 2;
    });
  }

  function gust(from: THREE.Vector2, strength: number) {
    const dx = pos.x - from.x;
    const dy = pos.y - from.y;
    const d = Math.hypot(dx, dy) + 0.001;
    const f = Math.exp(-(d * d) / 14) * strength;
    kickVel.x += (dx / d) * f * 5.5;
    kickVel.y += (dy / d) * f * 5.5;
    spinVel += (dx > 0 ? -1 : 1) * f * 2.6;
  }

  function setLetter(next: LetterCopy) {
    drawLetter(letterCanvas, next);
    letterTexture.needsUpdate = true;
  }

  return {
    root,
    update,
    gust,
    setLetter,
    /** Current centre and half extents on the z = 0 plane, for hit testing. */
    bounds() {
      return {
        x: root.position.x,
        y: root.position.y,
        hw: HW * scale * 0.94,
        hh: (HH + LETTER_RISE * 0.5 * open) * scale * 0.94,
      };
    },
    /** 1 once the letter has been drawn out as far as it goes. */
    readProgress: () => read,
    /** World positions of the sheet's corners: top left, top right, bottom left, bottom right. */
    sheetCorners(out: THREE.Vector3[]) {
      root.updateMatrixWorld(true);
      const hw = 1.42;
      const hh = 0.92;
      out[0].set(-hw, hh, 0);
      out[1].set(hw, hh, 0);
      out[2].set(-hw, -hh, 0);
      out[3].set(hw, -hh, 0);
      for (const v of out) letter.localToWorld(v);
      return out;
    },
    setSheetVisible(visible: boolean) {
      letter.visible = visible;
    },
    setGlow(strength: number) {
      (glow.material as THREE.ShaderMaterial).uniforms.uStrength.value = strength;
    },
  };
}
