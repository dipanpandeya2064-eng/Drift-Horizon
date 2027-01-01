// Player physics (tyre-slip bicycle model, AWD, weight transfer, suspension) and rival drivers.
import * as THREE from 'three';
import { clamp, damp, lerp, wrapAngle } from './util.js';
import { HALF_W } from './track.js';

const SURF = {
  road: { mu: 1.0, roll: 0.018, drag: 0 },
  ice: { mu: 0.46, roll: 0.01, drag: 0 },
  bank: { mu: 0.72, roll: 0.09, drag: 0.9 },
  deep: { mu: 0.68, roll: 0.07, drag: 0.55 }
};

// Off-road rally: same zones, loose dirt, mud and grass.
const DIRT = {
  road: { mu: 0.82, roll: 0.03, drag: 0 },
  ice: { mu: 0.6, roll: 0.06, drag: 0.2 },
  bank: { mu: 0.6, roll: 0.08, drag: 0.8 },
  deep: { mu: 0.55, roll: 0.09, drag: 0.7 }
};

export class Vehicle {
  constructor(car) {
    this.car = car;
    this.pos = new THREE.Vector3();
    this.h = 0; this.vf = 0; this.vl = 0; this.r = 0; this.vy = 0;
    this.steer = 0; this.ax = 0; this.ay = 0;
    this.roll = 0; this.pitch = 0; this.rollV = 0; this.pitchV = 0; this.heave = 0; this.heaveV = 0;
    this.gPitch = 0; this.gRoll = 0;
    this.air = false; this.surf = 'road'; this.spin = [0, 0, 0, 0];
    this.gear = 1; this.rpm = 0.15; this.slip = 0; this.impact = 0; this.shift = 0;
  }

  place(x, z, h, track) {
    this.pos.set(x, track.ground(x, z).y, z);
    this.h = h; this.vf = this.vl = this.r = this.vy = 0; this.steer = 0;
    this.roll = this.pitch = this.rollV = this.pitchV = this.heave = this.heaveV = 0;
    this.gear = 1; this.air = false; this.prev = null;
    this.sync(0, track);
  }

  get speed() { return Math.hypot(this.vf, this.vl); }
  get forward() { return new THREE.Vector3(Math.sin(this.h), 0, Math.cos(this.h)); }
  get velocity() {
    const s = Math.sin(this.h), c = Math.cos(this.h);
    return new THREE.Vector3(s * this.vf + c * this.vl, this.vy, c * this.vf - s * this.vl);
  }
  setVelocity(x, z) {
    const s = Math.sin(this.h), c = Math.cos(this.h);
    this.vf = x * s + z * c; this.vl = x * c - z * s;
  }

  // Draw between the last two physics steps. Returns a function that restores the simulation state.
  interpolate(alpha) {
    const p = this.prev;
    if (!p) return () => {};
    const { x, y, z } = this.pos, h = this.h;
    this.pos.set(lerp(p.x, x, alpha), lerp(p.y, y, alpha), lerp(p.z, z, alpha));
    this.h = p.h + wrapAngle(h - p.h) * alpha;
    return () => { this.pos.set(x, y, z); this.h = h; };
  }

