// Stage definitions and the closed-loop track (queries for height, offset, progress).
import { fbm, smooth, lerp, clamp, wrapAngle } from './util.js';

export const STAGES = [
  {
    id: 'frostpine', name: 'Frostpine Pass', blurb: 'Clear morning. Fast, flowing bends through pine forest.',
    seed: 11, radius: 330, waves: [[2, 38, 1.0], [3, 30, 2.6], [5, 17, 0.4], [7, 8, 4.0]],
    hills: [[1, 11, 0.5], [3, 5, 2.0]], ice: [0.22, 0.61], lakeAngle: 2.2,
    sky: { top: 0x1f5fb8, horizon: 0xbfdcf5, sun: 0xfff0d6, sunDir: [0.55, 0.38, 0.3], sunI: 3.3, hemiSky: 0x8fbcf5, hemiGround: 0x6d7896, hemiI: 0.62, fog: 0xbcd6ee, fogD: 0.0019, cloud: 0.55, night: 0, exposure: 0.92 }
  },
  {
    id: 'mirror', name: 'Mirror Lake', blurb: 'Golden hour. Tight turns and black ice beside the frozen lake.',
    seed: 29, radius: 300, waves: [[2, 52, 4.1], [4, 26, 0.9], [6, 13, 2.2], [9, 5, 1.1]],
    hills: [[2, 8, 1.3], [4, 3.5, 0.2]], ice: [0.08, 0.34, 0.55, 0.81], lakeAngle: 5.0, lakeR: 128,
    sky: { top: 0x2b3f7a, horizon: 0xffb585, sun: 0xffb066, sunDir: [-0.65, 0.22, 0.4], sunI: 3.0, hemiSky: 0x9a9fd8, hemiGround: 0x7a6070, hemiI: 0.8, fog: 0xd9a996, fogD: 0.0022, cloud: 0.75, night: 0, exposure: 0.95 }
  },
  {
    id: 'aurora', name: 'Aurora Summit', blurb: 'Night stage. Headlights, falling snow and northern lights.',
    seed: 47, radius: 355, waves: [[3, 40, 0.2], [4, 22, 3.3], [6, 15, 5.0], [8, 7, 2.4]],
    hills: [[1, 16, 2.8], [3, 7, 0.9]], ice: [0.17, 0.46, 0.72], lakeAngle: 0.8,
    sky: { top: 0x040a1c, horizon: 0x1a3050, sun: 0x9fc0ff, sunDir: [-0.3, 0.6, -0.5], sunI: 0.85, hemiSky: 0x4a6aa8, hemiGround: 0x1c2438, hemiI: 0.75, fog: 0x14243d, fogD: 0.0029, cloud: 0.25, night: 1, exposure: 1.05 }
  }
];

export const HALF_W = 6.2;
const CELL = 32;

