// Ground surfaces baked once into tiling colour + normal maps (cheap at run time).
import * as THREE from 'three';
import { rng, fbm, noise, smooth, lerp, clamp } from './util.js';

const cache = new Map();

function bake(size, seed, build) {
  const H = new Float32Array(size * size), C = new Float32Array(size * size * 3), R = rng(seed), k = size / 1024;
  const wrap = v => (v % size + size) % size;
  const api = {
    R,
    fill(fn) {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const [h, r, g, b] = fn(x / size, y / size), i = y * size + x;
        H[i] = h; C[i * 3] = r; C[i * 3 + 1] = g; C[i * 3 + 2] = b;
      }
    },
    // rounded lump (pebble, snow clod). Sizes are in pixels of a 1024 map.
    stone(cx, cy, rx, ry, height, col, mix = 1) {
      cx *= size; cy *= size; rx *= k; ry *= k;
      const a = R() * Math.PI, ca = Math.cos(a), sa = Math.sin(a), m = Math.ceil(Math.max(rx, ry) * 1.25);
      for (let dy = -m; dy <= m; dy++) for (let dx = -m; dx <= m; dx++) {
        const u = (dx * ca + dy * sa) / rx, v = (-dx * sa + dy * ca) / ry;
        const d = u * u + v * v + (noise((cx + dx) * 0.35 / k, (cy + dy) * 0.35 / k) - 0.5) * 0.5;
        const i = wrap(Math.round(cy) + dy) * size + wrap(Math.round(cx) + dx);
        if (d >= 1) { // soft contact shadow round the lump
          if (d < 1.5 && mix > 0.6) for (let c = 0; c < 3; c++) C[i * 3 + c] *= 0.86 + 0.28 * (d - 1);
          continue;
        }
        const z = Math.sqrt(1 - Math.max(d, 0));
        H[i] += z * height * k;
        const edge = smooth(1, 0.55, d) * mix;
        for (let c = 0; c < 3; c++) C[i * 3 + c] = lerp(C[i * 3 + c], col[c] * (0.85 + 0.2 * z), edge);
      }
    },
    blade(cx, cy, ang, len, col, height) {
      let x = cx * size, y = cy * size;
      for (let t = 0; t < len * k; t++) {
        x += Math.cos(ang); y += Math.sin(ang); ang += (R() - 0.5) * 0.12;
        for (let w = 0; w < 2; w++) {
          const i = wrap(Math.round(y) + w) * size + wrap(Math.round(x));
          H[i] = Math.max(H[i], height * k * (0.4 + 0.6 * t / (len * k)));
          for (let c = 0; c < 3; c++) C[i * 3 + c] = col[c] * (w ? 0.72 : 1);
        }
      }
    }
  };
  build(api);
  const canvas = () => { const c = document.createElement('canvas'); c.width = c.height = size; return c; };
  const alb = canvas(), nrm = canvas();
  const ag = alb.getContext('2d'), ng = nrm.getContext('2d');
  const a = ag.createImageData(size, size), n = ng.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const dx = (H[y * size + wrap(x + 1)] - H[y * size + wrap(x - 1)]) / (2 * k);
    const dy = (H[wrap(y - 1) * size + x] - H[wrap(y + 1) * size + x]) / (2 * k);
    const l = Math.hypot(dx, dy, 1);
    a.data[i * 4] = C[i * 3]; a.data[i * 4 + 1] = C[i * 3 + 1]; a.data[i * 4 + 2] = C[i * 3 + 2]; a.data[i * 4 + 3] = 255;
    n.data[i * 4] = (-dx / l * 0.5 + 0.5) * 255; n.data[i * 4 + 1] = (-dy / l * 0.5 + 0.5) * 255;
    n.data[i * 4 + 2] = (1 / l * 0.5 + 0.5) * 255; n.data[i * 4 + 3] = 255;
  }
  ag.putImageData(a, 0, 0); ng.putImageData(n, 0, 0);
  const tex = (c, srgb) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: tex(alb, true), normalMap: tex(nrm, false) };
}

const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const ruts = u => [0.2, 0.36, 0.64, 0.8].reduce((s, c) => s + Math.exp(-(((u - c) / 0.038) ** 2)), 0);

