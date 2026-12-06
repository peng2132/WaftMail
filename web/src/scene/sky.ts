import * as THREE from "three";
import { GLSL_NOISE, GLSL_SKY_PROFILE, shared } from "./shared";

// The backdrop: clear air above, a cloud layer the page sinks through, dusk and
// then stars below it. Drawn as one full-screen triangle behind everything else.
export function createSky() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );

  const uniforms = {
    uTime: shared.uTime,
    uScroll: shared.uScroll,
    uViewport: shared.uViewport,
    uStopY: shared.uStopY,
    uStopColor: shared.uStopColor,
    uStopCount: shared.uStopCount,
    /** Smoothed pointer, CSS px, y down. */
    uPointer: { value: new THREE.Vector2(0, 0) },
    /** Light behind the letter: document x, document y, radius, strength. */
    uGlow: { value: new THREE.Vector4(0, 0, 400, 1) },
    /** Click ripple: viewport x, viewport y, age in seconds. */
    uRipple: { value: new THREE.Vector3(0, 0, 99) },
    /** Document y of the nearest cloud tops, and of where the layer's underside starts. */
    uCloudEdge: { value: new THREE.Vector2(1e6, 1e6) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uScroll;
      uniform vec2 uViewport;
      uniform vec2 uPointer;
      uniform vec4 uGlow;
      uniform vec3 uRipple;
      uniform vec2 uCloudEdge;
      ${GLSL_SKY_PROFILE}
      ${GLSL_NOISE}

      // A row of rounded cloud tops along x: overlapping domes of uneven size.
      float domes(float x, float seed) {
        float h = 0.0;
        float cell = floor(x);
        for (int k = -1; k <= 1; k++) {
          float id = cell + float(k);
          float r = 0.5 + 0.55 * hash21(vec2(id, seed));
          float c = id + 0.5 + (hash21(vec2(id, seed + 3.1)) - 0.5) * 0.7;
          float d = (x - c) / r;
          h = max(h, sqrt(max(0.0, 1.0 - d * d)) * r * (0.6 + 0.4 * hash21(vec2(id, seed + 7.7))));
        }
        return h;
      }
      float cloudTop(float x, float seed, float drift) {
        return domes(x + drift, seed)
          + 0.42 * domes(x * 2.7 + drift * 1.6 + 11.0, seed + 5.0)
          + 0.15 * domes(x * 6.1 + drift * 2.2 + 3.0, seed + 9.0);
      }

      // One bank of cloud. Returns coverage; shade is how much light the puff catches.
      float cloudBank(vec2 q, float depth, out float shade) {
        float d = fbm(q);
        float edge = mix(0.9, -0.12, depth);
        float m = smoothstep(edge, edge + 0.2, d);
        float lit = fbm(q + vec2(0.1, -0.15));
        shade = clamp(0.5 + (d - lit) * 2.8, 0.0, 1.0);
        return m;
      }

      void main() {
        vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uViewport;
        float docY = px.y + uScroll;
        vec4 sky = skyAt(docY);
        vec3 col = sky.rgb;
        float depth = sky.a;
        float clear = 1.0 - smoothstep(0.0, 0.6, depth);

        // Deeper air on the reading side, light gathering where the letter flies.
        float across = px.x / uViewport.x;
        col *= mix(0.88, 1.0, smoothstep(0.0, 0.85, across) * clear + (1.0 - clear));
        vec2 g = (vec2(px.x, docY) - uGlow.xy) / uGlow.z;
        float glow = exp(-dot(g, g) * 1.35);
        col += vec3(0.42, 0.72, 1.0) * glow * 0.38 * uGlow.w * clear;
        col += vec3(0.75, 0.9, 1.0) * exp(-dot(g, g) * 7.0) * 0.16 * uGlow.w * clear;

        vec2 lean = uPointer / uViewport - 0.5;

        // The top of the cloud layer: four banks of rounded tops, the far ones bluer and
        // slower, so the layer has depth as the page sinks into it.
        float H = uViewport.y;
        float edgeScreen = uCloudEdge.x - uScroll;
        float highest = min(0.8 * edgeScreen + 0.085 * H, edgeScreen) - 200.0;
        float inside = 0.0;
        float sunk = 0.0;
        if (px.y > highest && docY < uCloudEdge.y) {
          for (int i = 0; i < 4; i++) {
            float fi = float(i) / 3.0;
            float par = mix(0.8, 1.0, fi);
            float e = (edgeScreen - H) * par + H - (1.0 - fi) * 0.115 * H;
            float x = (px.x - lean.x * mix(8.0, 36.0, fi)) / mix(170.0, 290.0, fi);
            float h = cloudTop(x, 13.0 + float(i) * 17.0, uTime * mix(0.004, 0.011, fi)) * mix(58.0, 104.0, fi);
            float d = px.y - lean.y * mix(-4.0, -16.0, fi) - (e - h);
            float soft = mix(10.0, 4.5, fi);
            float m = smoothstep(-soft, soft, d);
            vec3 rim = mix(vec3(0.84, 0.93, 1.0), vec3(1.0), fi);
            vec3 body = mix(vec3(0.64, 0.81, 1.0), vec3(0.9, 0.945, 1.0), fi);
            vec3 bank = mix(rim, body, smoothstep(0.0, mix(70.0, 120.0, fi), d));
            col = mix(col, bank, m * mix(0.78, 1.0, fi));
            inside = m;
            sunk = d;
          }
        }

        // Inside the layer, and where its underside breaks up into dusk.
        float under = docY < uCloudEdge.y ? 1.0 : depth;
        float cover = docY < uCloudEdge.y ? inside * smoothstep(30.0, 240.0, sunk) : 1.0;
        if (under > 0.003 && cover > 0.003) {
          float t = uTime;
          float sh1;
          float sh2;
          // Far bank: smaller, slower, bluer. It lags the page a little, which reads as depth.
          vec2 q1 = vec2(px.x - lean.x * 14.0, docY - uScroll * 0.14 - lean.y * 8.0) / 560.0;
          q1 = q1 * vec2(1.0, 2.1) + vec2(t * 0.007 + 11.0, 4.3);
          float m1 = cloudBank(q1, under, sh1);
          // Near bank: large soft puffs that travel with the page.
          vec2 q2 = vec2(px.x - lean.x * 34.0, docY + uScroll * 0.06 - lean.y * 20.0) / 820.0;
          q2 = q2 * vec2(1.0, 1.75) + vec2(t * 0.012, 1.7);
          float m2 = cloudBank(q2, under * 0.94, sh2);

          vec3 shadow = mix(vec3(0.74, 0.84, 0.99), vec3(0.86, 0.92, 1.0), under);
          vec3 c1 = mix(shadow * 0.97, vec3(0.97, 0.985, 1.0), sh1);
          vec3 c2 = mix(shadow, vec3(1.0), sh2);
          // Deep inside, the texture settles down so text can sit on it.
          float settle = smoothstep(0.5, 1.0, under);
          c1 = mix(c1, vec3(0.945, 0.966, 0.998), settle * 0.82);
          c2 = mix(c2, vec3(0.972, 0.984, 1.0), settle * 0.86);

          col = mix(col, c1, m1 * 0.9 * cover);
          col = mix(col, c2, m2 * cover);
        }

        // Stars come out once the air is dark enough.
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float night = smoothstep(0.2, 0.09, lum);
        if (night > 0.0) {
          vec2 sp = vec2(px.x - lean.x * 6.0, px.y + uScroll * 0.32 - lean.y * 4.0) / 44.0;
          vec2 cell = floor(sp);
          vec2 f = fract(sp);
          float h = hash21(cell);
          if (h > 0.58) {
            vec2 c = vec2(hash21(cell + 7.3), hash21(cell + 19.1)) * 0.8 + 0.1;
            float dist = length((f - c) * 44.0);
            float size = mix(0.5, 1.45, hash21(cell + 3.3));
            float tw = 0.62 + 0.38 * sin(uTime * (0.7 + 1.9 * hash21(cell + 5.5)) + h * 40.0);
            float star = smoothstep(size + 0.75, size - 0.25, dist);
            col += vec3(0.82, 0.9, 1.0) * star * tw * night * (0.3 + 0.7 * hash21(cell + 11.0));
          }
        }

        // A gust rings outward from a click.
        if (uRipple.z < 1.4) {
          float age = uRipple.z;
          float r = 60.0 + age * 760.0;
          float d = length(px - uRipple.xy);
          float w = 26.0 + age * 90.0;
          float ring = exp(-pow((d - r) / w, 2.0)) * pow(1.0 - age / 1.4, 2.0);
          vec3 tint = mix(vec3(0.72, 0.9, 1.0), vec3(0.55, 0.72, 1.0), depth);
          col = mix(col, tint, ring * mix(0.2, 0.3, depth));
        }

        // Interleaved gradient noise: breaks up banding without a visible pattern.
        float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        col += (grain - 0.5) / 255.0;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return { mesh, uniforms };
}
