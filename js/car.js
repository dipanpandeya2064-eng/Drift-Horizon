// Procedural rally cars: lofted body shell, glasshouse, detailed wheels, lights, aero and livery.
// Local axes: +Z forward, +Y up, -X is the driver's right.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { canvasTex, lerp, clamp, rng } from './util.js';
import { mergeStatic } from './merge.js';

export const CARS = [
  {
    id: 'vortex', name: 'VORTEX RS', type: 'Rally hatchback', blurb: 'Short and agile. Rotates on command.',
    len: 4.2, width: 1.84, wheelbase: 2.56, roof: 1.45, style: 'hatch',
    stats: { power: 7600, top: 52, grip: 1.0, mass: 1230 }, bars: [7, 8, 9]
  },
  {
    id: 'kestrel', name: 'KESTREL GT', type: 'Sport coupe', blurb: 'Long, low and fast. Loves big drifts.',
    len: 4.45, width: 1.86, wheelbase: 2.62, roof: 1.34, style: 'coupe',
    stats: { power: 8300, top: 57, grip: 0.95, mass: 1270 }, bars: [9, 6, 7]
  },
  {
    id: 'borealis', name: 'BOREALIS X', type: 'Raid crossover', blurb: 'Heavy and planted. Shrugs off deep snow.',
    len: 4.35, width: 1.9, wheelbase: 2.66, roof: 1.62, style: 'wagon',
    stats: { power: 7900, top: 50, grip: 1.08, mass: 1390 }, bars: [6, 9, 8]
  }
];
export const PAINTS = [
  ['Glacier Blue', 0x0b56d0, 0xffffff, 0x63e6ff], ['Signal Red', 0xc3121f, 0xffffff, 0x151515],
  ['Arctic White', 0xe9eef5, 0x0b3d91, 0xff4d2e], ['Volt Yellow', 0xf2c200, 0x111111, 0x1f6fff],
  ['Midnight', 0x10131c, 0xc6ff3d, 0x8c92a6], ['Ember Orange', 0xe4570b, 0x101828, 0xffffff],
  ['Aurora Teal', 0x047d6e, 0xeafffb, 0xffd166]
];

const WHEEL_R = 0.36;

let tyreTex = null;
function treadTexture() {
  return tyreTex ??= canvasTex(256, 64, g => {
    g.fillStyle = '#17181b'; g.fillRect(0, 0, 256, 64);
    g.strokeStyle = '#050506'; g.lineWidth = 5;
    for (let x = 0; x < 256; x += 16) { g.beginPath(); g.moveTo(x, 10); g.lineTo(x + 9, 32); g.lineTo(x, 54); g.stroke(); }
    g.fillStyle = '#9fa8b5';
    for (let x = 4; x < 256; x += 8) { g.fillRect(x, 24 + (x % 16), 2, 2); g.fillRect(x + 3, 40 - (x % 24) / 2, 2, 2); }
  }, { repeat: [1, 1] });
}

function livery(paint, seed) {
  const [, base, accent, accent2] = paint;
  const css = c => '#' + c.toString(16).padStart(6, '0');
  // u = along the car (tail → nose), v = around the section (left sill → roof centre → right sill)
  return canvasTex(1024, 512, (g, w, h) => {
    g.fillStyle = css(base); g.fillRect(0, 0, w, h);
    for (const flip of [false, true]) {
      g.save();
      if (flip) { g.translate(0, h); g.scale(1, -1); }
      const slash = (x, width, col) => {
        g.fillStyle = col; g.beginPath();
        g.moveTo(x, 0); g.lineTo(x + width, 0); g.lineTo(x + width + 170, 190); g.lineTo(x + 170, 190); g.fill();
      };
      slash(150, 150, css(accent)); slash(320, 40, css(accent2)); slash(378, 16, css(accent));
      slash(20, 60, css(accent2));
      g.fillStyle = css(accent2); g.fillRect(0, 62, w, 9);
      g.restore();
    }
    // bonnet and roof stripes
    g.fillStyle = css(accent); g.fillRect(0, h / 2 - 34, w, 20); g.fillRect(0, h / 2 + 14, w, 20);
    g.fillStyle = css(accent2); g.fillRect(0, h / 2 - 7, w, 14);
    const R = rng(seed);
    g.fillStyle = 'rgba(220,232,248,.22)';
    for (let i = 0; i < 2600; i++) {
      const x = R() * w, y = R() < 0.5 ? R() * R() * 90 : h - R() * R() * 90;
      g.fillRect(x, y, 1 + R() * 3, 1 + R() * 2);
    }
  });
}