  // input: {throttle 0..1, brake 0..1, steer -1..1 (+left), hand bool}
  step(dt, input, track, world, assist) {
    const spec = this.car.spec, S = spec.stats;
    this.prev = { x: this.pos.x, y: this.pos.y, z: this.pos.z, h: this.h };
    const g = track.ground(this.pos.x, this.pos.z);
    this.surf = g.surf;
    const surf = (track.offroad ? DIRT : SURF)[g.surf];
    const m = S.mass, a = spec.wheelbase * 0.48, b = spec.wheelbase * 0.52;
    const speed = this.speed;

    // speed-sensitive steering with a touch of automatic counter-steer
    const lock = lerp(0.62, 0.2, clamp(speed / 42, 0, 1));
    let target = input.steer * lock;
    if (this.vf > 6) {
      const slipAngle = Math.atan2(this.vl, this.vf);
      target += clamp(slipAngle * assist, -0.5, 0.5);
    }
    this.steer = damp(this.steer, clamp(target, -0.68, 0.68), 11, dt);

    let throttle = input.throttle, brake = input.brake, reverse = false;
    if (this.vf < 1.2 && brake > 0 && throttle === 0) { reverse = true; throttle = brake; brake = 0; }

    const grounded = !this.air;
    const mu = surf.mu * S.grip * (grounded ? 1.22 : 0);
    const G = 9.81;
    const transfer = clamp(this.ax, -9, 9) * 0.5 / spec.wheelbase * m;
    const Fzf = Math.max(m * G * b / spec.wheelbase - transfer, m * 1.5);
    const Fzr = Math.max(m * G * a / spec.wheelbase + transfer, m * 1.5);

    // drive / brake forces
    let drive = 0;
    if (grounded && throttle > 0) {
      if (reverse) drive = this.vf > -11 ? -S.power * 0.6 * throttle : 0;
      else drive = throttle * S.power * clamp(1 - Math.pow(Math.max(this.vf, 0) / S.top, 2.4), 0, 1) * (this.shift > 0 ? 0.45 : 1);
    }
    let brakeF = grounded ? brake * m * G * Math.min(1, mu * 1.05) : 0;
    brakeF *= Math.sign(this.vf);
    const handDrag = input.hand && grounded ? Math.sign(this.vf) * Fzr * mu * 0.42 : 0;

    // tyre lateral forces
    const vfAbs = Math.max(Math.abs(this.vf), 3.5);
    const dir = this.vf < -0.5 ? -1 : 1;
    const af = Math.atan2(this.vl + a * this.r, vfAbs) - this.steer * dir;
    const ar = Math.atan2(this.vl - b * this.r, vfAbs);
    const curve = x => Math.sin(1.35 * Math.atan(7.5 * x));
    // friction circle: hard throttle or braking eats into cornering grip
    const long = (Math.abs(drive) / 2 + Math.abs(brakeF) / 2);
    const circle = F => Math.sqrt(Math.max(0.35, 1 - Math.pow(long / Math.max(F * mu * 1.4, 1), 2)));
    let Fyf = -mu * Fzf * curve(af) * circle(Fzf);
    let Fyr = -mu * Fzr * curve(ar) * circle(Fzr) * 1.06;
    if (input.hand) Fyr *= 0.46;
    else if (throttle > 0.5 && Math.abs(input.steer) > 0.4) Fyr *= 0.88; // power-on rotation

    const Fx = drive - brakeF - handDrag - Fyf * Math.sin(this.steer) * 0.35;
    const resist = grounded ? surf.roll * m * G + surf.drag * m * clamp(speed / 9, 0, 1.6) * (spec.style === 'wagon' ? 0.6 : 1) : 0;
    const air = 0.55 * this.vf * Math.abs(this.vf);
    const Fy = Fyf * Math.cos(this.steer) + Fyr;

    const acF = (Fx - air - resist * Math.sign(this.vf)) / m;
    const acL = Fy / m;
    const vf0 = this.vf;
    this.vf += (acF + this.r * this.vl) * dt;
    this.vl += (acL - this.r * this.vf) * dt;
    if (brake > 0 && vf0 * this.vf < 0) this.vf = 0;

    const Iz = m * a * b * 1.08;
    let torque = a * Fyf * Math.cos(this.steer) - b * Fyr;
    if (grounded) {
      // rally-style rotation help, keeps drifts catchable
      torque += input.steer * dir * m * 1.3 * clamp(speed / 14, 0, 1) * mu;
      torque -= this.r * Iz * (input.hand ? 0.5 : 1.35) * clamp(1 - Math.abs(input.steer) * 0.5, 0.4, 1);
    }
    // past roughly 40 degrees of slide, damp the rotation so a drift does not become a spin
    if (grounded && this.vf > 0 && this.slip > 0.7) torque -= this.r * Iz * Math.min(4, (this.slip - 0.7) * 7);
    this.r += torque / Iz * dt;
    this.r = clamp(this.r, -2.6, 2.6);

    if (grounded && speed < 3.5) {
      const k = 1 - speed / 3.5;
      this.r = damp(this.r, this.vf * Math.tan(this.steer) / spec.wheelbase, 14 * k, dt);
      this.vl = damp(this.vl, 0, 10 * k, dt);
      if (throttle === 0 && speed < 0.6) { this.vf = damp(this.vf, 0, 8, dt); this.r = damp(this.r, 0, 8, dt); }
    }
    this.h = wrapAngle(this.h + this.r * dt);
    this.ax = damp(this.ax, acF, 12, dt);
    this.ay = damp(this.ay, acL, 12, dt);
    this.slip = speed > 4 ? Math.abs(Math.atan2(this.vl, Math.abs(this.vf))) : 0;
    this.drifting = grounded && speed > 9 && this.slip > 0.2 && this.vf > 0;

    const v = this.velocity;
    this.pos.x += v.x * dt; this.pos.z += v.z * dt;
    const limit = 690;
    this.pos.x = clamp(this.pos.x, -limit, limit); this.pos.z = clamp(this.pos.z, -limit, limit);

    this.collide(track, world);
    this.vertical(dt, track);
    this.gearbox(dt, throttle, reverse);
  }