export class Track {
  constructor(def) {
    this.def = def;
    const N = 1600;
    const S = [];
    for (let i = 0; i < N; i++) {
      const a = i / N * Math.PI * 2;
      let r = def.radius;
      for (const [k, amp, ph] of def.waves) r += amp * Math.sin(k * a + ph);
      let y = 0;
      for (const [k, amp, ph] of def.hills) y += amp * Math.sin(k * a + ph);
      S.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, y });
    }
    let len = 0;
    for (let i = 0; i < N; i++) {
      const p = S[i], q = S[(i + 1) % N], o = S[(i - 1 + N) % N];
      const tx = q.x - o.x, tz = q.z - o.z, l = Math.hypot(tx, tz);
      p.tx = tx / l; p.tz = tz / l;
      p.nx = p.tz; p.nz = -p.tx;       // left normal
      p.s = len;
      p.h = Math.atan2(p.tx, p.tz);
      len += Math.hypot(q.x - p.x, q.z - p.z);
    }
    this.samples = S; this.N = N; this.length = len;
    // signed curvature (positive = left), smoothed
    for (let i = 0; i < N; i++) {
      const a = S[(i - 6 + N) % N], b = S[(i + 6) % N];
      const ds = (b.s - a.s + len) % len;
      S[i].k = wrapAngle(b.h - a.h) / ds;
    }
    this.grid = new Map();
    S.forEach((p, i) => {
      const key = Math.floor(p.x / CELL) + ',' + Math.floor(p.z / CELL);
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key).push(i);
    });
    // frozen lake inside the loop
    const la = def.lakeAngle;
    let lr = def.radius;
    for (const [k, amp, ph] of def.waves) lr += amp * Math.sin(k * la + ph);
    const R = def.lakeR || 85, cr = lr - R - (def.lakeR ? 10 : 24);
    const lake = { x: Math.cos(la) * cr, z: Math.sin(la) * cr, r: R };
    // level the road beside the lake so the water sits just below it
    let near = S[0], nd = Infinity;
    for (const p of S) { const d = Math.hypot(p.x - lake.x, p.z - lake.z); if (d < nd) { nd = d; near = p; } }
    const shore = near.y;
    for (const p of S) p.y = lerp(p.y, shore, smooth(R + 110, R + 35, Math.hypot(p.x - lake.x, p.z - lake.z)));
    lake.y = shore - 0.9;
    this.lake = lake;
  }

  // Nearest point on the road. Returns {i, d (signed, +left), dist, y, s}
  query(x, z, range = 3) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    let best = -1, bd = Infinity;
    for (let dx = -range; dx <= range; dx++) for (let dz = -range; dz <= range; dz++) {
      const list = this.grid.get((cx + dx) + ',' + (cz + dz));
      if (!list) continue;
      for (const i of list) {
        const p = this.samples[i];
        const d = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best < 0) return null;
    const p = this.samples[best];
    const along = (x - p.x) * p.tx + (z - p.z) * p.tz;
    const d = (x - p.x) * p.nx + (z - p.z) * p.nz;
    const q = this.samples[(best + (along >= 0 ? 1 : -1) + this.N) % this.N];
    const seg = Math.hypot(q.x - p.x, q.z - p.z);
    const y = lerp(p.y, q.y, clamp(Math.abs(along) / seg, 0, 1));
    return { i: best, d, dist: Math.sqrt(bd), y, s: (p.s + along + this.length) % this.length };
  }

  lakeDist(x, z) {
    const L = this.lake, dx = x - L.x, dz = z - L.z;
    const a = Math.atan2(dz, dx);
    return Math.hypot(dx, dz) - L.r * (1 + 0.14 * Math.sin(3 * a + 1) + 0.07 * Math.sin(7 * a));
  }

  natural(x, z) {
    const edge = Math.max(Math.abs(x), Math.abs(z));
    return (fbm(x * 0.008 + this.def.seed, z * 0.008, 4) - 0.45) * 34
      + fbm(x * 0.05, z * 0.05, 3) * 2.2
      + smooth(470, 760, edge) * (45 + 70 * fbm(x * 0.006, z * 0.006 + 9, 4));
  }

  // Terrain surface (without snowbank ribbons).
  terrain(x, z) {
    const q = this.query(x, z);
    let h = this.natural(x, z);
    const ld = this.lakeDist(x, z);
    if (ld < 30) h = lerp(this.lake.y - 0.7, h, smooth(-2, 30, ld));
    if (q) {
      const t = smooth(HALF_W + 6, HALF_W + (ld < 8 ? 13 : ld < 24 ? 13 + (ld - 8) * 1.8 : 42), q.dist);
      h = lerp(q.y - 0.45, h, t);
    }
    return h;
  }

  // Height and surface type under a point (used by physics).
  ground(x, z) {
    const q = this.query(x, z, 2);
    if (q && Math.abs(q.d) < HALF_W + 0.3) {
      return { y: q.y, surf: this.isIce(q.s) ? 'ice' : 'road', q };
    }
    const ld = this.lakeDist(x, z);
    if (ld < -0.5 && (!q || Math.abs(q.d) > HALF_W + 4.5)) {
      const land = this.terrain(x, z);
      return { y: Math.max(this.lake.y, land), surf: land > this.lake.y ? 'deep' : 'ice', q };
    }
    let y = this.terrain(x, z), surf = 'deep';
    if (q && Math.abs(q.d) < HALF_W + 4.5) {
      y = q.y + bankProfile(Math.abs(q.d) - HALF_W);
      surf = 'bank';
    }
    return { y, surf, q };
  }

  isIce(s) {
    const f = s / this.length;
    return this.def.ice.some(a => f > a && f < a + 0.035);
  }

  at(s) {
    const L = this.length;
    s = ((s % L) + L) % L;
    let lo = 0, hi = this.N - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.samples[m].s <= s) lo = m; else hi = m - 1; }
    const a = this.samples[lo], b = this.samples[(lo + 1) % this.N];
    const seg = (lo === this.N - 1 ? L : b.s) - a.s;
    const t = (s - a.s) / seg;
    return {
      x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), y: lerp(a.y, b.y, t),
      h: a.h + wrapAngle(b.h - a.h) * t, k: a.k, nx: a.nx, nz: a.nz, tx: a.tx, tz: a.tz
    };
  }
}

// Cross section of the snowbank, d = metres beyond the road edge.
export function bankProfile(d) {
  const pts = [[-0.3, 0], [0.2, 0.06], [0.9, 0.55], [1.7, 0.78], [2.6, 0.5], [3.6, 0.05], [4.6, -0.7]];
  if (d <= pts[0][0]) return 0;
  for (let i = 1; i < pts.length; i++) {
    if (d <= pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], (d - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]));
  }
  return -0.7;
}
export const BANK_POINTS = [-0.3, 0.2, 0.9, 1.7, 2.6, 3.6, 4.6];
