import * as THREE from "three";

// Everything in the scene is drawn against one sky. The sky is laid out along the
// document, not the viewport: each stop says what colour the air is, and how
// much cloud there is, at a given page offset. The page scrolls through it.
export const MAX_STOPS = 10;
export const MAX_CALM = 4;

export interface SkyStop {
  /** Document offset in CSS pixels. */
  y: number;
  /** Display-space colour, 0..1 per channel. */
  color: [number, number, number];
  /** 0 is clear air, 1 is inside the cloud layer. */
  cloud: number;
}

export function hex(value: string): [number, number, number] {
  const n = parseInt(value.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Uniforms every material reads, so one update per frame reaches them all. */
export const shared = {
  uTime: { value: 0 },
  uScroll: { value: 0 },
  uViewport: { value: new THREE.Vector2(1, 1) },
  uDpr: { value: 1 },
  uStopY: { value: new Float32Array(MAX_STOPS) },
  uStopColor: {
    value: Array.from({ length: MAX_STOPS }, () => new THREE.Vector4(0, 0, 0, 0)),
  },
  uStopCount: { value: 1 },
  /** Text blocks the drifting paper should stay faint behind: x0, y0, x1, y1 in CSS px. */
  uCalm: {
    value: Array.from({ length: MAX_CALM }, () => new THREE.Vector4(0, 0, 0, 0)),
  },
  uCalmCount: { value: 0 },
  /** Pointer on the z = 0 plane, world units. */
  uMouse: { value: new THREE.Vector2(0, 0) },
  /** Smoothed pointer velocity, world units per second. */
  uMouseVel: { value: new THREE.Vector2(0, 0) },
  /** Decaying 0..1 pulse after a click. */
  uGust: { value: 0 },
};

export function setSkyStops(stops: SkyStop[]) {
  const count = Math.min(stops.length, MAX_STOPS);
  for (let i = 0; i < MAX_STOPS; i++) {
    const s = stops[Math.min(i, count - 1)];
    shared.uStopY.value[i] = s.y + (i >= count ? (i - count + 1) * 10 : 0);
    shared.uStopColor.value[i].set(s.color[0], s.color[1], s.color[2], s.cloud);
  }
  shared.uStopCount.value = count;
}

/** Same interpolation as the shader, for code that needs the sky under a point. */
export function sampleSky(stops: SkyStop[], y: number): { color: [number, number, number]; cloud: number } {
  let c: [number, number, number] = [...stops[0].color];
  let cloud = stops[0].cloud;
  for (let i = 1; i < stops.length; i++) {
    const span = Math.max(stops[i].y - stops[i - 1].y, 1);
    let t = Math.min(1, Math.max(0, (y - stops[i - 1].y) / span));
    t = t * t * (3 - 2 * t);
    c = [
      c[0] + (stops[i].color[0] - c[0]) * t,
      c[1] + (stops[i].color[1] - c[1]) * t,
      c[2] + (stops[i].color[2] - c[2]) * t,
    ];
    cloud += (stops[i].cloud - cloud) * t;
  }
  return { color: c, cloud };
}

export const GLSL_SKY_PROFILE = /* glsl */ `
#define MAX_STOPS ${MAX_STOPS}
uniform float uStopY[MAX_STOPS];
uniform vec4 uStopColor[MAX_STOPS];
uniform int uStopCount;

// rgb is the air colour, a is how deep in cloud the point is.
vec4 skyAt(float docY) {
  vec4 c = uStopColor[0];
  for (int i = 1; i < MAX_STOPS; i++) {
    if (i >= uStopCount) break;
    float t = clamp((docY - uStopY[i - 1]) / max(uStopY[i] - uStopY[i - 1], 1.0), 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);
    c = mix(c, uStopColor[i], t);
  }
  return c;
}
`;

export const GLSL_CALM = /* glsl */ `
#define MAX_CALM ${MAX_CALM}
uniform vec4 uCalm[MAX_CALM];
uniform int uCalmCount;
uniform float uDpr;
uniform vec2 uViewport;

// 1 in open air, falling toward 0 behind a block of text.
float calmAt(vec2 fragCoord) {
  vec2 px = vec2(fragCoord.x / uDpr, uViewport.y - fragCoord.y / uDpr);
  float open = 1.0;
  for (int i = 0; i < MAX_CALM; i++) {
    if (i >= uCalmCount) break;
    vec4 r = uCalm[i];
    float fx = smoothstep(r.x - 70.0, r.x + 10.0, px.x) * (1.0 - smoothstep(r.z - 10.0, r.z + 70.0, px.x));
    float fy = smoothstep(r.y - 70.0, r.y + 10.0, px.y) * (1.0 - smoothstep(r.w - 10.0, r.w + 70.0, px.y));
    open *= 1.0 - fx * fy;
  }
  return open;
}
`;

export const GLSL_NOISE = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float fbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 5; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}
`;