const SURFACES = {
  snow: api => {
    const R = api.R;
    api.fill((u, v) => {
      const big = fbm(u * 5, v * 5, 4, 5), mid = fbm(u * 22, v * 22, 3, 22), g = noise(u * 420, v * 420, 420);
      const h = big * 46 + mid * 11 + g * 2.2;
      return [h, ...mix3([176, 194, 224], [238, 243, 250], clamp((big - 0.25) * 1.5 + (mid - 0.45) * 0.9 + (g - 0.5) * 0.5, 0, 1))];
    });
    for (let i = 0; i < 2600; i++) api.stone(R(), R(), 2 + R() ** 3 * 13, 2 + R() ** 3 * 10, 2 + R() * 4, [236, 242, 252], 0.55);
    for (let i = 0; i < 1500; i++) api.stone(R(), R(), 1.6, 1.6, 2, [255, 255, 255], 0.9);
    for (let i = 0; i < 90; i++) api.stone(R(), R(), 2 + R() * 3, 1.5, 1, [110, 104, 92], 0.8); // twigs and grit
  },
  snowRoad: api => {
    const R = api.R;
    api.fill((u, v) => {
      const wob = u + (fbm(u * 3, v * 4, 3, 4) - 0.45) * 0.045, r = clamp(ruts(wob), 0, 1);
      const n = fbm(u * 18, v * 18, 4, 18), g = noise(u * 380, v * 380, 380);
      const tread = r * Math.max(0, Math.sin((v * 150 + Math.abs(((wob * 14) % 1) - 0.5) * 3) * Math.PI * 2 / 2));
      const dirt = clamp(r * (fbm(u * 9, v * 14, 4, 14) - 0.46) * 4, 0, 1);
      let col = mix3([186, 201, 226], [226, 233, 244], clamp(n * 1.7 - 0.35 + (g - 0.5) * 0.7, 0, 1));
      col = mix3(col, [142, 160, 190], r * 0.62);
      col = mix3(col, [112, 92, 72], dirt * 0.55);
      return [n * 13 - r * 15 - tread * 4.5 + g * 2.4, ...col];
    });
    for (let i = 0; i < 3400; i++) {
      const u = R(), r = ruts(u);
      if (r > 0.5) continue;
      const edge = Math.min(u, 1 - u) < 0.12 || (u > 0.44 && u < 0.56);
      api.stone(u, R(), 2 + R() ** 2 * (edge ? 11 : 4), 2 + R() ** 2 * (edge ? 9 : 4), edge ? 5 : 2.4, [232, 238, 250], 0.7);
    }
    for (let i = 0; i < 420; i++) { const u = [0.2, 0.36, 0.64, 0.8][i % 4] + (R() - 0.5) * 0.09; api.stone(u, R(), 1.2 + R() * 2.4, 1.2 + R() * 2, 2, [96 + R() * 60, 84 + R() * 45, 72 + R() * 40], 0.9); }
  },
  land: api => {
    const R = api.R;
    api.fill((u, v) => {
      const big = fbm(u * 6, v * 6, 4, 6), g = noise(u * 300, v * 300, 300);
      return [big * 30 + g * 3, ...mix3([62, 45, 30], [118, 92, 62], clamp(big * 1.8 - 0.4 + (g - 0.5) * 0.8, 0, 1))];
    });
    for (let i = 0; i < 1600; i++) api.stone(R(), R(), 2 + R() ** 3 * 14, 2 + R() ** 3 * 10, 5, [125 + R() * 50, 115 + R() * 45, 100 + R() * 35]);
    for (let i = 0; i < 2300; i++) {
      const x = R(), y = R();
      if (fbm(x * 7 + 3, y * 7, 3, 7) < 0.4) continue;
      const dry = R();
      for (let b = 0; b < 9; b++) api.blade(x + (R() - 0.5) * 0.012, y + (R() - 0.5) * 0.012, R() * 6.28, 8 + R() * 20,
        dry > 0.65 ? [170 + R() * 40, 142 + R() * 35, 78] : [68 + R() * 50, 108 + R() * 55, 34 + R() * 25], 9);
    }
  },
  gravelRoad: api => {
    const R = api.R;
    api.fill((u, v) => {
      const wob = u + (fbm(u * 3, v * 4, 3, 4) - 0.45) * 0.045, r = clamp(ruts(wob), 0, 1);
      const n = fbm(u * 14, v * 14, 4, 14), g = noise(u * 380, v * 380, 380);
      const col = mix3([112, 80, 52], [168, 132, 94], clamp(n * 1.8 - 0.4 + (g - 0.5) * 0.8, 0, 1));
      return [n * 12 - r * 14 + g * 3, ...mix3(col, [88, 62, 42], r * 0.6)];
    });
    for (let i = 0; i < 11000; i++) {
      const u = R(); if (ruts(u) > 0.35 && R() < 0.8) continue;
      const s = 1.2 + R() ** 4 * 6, t = R();
      api.stone(u, R(), s, s * (0.6 + R() * 0.5), s * 0.6, [104 + t * 66, 86 + t * 58, 70 + t * 48]);
    }
  }
};

export function surface(name, size) {
  const key = name + size;
  if (!cache.has(key)) cache.set(key, bake(size, name.length * 131 + 7, SURFACES[name]));
  return cache.get(key);
}

// Standard material plus one extra large-scale sample to hide tiling, and optional snow glints.
export function groundMaterial(tex, { color, roughness, sparkle = 0 }) {
  const m = new THREE.MeshStandardMaterial({ map: tex.map, normalMap: tex.normalMap, normalScale: new THREE.Vector2(1.25, 1.25), color, roughness, metalness: 0, vertexColors: false });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGroundW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundW;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 wide = texture2D(map, vGroundW.xz * .011).rgb;
        diffuseColor.rgb *= .68 + .62 * smoothstep(.08, .75, wide.g);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        ${sparkle ? `vec2 cell = floor(vGroundW.xz * 22.);
        float seed = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
        float glint = step(.965, seed) * step(.82, fract(seed * 91.7 + dot(cameraPosition.xz, vec2(.37, .61))));
        totalEmissiveRadiance += vec3(.9, .95, 1.) * glint * (1. - smoothstep(6., 28., length(vViewPosition))) * ${sparkle.toFixed(2)};` : ''}`);
  };
  m.customProgramCacheKey = () => 'ground' + sparkle;
  return m;
}