  collide(track, world) {
    const hit = (nx, nz, depth, bounce = 0.25) => {
      this.pos.x += nx * depth; this.pos.z += nz * depth;
      const v = this.velocity;
      const vn = v.x * nx + v.z * nz;
      if (vn < 0) {
        const tx = v.x - vn * nx, tz = v.z - vn * nz;
        const f = clamp(1 + vn * 0.012, 0.7, 1);
        this.setVelocity(tx * f - vn * nx * bounce, tz * f - vn * nz * bounce);
        this.impact = Math.max(this.impact, -vn);
        this.r *= 0.6;
      }
    };
    const f = this.forward;
    // two circles approximate the body
    for (const off of [1.15, -1.15]) {
      const x = this.pos.x + f.x * off, z = this.pos.z + f.z * off;
      for (const c of world.nearColliders(x, z)) {
        const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz), min = c.r + 0.95;
        if (d < min && d > 0.001) hit(dx / d, dz / d, min - d);
      }
      const q = track.query(x, z, 1);
      if (!q) continue;
      const side = world.railAt(q.i);
      if (side) {
        const over = q.d * side - (HALF_W + 0.25);
        if (over > 0 && over < 3) { const p = track.samples[q.i]; hit(-p.nx * side, -p.nz * side, over, 0.15); }
      }
    }
  }

  vertical(dt, track) {
    const f = this.forward;
    const y = (x, z) => track.ground(x, z).y;
    const wb = this.car.spec.wheelbase / 2, tw = this.car.spec.width / 2 - 0.1;
    const P = this.pos;
    const fl = y(P.x + f.x * wb + f.z * tw, P.z + f.z * wb - f.x * tw);
    const fr = y(P.x + f.x * wb - f.z * tw, P.z + f.z * wb + f.x * tw);
    const rl = y(P.x - f.x * wb + f.z * tw, P.z - f.z * wb - f.x * tw);
    const rr = y(P.x - f.x * wb - f.z * tw, P.z - f.z * wb + f.x * tw);
    const gy = (fl + fr + rl + rr) / 4;
    this.corner = [fl - gy, fr - gy, rl - gy, rr - gy];
    const prevVy = this.vy;
    this.vy -= 15 * dt;
    let ny = P.y + this.vy * dt;
    if (ny <= gy) {
      if (this.air && prevVy < -3.5) { this.heaveV -= Math.min(-prevVy, 12) * 0.14; this.impact = Math.max(this.impact, -prevVy * 0.7); }
      this.vy = clamp((gy - P.y) / dt, -12, 9);
      ny = gy; this.air = false;
    } else if (ny - gy > 0.12) this.air = true;
    else { ny = gy; this.vy = (gy - P.y) / dt; this.air = false; }
    P.y = ny;
    const tp = Math.atan2((rl + rr) / 2 - (fl + fr) / 2, wb * 2);
    const tr = Math.atan2((fl + rl) / 2 - (fr + rr) / 2, tw * 2);
    if (!this.air) { this.gPitch = damp(this.gPitch, tp, 14, dt); this.gRoll = damp(this.gRoll, tr, 14, dt); }
    else this.gPitch = damp(this.gPitch, 0.08, 1.2, dt);
    // suspension springs
    const spring = (x, v, goal) => { v += ((goal - x) * 90 - v * 11) * dt; return [x + v * dt, v]; };
    [this.roll, this.rollV] = spring(this.roll, this.rollV, clamp(this.ay * 0.0065, -0.09, 0.09));
    [this.pitch, this.pitchV] = spring(this.pitch, this.pitchV, clamp(-this.ax * 0.005, -0.06, 0.06));
    const bumps = this.surf === 'road' ? 0.004 : this.surf === 'ice' ? 0 : 0.02;
    if (!this.air) this.heaveV += (Math.random() - 0.5) * bumps * clamp(this.speed, 0, 30) * 1.4;
    [this.heave, this.heaveV] = spring(this.heave, this.heaveV, 0);
  }

  gearbox(dt, throttle, reverse) {
    const top = this.car.spec.stats.top;
    const ratios = [0, 0.19, 0.33, 0.48, 0.65, 0.83, 1.04];
    const v = Math.abs(this.vf) / top;
    this.shift = Math.max(0, this.shift - dt);
    if (reverse || this.vf < -1) this.gear = -1;
    else {
      if (this.gear < 1) this.gear = 1;
      if (this.gear < 6 && v > ratios[this.gear] * 0.93 && this.shift === 0) { this.gear++; this.shift = 0.14; this.shifted = true; }
      else if (this.gear > 1 && v < ratios[this.gear - 1] * 0.72) this.gear--;
    }
    const g = Math.abs(this.gear);
    let rpm = 0.14 + 0.86 * clamp(v / ratios[g], 0, 1);
    if (this.speed < 4 && throttle > 0) rpm = Math.max(rpm, 0.55 * throttle);
    if (this.air && throttle > 0) rpm = 0.95;
    this.rpm = damp(this.rpm, rpm, 14, dt);
  }

  // Push simulation state onto the 3D model.
  sync(dt, track) {
    const c = this.car;
    c.root.position.copy(this.pos);
    c.root.rotation.set(this.gPitch, this.h, this.gRoll, 'YXZ');
    c.body.rotation.set(this.pitch, 0, this.roll);
    c.body.position.y = clamp(this.heave, -0.1, 0.1);
    c.wheels.forEach((w, i) => {
      w.pivot.rotation.y = w.front ? this.steer : 0;
      const wheelSpin = (i > 1 && this.handbrake) ? 0 : this.vf / c.wheelR;
      w.spin.rotation.x += wheelSpin * dt;
      w.pivot.position.y = w.baseY + (this.air ? -0.08 : clamp((this.corner?.[i] ?? 0) * 0.25, -0.05, 0.07));
    });
  }
}