function decal(w, h, draw, pw = 512, ph = 256) {
  const tex = canvasTex(pw, ph, draw);
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -4 }));
}

// Loft a surface through cross-sections; each section is an array of [x,y] points.
function loft(stations, capStart = true, capEnd = true) {
  const pos = [], uv = [], idx = [];
  const M = stations[0].pts.length;
  const z0 = stations[0].z, z1 = stations[stations.length - 1].z;
  for (const s of stations) s.pts.forEach(([x, y], j) => { pos.push(x, y, s.z); uv.push((s.z - z0) / (z1 - z0), j / (M - 1)); });
  for (let i = 0; i < stations.length - 1; i++) for (let j = 0; j < M - 1; j++) {
    const a = i * M + j, b = a + 1, c = a + M, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  const cap = (i, dir) => {
    const s = stations[i], base = pos.length / 3;
    let cy = 0; for (const p of s.pts) cy += p[1]; cy /= M;
    pos.push(0, cy, s.z); uv.push(i ? 1 : 0, 0.02);
    s.pts.forEach(([x, y]) => { pos.push(x, y, s.z); uv.push(i ? 1 : 0, 0.02); });
    for (let j = 0; j < M; j++) {
      const a = base + 1 + j, b = base + 1 + (j + 1) % M;
      if (dir > 0) idx.push(base, b, a); else idx.push(base, a, b);
    }
  };
  if (capStart) cap(0, -1);
  if (capEnd) cap(stations.length - 1, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function table(t, rows, col) {
  if (t <= rows[0][0]) return rows[0][col];
  for (let i = 1; i < rows.length; i++) if (t <= rows[i][0]) {
    const u = (t - rows[i - 1][0]) / (rows[i][0] - rows[i - 1][0]);
    return lerp(rows[i - 1][col], rows[i][col], u);
  }
  return rows[rows.length - 1][col];
}

function quadPatch(corners, bulge, nx = 10, ny = 8) {
  // corners: bl, br, tr, tl
  const [a, b, c, d] = corners.map(p => new THREE.Vector3(...p));
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const u = i / nx, v = j / ny;
    const p = a.clone().lerp(b, u).lerp(d.clone().lerp(c, u), v);
    p.addScaledVector(n, bulge * Math.sin(Math.PI * u) * Math.sin(Math.PI * v * 0.9 + 0.15));
    pos.push(p.x, p.y, p.z); uv.push(u, v);
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * (nx + 1) + i;
    idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function bar(a, b, r, mat) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, va.distanceTo(vb), 8), mat);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.sub(va).normalize());
  return m;
}

function makeWheel(rimColor) {
  const spin = new THREE.Group();
  const R = WHEEL_R, w = 0.25;
  const profile = [[0.245, -w / 2], [0.31, -w / 2 - 0.012], [0.345, -w / 2 + 0.008], [R, -w / 2 + 0.05], [R, w / 2 - 0.05], [0.345, w / 2 - 0.008], [0.31, w / 2 + 0.012], [0.245, w / 2]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const tg = new THREE.LatheGeometry(profile, 40);
  tg.rotateZ(Math.PI / 2);
  const tt = treadTexture().clone(); tt.repeat.set(3, 1); tt.needsUpdate = true;
  const tyre = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ map: tt, roughness: 0.92, side: THREE.DoubleSide }));
  const rimMat = new THREE.MeshStandardMaterial({ color: rimColor, metalness: 0.9, roughness: 0.28 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14161a, metalness: 0.6, roughness: 0.5 });
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.22, 32, 1, true).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3b3f47, metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide }));
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.03, 28).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x8b8f96, metalness: 0.95, roughness: 0.4 }));
  spin.add(tyre, barrel, disc);
  for (const side of [-1, 1]) {
    const x = side * 0.105;
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.248, 0.018, 8, 36).rotateY(Math.PI / 2), rimMat);
    lip.position.x = x; spin.add(lip);
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Shape();
      s.moveTo(-0.018, 0.05); s.lineTo(0.018, 0.05); s.lineTo(0.032, 0.245); s.lineTo(-0.032, 0.245);
      const sg = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 1 });
      sg.translate(0, 0, -0.011); sg.rotateY(Math.PI / 2); sg.rotateX(i / 6 * Math.PI * 2);
      const sp = new THREE.Mesh(sg, rimMat); sp.position.x = x; spin.add(sp);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.085, 0.05, 20).rotateZ(Math.PI / 2), rimMat);
    hub.position.x = x; spin.add(hub);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.07, 6).rotateZ(Math.PI / 2), dark);
    cap.position.x = x; spin.add(cap);
  }
  spin.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return spin;
}

