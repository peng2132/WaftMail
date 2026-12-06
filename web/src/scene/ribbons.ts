import * as THREE from "three";
import { GLSL_CALM, GLSL_SKY_PROFILE, shared } from "./shared";

// Wind made visible. A few long ribbons stream across the view, the way the swoosh
// trails the envelope in the icon, and one more follows the pointer itself.

interface RibbonSpec {
  baseY: number;
  depth: number;
  amp: number;
  width: number;
  speed: number;
  phase: number;
  alpha: number;
  /** How much the ribbon keeps level with the envelope. */
  follow: number;
}

const SPECS: RibbonSpec[] = [
  { baseY: -1.25, depth: 0.7, amp: 0.5, width: 0.3, speed: 0.55, phase: 0.4, alpha: 0.62, follow: 0.8 },
  { baseY: -0.5, depth: -1.6, amp: 0.72, width: 0.2, speed: 0.42, phase: 2.6, alpha: 0.4, follow: 0.6 },
  { baseY: 0.95, depth: -3.2, amp: 0.9, width: 0.26, speed: 0.33, phase: 4.4, alpha: 0.3, follow: 0.35 },
  { baseY: -2.3, depth: -5.5, amp: 1.1, width: 0.34, speed: 0.27, phase: 1.5, alpha: 0.24, follow: 0.2 },
  { baseY: 2.2, depth: -7.5, amp: 1.2, width: 0.4, speed: 0.22, phase: 5.6, alpha: 0.2, follow: 0.1 },
];

const sharedUniforms = () => ({
  uTime: shared.uTime,
  uScroll: shared.uScroll,
  uViewport: shared.uViewport,
  uDpr: shared.uDpr,
  uStopY: shared.uStopY,
  uStopColor: shared.uStopColor,
  uStopCount: shared.uStopCount,
  uCalm: shared.uCalm,
  uCalmCount: shared.uCalmCount,
});

const RIBBON_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uAlpha;
  uniform float uPhase;
  varying vec2 vUv;
  varying float vCloud;
  varying float vFlow;
  ${GLSL_CALM}

  void main() {
    // Silk: bright along one edge, feathering out to nothing on the other.
    float across = pow(sin(vUv.y * 3.14159), 1.3);
    float sheen = smoothstep(0.0, 0.5, vUv.y) * (0.55 + 0.45 * smoothstep(1.0, 0.45, vUv.y));
    float ends = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.7, vUv.x);
    float a = across * sheen * ends * vFlow * uAlpha;
    vec3 col = mix(vec3(0.62, 0.86, 1.0), vec3(1.0), smoothstep(0.15, 0.8, vUv.y));
    // Over cloud the ribbon turns to the brand blue, faintly.
    col = mix(col, vec3(0.2, 0.47, 0.98), vCloud);
    a *= mix(1.0, 0.24, vCloud);
    a *= mix(0.3, 1.0, calmAt(gl_FragCoord.xy));
    gl_FragColor = vec4(col, a);
  }
`;

export function createRibbons(segments: number) {
  const group = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(1, 1, segments, 1);
  const materials: THREE.ShaderMaterial[] = [];

  for (const spec of SPECS) {
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        ...sharedUniforms(),
        uMouse: shared.uMouse,
        uMouseVel: shared.uMouseVel,
        uGust: shared.uGust,
        uCenter: { value: new THREE.Vector2(0, 0) },
        uSpan: { value: 8 },
        uBaseY: { value: spec.baseY },
        uDepth: { value: spec.depth },
        uAmp: { value: spec.amp },
        uWidth: { value: spec.width },
        uSpeed: { value: spec.speed },
        uPhase: { value: spec.phase },
        uAlpha: { value: spec.alpha },
        uFollow: { value: spec.follow },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uScroll;
        uniform vec2 uViewport;
        uniform vec2 uMouse;
        uniform vec2 uMouseVel;
        uniform float uGust;
        uniform vec2 uCenter;
        uniform float uSpan;
        uniform float uBaseY;
        uniform float uDepth;
        uniform float uAmp;
        uniform float uWidth;
        uniform float uSpeed;
        uniform float uPhase;
        uniform float uFollow;
        varying vec2 vUv;
        varying float vCloud;
        varying float vFlow;
        ${GLSL_SKY_PROFILE}

        vec3 path(float s) {
          float t = uTime * uSpeed;
          float amp = uAmp * (1.0 + uGust * 0.5);
          float x = (s - 0.5) * 2.0 * uSpan;
          float y = uBaseY + uCenter.y * uFollow
            + amp * sin(s * 5.1 + t + uPhase)
            + amp * 0.42 * sin(s * 11.3 - t * 1.4 + uPhase * 1.7)
            + (s - 0.5) * 0.9;
          float z = uDepth + 0.7 * sin(s * 4.0 + t * 0.7 + uPhase * 2.0);
          vec3 p = vec3(x, y, z);
          // The pointer drags the air with it and parts the ribbon as it passes.
          vec2 d = p.xy - uMouse;
          float f = exp(-dot(d, d) / 2.6);
          p.xy += uMouseVel * f * 0.16;
          p.xy += normalize(d + vec2(0.0001)) * f * min(length(uMouseVel), 9.0) * 0.07;
          return p;
        }

        void main() {
          vUv = uv;
          float s = uv.x;
          vec3 c = path(s);
          vec3 ahead = path(s + 0.004);
          vec2 tangent = normalize(ahead.xy - c.xy);
          vec2 normal = vec2(-tangent.y, tangent.x);
          float t = uTime * uSpeed;
          // Width swells and pinches, which reads as the ribbon turning over.
          float turn = 0.22 + 0.78 * abs(sin(s * 3.3 + t * 0.6 + uPhase));
          float taper = pow(sin(s * 3.14159), 0.6);
          float w = uWidth * turn * taper * (1.0 + uGust * 0.6);
          vec3 p = c + vec3(normal * (uv.y - 0.5) * w, 0.0);
          // Brightness travels down the ribbon in gusts.
          vFlow = 0.38 + 0.62 * smoothstep(-0.3, 0.9, sin(s * 7.0 - t * 2.4 + uPhase * 3.0));
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          float sy = (0.5 - 0.5 * gl_Position.y / gl_Position.w) * uViewport.y;
          vCloud = skyAt(sy + uScroll).a;
        }
      `,
      fragmentShader: RIBBON_FRAGMENT,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    group.add(mesh);
    materials.push(material);
  }

  return {
    group,
    /** span is half the visible width at z = 0; centre is where the envelope flies. */
    update(span: number, centerX: number, centerY: number) {
      for (const m of materials) {
        m.uniforms.uSpan.value = span * 1.9;
        m.uniforms.uCenter.value.set(centerX, centerY);
      }
    },
  };
}