// Rival drivers follow a racing line and slow for corners.
export class Rival {
  constructor(car, name, skill, lane) {
    this.car = car; this.name = name; this.skill = skill; this.lane = lane;
    this.s = 0; this.v = 0; this.progress = 0; this.d = lane; this.push = 0; this.spin = 0;
    this.pos = new THREE.Vector3(); this.h = 0; this.finishTime = 0; this.drift = 0;
  }
  place(track, s, d) {
    this.s = (s + track.length) % track.length; this.progress = s; this.d = d; this.v = 0; this.push = 0; this.finishTime = 0;
    this.update(0, track);
  }
  update(dt, track, playerProgress = null, racing = true) {
    let limit = this.car.spec.stats.top * 0.86 * this.skill;
    for (let look = 0; look < 80; look += 8) {
      const k = Math.abs(track.at(this.s + look).k);
      const corner = Math.sqrt(9.6 * this.skill / Math.max(k, 0.001));
      limit = Math.min(limit, Math.sqrt(corner * corner + 2 * 9 * look));
    }
    if (track.isIce(this.s)) limit *= 0.85;
    if (playerProgress !== null) limit *= 1 + clamp((playerProgress - this.progress) / 900, -0.08, 0.1); // gentle rubber band
    if (!racing) limit = 0;
    const accel = limit > this.v ? 7.2 * this.skill * (1 - this.v / 75) : -13;
    this.v = Math.max(0, this.v + accel * dt);
    if (Math.abs(limit - this.v) < Math.abs(accel * dt)) this.v = limit;
    this.s = (this.s + this.v * dt) % track.length;
    this.progress += this.v * dt;
    const p = track.at(this.s);
    const ahead = track.at(this.s + 22);
    const line = clamp(ahead.k * 190, -3.4, 3.4) + this.lane * 0.45;
    this.push = damp(this.push, 0, 2, dt);
    this.d = damp(this.d, clamp(line, -4.4, 4.4), 0.9, dt) + this.push * dt * 3;
    this.d = clamp(this.d, -5.2, 5.2);
    const x = p.x + p.nx * this.d, z = p.z + p.nz * this.d;
    this.drift = damp(this.drift, clamp(p.k * this.v * this.v * 0.017, -0.45, 0.45), 4, dt);
    this.h = p.h + this.drift;
    this.pos.set(x, p.y, z);
    const c = this.car;
    const slope = Math.atan2(track.at(this.s - 1.4).y - track.at(this.s + 1.4).y, 2.8);
    c.root.position.copy(this.pos);
    c.root.rotation.set(slope, this.h, 0, 'YXZ');
    c.body.rotation.z = clamp(p.k * this.v * this.v * 0.004, -0.07, 0.07);
    for (const w of c.wheels) {
      w.spin.rotation.x += this.v / c.wheelR * dt;
      w.pivot.rotation.y = w.front ? clamp(p.k * 9 - this.drift, -0.5, 0.5) : 0;
    }
  }
}