// Metallic paint: every tiny patch of the base coat gets its own tilt, under a smooth clear coat.
function flakes(m) {
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFlake;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlake = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFlake;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec3 cell = floor(vFlake * 260.);
        vec3 tilt = fract(sin(vec3(dot(cell, vec3(127.1, 311.7, 74.7)), dot(cell, vec3(269.5, 183.3, 246.1)), dot(cell, vec3(113.5, 271.9, 124.6)))) * 43758.5453) - .5;
        normal = normalize(normal + tilt * .34 * (1. - smoothstep(5., 16., length(vViewPosition))));`);
  };
  m.customProgramCacheKey = () => 'flakes';
}

export function makeCar(spec, paintIndex = 0, number = 7) {
  const paint = PAINTS[paintIndex % PAINTS.length];
  const root = new THREE.Group();          // position / heading
  const body = new THREE.Group();          // suspension roll & pitch
  root.add(body);
  const L = spec.len, HW = spec.width / 2, wb = spec.wheelbase / 2;
  const hatch = spec.style === 'hatch', coupe = spec.style === 'coupe', wagon = spec.style === 'wagon';
  const lift = wagon ? 0.07 : 0;

  const paintMat = new THREE.MeshPhysicalMaterial({ map: livery(paint, number), metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide });
  const solid = new THREE.MeshPhysicalMaterial({ color: paint[1], metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide });
  const accentMat = new THREE.MeshPhysicalMaterial({ color: paint[2], metalness: 0.3, roughness: 0.35, clearcoat: 1 });
  for (const m of [paintMat, solid, accentMat]) flakes(m);
  const trim = new THREE.MeshStandardMaterial({ color: 0x0d0f13, roughness: 0.62, metalness: 0.2 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x1a1d23, roughness: 0.35, metalness: 0.55, side: THREE.DoubleSide });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xcfd6e0, metalness: 1, roughness: 0.18 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x1b2d40, metalness: 0.5, roughness: 0.03, transparent: true, opacity: 0.66, envMapIntensity: 2.4, side: THREE.DoubleSide, depthWrite: false });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2d0, emissiveIntensity: 2.2, roughness: 0.1 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0x66040a, emissive: 0xff1020, emissiveIntensity: 0.9, roughness: 0.15 });
  const amber = new THREE.MeshStandardMaterial({ color: 0x8a4a00, emissive: 0xff9a10, emissiveIntensity: 0.8 });

  const put = (mesh, x = 0, y = 0, z = 0, parent = body) => { mesh.position.set(x, y, z); mesh.castShadow = !mesh.material.transparent; parent.add(mesh); return mesh; };
  const rbox = (w, h, d, mat, x, y, z, r = 0.03) => put(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.1, h / 2.1, d / 2.1)), mat), x, y, z);

  // ---- lower shell ----
  const half = L / 2;
  // t: 0 tail → 1 nose : [t, halfWidthFactor, deckHeight]
  const rows = coupe
    ? [[0, .80, .84], [.04, .93, .96], [.15, 1, .98], [.28, .99, .95], [.45, .94, .91], [.62, .96, .88], [.74, 1, .84], [.86, .97, .76], [.95, .9, .67], [1, .74, .56]]
    : [[0, .82, .9], [.035, .94, 1.0], [.12, .99, 1.02], [.25, 1, .99], [.45, .94, .94], [.62, .96, .93], [.74, 1, .89], [.86, .97, .81], [.95, .9, .71], [1, .76, .6]];
  const sill = 0.27 + lift;
  const arches = [-wb, wb];
  const stations = [];
  const NS = 110;
  for (let i = 0; i <= NS; i++) {
    const t = i / NS, z = -half + t * L;
    const w = HW * table(t, rows, 1);
    const top = table(t, rows, 2) + lift;
    let low = sill + Math.max(0, (t - 0.93) / 0.07) * 0.08 + Math.max(0, (0.07 - t) / 0.07) * 0.14;
    let flare = 0;
    for (const a of arches) {
      const d = Math.abs(z - a), r = 0.47;
      if (d < r) low = Math.max(low, WHEEL_R + lift * 0.6 + Math.sqrt(r * r - d * d) - 0.015);
      flare = Math.max(flare, Math.exp(-((d / 0.42) ** 4)));
    }
    const wf = w * (1 + flare * 0.045);
    const belt = Math.max(low + 0.1, top - 0.2);
    const half1 = [
      [wf * 0.9, low], [wf * 0.99, low + 0.05], [wf, lerp(low, belt, 0.45)], [wf * 0.985, lerp(low, belt, 0.78)],
      [wf * 0.95, belt], [w * 0.9, top - 0.075], [w * 0.82, top - 0.018], [w * 0.62, top + 0.012], [w * 0.3, top + 0.035], [0, top + 0.045]
    ];
    const pts = [...half1, ...half1.slice(0, -1).reverse().map(([x, y]) => [-x, y])];
    stations.push({ z, pts });
  }
  const shell = new THREE.Mesh(loft(stations), paintMat);
  shell.castShadow = shell.receiveShadow = true; body.add(shell);
  // under-tray and wheel-well liners
  rbox(spec.width * 0.56, 0.2, L * 0.9, trim, 0, sill + 0.14, 0);
  for (const a of arches) for (const s of [-1, 1]) {
    const liner = new THREE.Mesh(new THREE.CylinderGeometry(0.455, 0.455, 0.34, 24, 1, true, 0, Math.PI), new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 1, side: THREE.DoubleSide }));
    liner.rotation.z = Math.PI / 2; put(liner, s * (HW - 0.2), WHEEL_R + lift * 0.6, a);
    // flared arch trim
    const arch = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.048, 8, 30, Math.PI), trim);
    arch.rotation.y = Math.PI / 2; put(arch, s * (HW * 1.015), WHEEL_R + lift * 0.6, a);
    // mud flap
    rbox(0.3, 0.3, 0.03, a < 0 ? accentMat : trim, s * (HW - 0.18), 0.27 + lift, a - 0.5);
  }
  // side skirts and door seams
  for (const s of [-1, 1]) {
    rbox(0.09, 0.14, wb * 2 - 0.95, trim, s * HW * 0.965, sill + 0.03, 0);
    for (const z of [0.55, -0.45]) rbox(0.008, 0.52, 0.014, trim, s * (HW * 0.952), 0.64 + lift, z);
    rbox(0.03, 0.03, 0.16, chrome, s * HW * 0.955, 0.77 + lift, -0.3);
  }

  // ---- glasshouse ----
  const deck = z => table((z + half) / L, rows, 2) + lift;
  const fz0 = coupe ? 0.62 : 0.8, fz1 = coupe ? -0.08 : 0.16;       // windscreen base / top
  const rz1 = coupe ? -0.72 : (wagon ? -1.55 : -1.22);               // roof rear
  const rz0 = coupe ? -1.55 : (wagon ? -1.98 : -1.82);               // rear window base
  const roofY = spec.roof;
  const bw = HW * 0.86, tw = HW * 0.66;
  const fy = deck(fz0) - 0.02, ry = deck(rz0) - 0.02;
  const bwR = bw * 0.97;
  body.add(new THREE.Mesh(quadPatch([[bw, fy, fz0], [-bw, fy, fz0], [-tw, roofY, fz1], [tw, roofY, fz1]], 0.075, 14, 8), glass));
  body.add(new THREE.Mesh(quadPatch([[-bwR, ry, rz0], [bwR, ry, rz0], [tw * 0.97, roofY - 0.02, rz1], [-tw * 0.97, roofY - 0.02, rz1]], 0.05), glass));
  for (const s of [-1, 1]) {
    const a = [s * bw, fy, fz0], b = [s * bwR, ry, rz0], c = [s * tw * 0.97, roofY - 0.02, rz1], d = [s * tw, roofY, fz1];
    body.add(new THREE.Mesh(quadPatch(s > 0 ? [a, b, c, d] : [b, a, d, c], 0.035, 14, 6), glass));
    put(bar(a, d, 0.04, solid));
    put(bar(c, b, coupe ? 0.075 : 0.085, solid));
    put(bar(d, c, 0.042, solid));
    put(bar(a, b, 0.022, trim));
    const bz = -0.35;
    put(bar([s * lerp(bw, bwR, 0.5) * 0.995, deck(bz) - 0.02, bz], [s * tw * 1.01, roofY - 0.01, bz - 0.06], 0.035, trim));
    if (wagon) put(bar([s * bwR, deck(-1.3), -1.3], [s * tw, roofY - 0.02, -1.26], 0.04, trim));
  }
  put(bar([tw, roofY, fz1], [-tw, roofY, fz1], 0.035, solid));
  put(bar([tw * .97, roofY - .02, rz1], [-tw * .97, roofY - .02, rz1], 0.035, solid));
  // roof panel
  const roofStations = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16, z = lerp(rz1, fz1, t), w = lerp(tw * 0.97, tw, t) + 0.025;
    const y = lerp(roofY - 0.02, roofY, t) + Math.sin(Math.PI * t) * 0.055;
    roofStations.push({ z, pts: [[w, y - .025], [w * .93, y + .02], [w * .6, y + .042], [0, y + .052], [-w * .6, y + .042], [-w * .93, y + .02], [-w, y - .025]] });
  }
  put(new THREE.Mesh(loft(roofStations), solid));
  // wipers
  for (const x of [0.28, -0.22]) put(bar([x, fy + 0.03, fz0 - 0.02], [x - 0.42, fy + 0.19, fz0 - 0.2], 0.012, trim));

  // ---- cockpit ----
  const floorY = 0.4 + lift;
  rbox(bw * 1.7, 0.12, 0.3, trim, 0, fy - 0.07, fz0 - 0.2);
  const driver = new THREE.MeshStandardMaterial({ color: paint[2], roughness: 0.6 });
  for (const x of [-0.36, 0.36]) {
    rbox(0.42, 0.62, 0.14, carbon, x, floorY + 0.38, -0.46, 0.06).rotation.x = -0.18;
    put(new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.24, 4, 10), trim), x, floorY + 0.45, -0.3);
    put(new THREE.Mesh(new THREE.SphereGeometry(0.15, 18, 14), driver), x, floorY + 0.8, -0.27);
    rbox(0.2, 0.07, 0.07, carbon, x, floorY + 0.8, -0.14);
  }
  const wheelRing = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.022, 8, 24), trim);
  wheelRing.rotation.x = -0.35; put(wheelRing, -0.36, floorY + 0.45, 0.16);
  for (const s of [-1, 1]) {
    put(bar([s * 0.62, floorY, -0.62], [s * 0.52, roofY - 0.08, -0.55], 0.022, chrome));
    put(bar([s * 0.52, roofY - 0.08, -0.55], [s * 0.48, roofY - 0.07, fz1 - 0.05], 0.022, chrome));
  }
  put(bar([0.52, roofY - 0.08, -0.55], [-0.52, roofY - 0.08, -0.55], 0.022, chrome));

  // ---- nose ----
  const noseZ = half;
  rbox(spec.width * 0.44, 0.19, 0.09, trim, 0, 0.47 + lift, noseZ - 0.01);
  for (let i = 0; i < 4; i++) rbox(spec.width * 0.4, 0.012, 0.02, chrome, 0, 0.41 + lift + i * 0.04, noseZ + 0.04);
  rbox(spec.width * 0.74, 0.14, 0.1, trim, 0, 0.3 + lift, noseZ - 0.04);
  rbox(spec.width * 0.82, 0.045, 0.3, carbon, 0, 0.22 + lift, noseZ - 0.1);
  for (const s of [-1, 1]) {
    const x = s * spec.width * 0.29;
    const housing = rbox(0.38, 0.13, 0.14, trim, x, 0.565 + lift, noseZ - 0.075, 0.05); housing.rotation.y = s * 0.2;
    for (const [dx, r] of [[-0.08, 0.052], [0.08, 0.043]]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2), headMat);
      put(lamp, x + dx * s, 0.565 + lift, noseZ - 0.006 - Math.abs(dx) * 0.1 - (dx > 0 ? 0.035 : 0));
    }
    rbox(0.12, 0.05, 0.05, amber, s * spec.width * 0.41, 0.53 + lift, noseZ - 0.15);
    rbox(0.2, 0.09, 0.05, trim, s * spec.width * 0.31, 0.32 + lift, noseZ + 0.0);
    put(new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.012, 6, 14), accentMat), s * 0.45, 0.29 + lift, noseZ + 0.03);
  }
  // rally lamp pod
  const lampZ = noseZ - 0.17;
  rbox(1.04, 0.05, 0.07, carbon, 0, deck(lampZ) - 0.02, lampZ);
  for (const x of [-0.39, -0.13, 0.13, 0.39]) {
    const y = deck(lampZ) + 0.085;
    put(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.08, 0.13, 20).rotateX(Math.PI / 2), carbon), x, y, lampZ);
    put(new THREE.Mesh(new THREE.CircleGeometry(0.093, 20), headMat), x, y, lampZ + 0.067);
    put(new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.012, 8, 24), chrome), x, y, lampZ + 0.067);
  }
  // bonnet vents
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) rbox(0.24, 0.018, 0.04, trim, s * 0.36, deck(1.05 - i * 0.08) + 0.04, 1.05 - i * 0.08);
  // roof scoop and aerial
  rbox(0.34, 0.1, 0.42, carbon, 0, roofY + 0.085, fz1 - 0.3, 0.05);
  rbox(0.27, 0.055, 0.03, trim, 0, roofY + 0.09, fz1 - 0.083);
  put(bar([-0.3, roofY + 0.03, rz1 + 0.15], [-0.34, roofY + 0.58, rz1 - 0.12], 0.008, trim));

  // ---- mirrors ----
  for (const s of [-1, 1]) {
    put(bar([s * bw * 0.98, fy + 0.04, fz0 - 0.16], [s * (HW + 0.09), fy + 0.12, fz0 - 0.2], 0.022, trim));
    rbox(0.2, 0.14, 0.12, solid, s * (HW + 0.13), fy + 0.14, fz0 - 0.2, 0.05);
    put(new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.1), chrome), s * (HW + 0.13), fy + 0.14, fz0 - 0.262).rotation.y = Math.PI;
  }

  // ---- tail ----
  const tz = -half;
  rbox(spec.width * 0.74, 0.2, 0.1, trim, 0, 0.47 + lift, tz + 0.02);
  rbox(spec.width * 0.66, 0.11, 0.24, carbon, 0, 0.3 + lift, tz + 0.1);
  for (let i = -3; i <= 3; i++) rbox(0.02, 0.13, 0.22, trim, i * 0.17, 0.26 + lift, tz + 0.05);
  for (const s of [-1, 1]) {
    rbox(0.36, 0.13, 0.07, tailMat, s * spec.width * 0.28, 0.73 + lift, tz - 0.005, 0.03);
    rbox(0.09, 0.07, 0.075, headMat.clone(), s * spec.width * 0.14, 0.73 + lift, tz - 0.004).material.emissiveIntensity = 0.25;
    put(new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.066, 0.2, 18, 1, true).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xaab2bd, metalness: 1, roughness: 0.25, side: THREE.DoubleSide })), s * 0.45, 0.33 + lift, tz + 0.02);
  }
  rbox(0.5, 0.13, 0.03, accentMat, 0, 0.73 + lift, tz - 0.01);
  // rear wing
  const wingY = coupe ? 1.27 : roofY + 0.12;
  const wingZ = coupe ? -half + 0.22 : rz1 - 0.22;
  const foil = new THREE.Shape();
  foil.moveTo(0.22, 0); foil.quadraticCurveTo(0.14, 0.06, -0.18, 0.045); foil.lineTo(-0.2, 0.03); foil.quadraticCurveTo(0, -0.005, 0.22, 0);
  const span = spec.width * (coupe ? 0.94 : 0.8);
  const wg = new THREE.ExtrudeGeometry(foil, { depth: span, bevelEnabled: false });
  wg.rotateY(-Math.PI / 2); wg.translate(span / 2, 0, 0);
  put(new THREE.Mesh(wg, solid), 0, wingY, wingZ).rotation.x = 0.08;
  for (const s of [-1, 1]) {
    rbox(0.028, 0.24, 0.5, carbon, s * span / 2, wingY + 0.01, wingZ, 0.01);
    if (coupe) put(bar([s * 0.45, deck(wingZ + 0.08) - 0.03, wingZ + 0.12], [s * 0.48, wingY + 0.02, wingZ], 0.03, carbon));
    else put(bar([s * 0.4, roofY, rz1 + 0.02], [s * 0.42, wingY + 0.02, wingZ + 0.05], 0.03, carbon));
  }
  rbox(0.2, 0.035, 0.05, tailMat, 0, coupe ? wingY - 0.03 : roofY + 0.02, coupe ? wingZ - 0.2 : rz1 - 0.04);

  // ---- decals ----
  for (const s of [-1, 1]) {
    const plate = decal(0.5, 0.42, (g, w, h) => {
      g.fillStyle = '#fff'; g.beginPath(); g.roundRect(20, 0, w - 40, h, 26); g.fill();
      g.fillStyle = '#d5202e'; g.fillRect(20, h - 52, w - 40, 52);
      g.fillStyle = '#0b0d12'; g.textAlign = 'center'; g.font = '900 176px Arial Narrow, Arial';
      g.fillText(number, w / 2, 176);
      g.fillStyle = '#fff'; g.font = 'italic 800 34px Arial'; g.fillText('DRIFT HORIZON', w / 2, h - 14, w - 70);
    }, 400, 320);
    put(plate, s * (HW + 0.012), 0.67 + lift, 0.08).rotation.y = s * Math.PI / 2;
    const name = decal(0.9, 0.16, (g, w, h) => {
      g.fillStyle = '#fff'; g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = 8; g.textAlign = 'center';
      g.font = 'italic 900 72px Arial Narrow, Arial';
      g.strokeText('NORDPEAK', w / 2, 72, w - 20); g.fillText('NORDPEAK', w / 2, 72, w - 20);
    }, 512, 92);
    put(name, s * (HW + 0.008), 0.43 + lift, 0.02).rotation.y = s * Math.PI / 2;
  }
  const banner = decal(tw * 1.9, 0.12, (g, w, h) => {
    g.fillStyle = '#05070c'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.font = 'italic 900 46px Arial'; g.textAlign = 'center'; g.fillText('VOLTEDGE  ★  KAIRO', w / 2, 48, w - 20);
  }, 512, 64);
  const bk = 0.86;
  put(banner, 0, lerp(fy, roofY, bk) + 0.045, lerp(fz0, fz1, bk) + 0.035).rotation.x = -Math.atan2(fz0 - fz1, roofY - fy);
  const plateR = decal(0.46, 0.11, (g, w, h) => {
    g.fillStyle = '#f4f6fa'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#0b0d12'; g.font = '900 56px Arial'; g.textAlign = 'center'; g.fillText('DH · ' + String(number).padStart(3, '0'), w / 2, 52);
  }, 256, 64);
  put(plateR, 0, 0.73 + lift, tz - 0.028).rotation.y = Math.PI;

  // ---- wheels ----
  const rimColor = paint[1] === 0x10131c || paint[1] === 0x047d6e ? 0xd4a53a : 0xe9edf3;
  const wheels = [];
  const track = HW - 0.1;
  for (const [x, z, front] of [[track, wb, true], [-track, wb, true], [track, -wb, false], [-track, -wb, false]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x, WHEEL_R + lift * 0.6, z);
    const spin = makeWheel(rimColor);
    const caliper = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.13, 0.11, 2, 0.02), new THREE.MeshStandardMaterial({ color: 0xd41f26, roughness: 0.4, metalness: 0.4 }));
    caliper.position.set(Math.sign(x) * 0.04, 0.05, -0.16);
    pivot.add(spin, caliper); root.add(pivot);
    wheels.push({ pivot, spin, front, x, z, baseY: pivot.position.y });
  }

  mergeStatic(body);
  for (const w of wheels) mergeStatic(w.spin);
  return { root, body, wheels, tailMat, headMat, spec, wheelR: WHEEL_R };
}
