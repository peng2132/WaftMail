import * as THREE from "three";
import { GLSL_CALM, GLSL_SKY_PROFILE, shared } from "./shared";

// Loose mail on the wind: small envelopes drifting at every depth. They ride a slow
// breeze, get swept along when the pointer passes, and scatter from a click.

export interface LettersFrame {
  dt: number;
  time: number;
  /** Camera distance to the z = 0 plane and the tangent of half the field of view. */
  cameraZ: number;
  tanHalfFov: number;
  aspect: number;
  /** Pointer in normalised device coordinates, y up. */
  pointerX: number;
  pointerY: number;
  /** Pointer velocity in screen heights per second. */
  pointerVX: number;
  pointerVY: number;
  pointerActive: boolean;
  /** Page scroll since the last frame, in screen heights. */
  scrollDelta: number;
}

export function createLetters(count: number) {
  const geometry = new THREE.PlaneGeometry(1.5, 1, 8, 1);
  const phases = new Float32Array(count);
  const fades = new Float32Array(count);
  geometry.setAttribute("aPhase", new THREE.InstancedBufferAttribute(phases, 1));
  const fadeAttr = new THREE.InstancedBufferAttribute(fades, 1);
  geometry.setAttribute("aFade", fadeAttr);

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: shared.uTime,
      uScroll: shared.uScroll,
      uViewport: shared.uViewport,
      uDpr: shared.uDpr,
      uStopY: shared.uStopY,
      uStopColor: shared.uStopColor,
      uStopCount: shared.uStopCount,
      uCalm: shared.uCalm,
      uCalmCount: shared.uCalmCount,
    },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aFade;
      uniform float uTime;
      uniform float uScroll;
      varying vec2 vUv;
      varying vec3 vN;
      varying float vFade;
      varying float vCloud;
      ${GLSL_SKY_PROFILE}
      uniform vec2 uViewport;

      void main() {
        vUv = uv;
        vFade = aFade;
        // Paper is never quite flat: a ripple runs along each sheet.
        float a = position.x * 2.3 + uTime * 2.1 + aPhase;
        vec3 p = position;
        p.z += sin(a) * 0.075;
        vec3 n = normalize(vec3(-cos(a) * 2.3 * 0.075, 0.0, 1.0));
        vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vN = normalize(mat3(viewMatrix) * mat3(modelMatrix) * mat3(instanceMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * world;
        float sy = (0.5 - 0.5 * gl_Position.y / gl_Position.w) * uViewport.y;
        vCloud = skyAt(sy + uScroll).a;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vN;
      varying float vFade;
      varying float vCloud;
      ${GLSL_CALM}

      void main() {
        // Rounded sheet.
        vec2 q = abs((vUv - 0.5) * vec2(1.5, 1.0)) - (vec2(0.75, 0.5) - 0.085);
        float sd = length(max(q, 0.0)) - 0.085;
        float aa = fwidth(sd) + 0.0005;
        float shape = 1.0 - smoothstep(-aa, aa, sd);
        if (shape < 0.003) discard;

        vec3 n = normalize(vN);
        if (!gl_FrontFacing) n = -n;
        float l = clamp(dot(n, normalize(vec3(0.34, 0.5, 0.8))), 0.0, 1.0);
        vec3 col = mix(vec3(0.62, 0.77, 0.99), vec3(1.0), smoothstep(0.12, 0.86, l));

        // The flap's fold, as on the icon. Only the front of the envelope has one.
        if (gl_FrontFacing) {
          float fold = 0.4 + 0.6 * abs(vUv.x - 0.5) * 2.0;
          float d = abs(vUv.y - fold) * 0.79;
          float w = fwidth(vUv.y) * 1.2;
          float line = 1.0 - smoothstep(0.022, 0.022 + w, d);
          col = mix(col, vec3(0.04, 0.5, 0.98), line * 0.82);
        }

        // Against the cloud layer white paper would vanish, so it takes on the sky's blue.
        col = mix(col, col * vec3(0.8, 0.88, 1.0), vCloud * 0.85);
        float alpha = shape * vFade * mix(1.0, 0.5, vCloud);
        alpha *= mix(0.14, 1.0, calmAt(gl_FragCoord.xy));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  // Per-letter state, kept in screen-relative units so it survives any resize:
  // nx, ny are -1..1 across the view at the letter's own depth.
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const z = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const size = new Float32Array(count);
  const seed = new Float32Array(count);
  const rot = new Float32Array(count * 3);
  const rotVel = new Float32Array(count * 3);

  let s = 20261201;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    nx[i] = rand() * 2.6 - 1.3;
    ny[i] = rand() * 2.6 - 1.3;
    // Most of the flock is far away; only a few pass close to the lens.
    z[i] = 3.5 - 21 * Math.pow(rand(), 0.62);
    size[i] = 0.22 + rand() * 0.2;
    seed[i] = rand() * 100;
    phases[i] = rand() * 6.283;
    const depth = (3.5 - z[i]) / 21;
    fades[i] = 0.92 - depth * 0.6;
  }
  fadeAttr.needsUpdate = true;

  const dummy = new THREE.Object3D();
  const MARGIN = 1.3;

  function update(f: LettersFrame) {
    const { dt, time } = f;
    for (let i = 0; i < count; i++) {
      const dist = f.cameraZ - z[i];
      const halfH = f.tanHalfFov * dist;
      const halfW = halfH * f.aspect;
      const sd = seed[i];
      // Nearer paper crosses the view faster, as it would.
      const near = f.cameraZ / dist;

      // The standing breeze: left to right, rising and falling.
      const windX = (0.05 + 0.035 * Math.sin(time * 0.21 + sd)) * near;
      const windY = (0.012 + 0.03 * Math.sin(time * 0.33 + sd * 1.7 + nx[i] * 2.0)) * near;
      const settle = 1 - Math.exp(-dt * 0.9);
      vx[i] += (windX - vx[i]) * settle;
      vy[i] += (windY - vy[i]) * settle;

      // The pointer's wake.
      if (f.pointerActive) {
        const dx = (nx[i] - f.pointerX) * f.aspect;
        const dy = ny[i] - f.pointerY;
        const fall = Math.exp(-(dx * dx + dy * dy) / 0.075);
        if (fall > 0.004) {
          const speed = Math.hypot(f.pointerVX, f.pointerVY);
          const gate = Math.min(1, speed / 0.35);
          const pull = fall * gate * (1 - Math.exp(-dt * 9));
          // Screen heights per second to this letter's own units.
          vx[i] += ((f.pointerVX / f.aspect) * 0.62 - vx[i]) * pull;
          vy[i] += (f.pointerVY * 0.62 - vy[i]) * pull;
          const twist = fall * gate * speed * dt * 7;
          rotVel[i * 3] += Math.sin(sd * 3.1) * twist;
          rotVel[i * 3 + 1] += Math.cos(sd * 1.7) * twist;
          rotVel[i * 3 + 2] += Math.sin(sd * 5.3) * twist * 0.7;
        }
      }

      nx[i] += vx[i] * dt * 2;
      ny[i] += vy[i] * dt * 2;
      // Scrolling slides the flock past: near letters most, far ones barely.
      ny[i] += f.scrollDelta * 2 * Math.min(1.1, near) * 0.62;

      if (nx[i] > MARGIN) nx[i] -= MARGIN * 2;
      else if (nx[i] < -MARGIN) nx[i] += MARGIN * 2;
      if (ny[i] > MARGIN) ny[i] -= MARGIN * 2;
      else if (ny[i] < -MARGIN) ny[i] += MARGIN * 2;

      const damp = Math.exp(-dt * 1.5);
      rotVel[i * 3] *= damp;
      rotVel[i * 3 + 1] *= damp;
      rotVel[i * 3 + 2] *= damp;
      rot[i * 3] += rotVel[i * 3] * dt;
      rot[i * 3 + 1] += rotVel[i * 3 + 1] * dt;
      rot[i * 3 + 2] += rotVel[i * 3 + 2] * dt;

      dummy.position.set(nx[i] * halfW, ny[i] * halfH, z[i]);
      dummy.rotation.set(
        rot[i * 3] + Math.sin(time * 0.5 + sd) * 0.55,
        rot[i * 3 + 1] + Math.sin(time * 0.37 + sd * 2.3) * 0.75,
        rot[i * 3 + 2] + 0.12 + Math.sin(time * 0.29 + sd * 0.7) * 0.3,
      );
      dummy.scale.setScalar(size[i]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** Blow everything outward from a point (normalised device coordinates). */
  function gust(px: number, py: number, aspect: number, strength: number) {
    for (let i = 0; i < count; i++) {
      const dx = (nx[i] - px) * aspect;
      const dy = ny[i] - py;
      const d = Math.hypot(dx, dy) + 0.001;
      const f = Math.exp(-(d * d) / 0.55) * strength;
      vx[i] += ((dx / d) * f * 0.9) / aspect;
      vy[i] += (dy / d) * f * 0.9;
      rotVel[i * 3] += Math.sin(seed[i] * 3.1) * f * 7;
      rotVel[i * 3 + 1] += Math.cos(seed[i] * 1.7) * f * 7;
      rotVel[i * 3 + 2] += Math.sin(seed[i] * 5.3) * f * 4;
    }
  }

  return { mesh, update, gust };
}