// The pointer's own wake: a chain of points, each chasing the one ahead. While the
// pointer moves the chain stretches into a ribbon; when it stops the chain gathers
// back to a point and the ribbon is gone.
export function createTrail(points = 44) {
  const positions = new Float32Array(points * 2 * 3);
  const uvs = new Float32Array(points * 2 * 2);
  const flows = new Float32Array(points * 2);
  const indices: number[] = [];
  for (let i = 0; i < points; i++) {
    uvs[i * 4] = i / (points - 1);
    uvs[i * 4 + 1] = 0;
    uvs[i * 4 + 2] = i / (points - 1);
    uvs[i * 4 + 3] = 1;
    if (i < points - 1) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const flowAttr = new THREE.BufferAttribute(flows, 1);
  flowAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("aFlow", flowAttr);
  geometry.setIndex(indices);

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    uniforms: {
      ...sharedUniforms(),
      uAlpha: { value: 0.85 },
      uPhase: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aFlow;
      uniform float uScroll;
      uniform vec2 uViewport;
      varying vec2 vUv;
      varying float vCloud;
      varying float vFlow;
      ${GLSL_SKY_PROFILE}
      void main() {
        vUv = uv;
        vFlow = aFlow;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        float sy = (0.5 - 0.5 * gl_Position.y / gl_Position.w) * uViewport.y;
        vCloud = skyAt(sy + uScroll).a;
      }
    `,
    fragmentShader: RIBBON_FRAGMENT,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;

  const px = new Float32Array(points);
  const py = new Float32Array(points);
  let placed = false;

  function update(dt: number, time: number, headX: number, headY: number, active: boolean) {
    if (!placed) {
      px.fill(headX);
      py.fill(headY);
      placed = true;
    }
    if (active) {
      px[0] = headX;
      py[0] = headY;
    }
    const chase = 1 - Math.exp(-dt * 30);
    for (let i = 1; i < points; i++) {
      px[i] += (px[i - 1] - px[i]) * chase;
      py[i] += (py[i - 1] - py[i]) * chase;
    }

    for (let i = 0; i < points; i++) {
      const a = Math.max(i - 1, 0);
      const b = Math.min(i + 1, points - 1);
      let tx = px[a] - px[b];
      let ty = py[a] - py[b];
      const len = Math.hypot(tx, ty);
      if (len > 1e-5) {
        tx /= len;
        ty /= len;
      } else {
        tx = 1;
        ty = 0;
      }
      const u = i / (points - 1);
      // Stretch between neighbours is the local wind speed: no motion, no ribbon.
      const stretch = Math.min(1, len / 0.12);
      const body = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.04 + 0.02)), 0.7);
      const flutter = Math.sin(u * 13 - time * 7) * 0.035 * stretch * u;
      const w = (0.05 + 0.2 * stretch) * body;
      const cx = px[i] - ty * flutter;
      const cy = py[i] + tx * flutter;
      positions[i * 6] = cx - ty * w * 0.5;
      positions[i * 6 + 1] = cy + tx * w * 0.5;
      positions[i * 6 + 2] = 0;
      positions[i * 6 + 3] = cx + ty * w * 0.5;
      positions[i * 6 + 4] = cy - tx * w * 0.5;
      positions[i * 6 + 5] = 0;
      flows[i * 2] = stretch;
      flows[i * 2 + 1] = stretch;
    }
    posAttr.needsUpdate = true;
    flowAttr.needsUpdate = true;
  }

  return { mesh, update };
}
