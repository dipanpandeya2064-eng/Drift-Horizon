// Game orchestration: screens, modes, cameras, race rules, HUD and input.
import * as THREE from 'three';
import { STAGES, Track, HALF_W } from './track.js';
import { World } from './world.js';
import { CARS, PAINTS, makeCar } from './car.js';
import { upgradeCar } from './carmodel.js';
import { Smoke } from './effects.js';
import { Cascades, CarProbe } from './lighting.js';
import { gradeFor } from './grade.js';
import { Vehicle, Rival } from './vehicle.js';
import { Snowfall, Spray, TyreTracks, Post, addHeadlights } from './effects.js';
import { Audio } from './audio.js';
import { clamp, damp, lerp, wrapAngle } from './util.js';

const $ = id => document.getElementById(id);
const touchDevice = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (touchDevice) document.body.classList.add('touch');

// ---------- persistence ----------
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('dh.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dh.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
};
const settings = Object.assign({ quality: touchDevice ? 0 : 1, volume: 0.7, music: true, voice: false, snow: 0.6, blur: true, grade: true, preset: 'cinematic', intensity: 1, contrast: 1, saturation: 0, exposure: 0, temp: 0, tint: 0, shadows: 0, highlights: 0, bloom: 1, vignette: 1, grain: 0.2, diff: 0.9, assist: 0.45, units: 'kmh', terrain: 'snow', model: 'rally', turn: 0 }, store.get('settings', {}));
const garage = Object.assign({ car: 0, paint: 0, num: 7 }, store.get('garage', {}));
const best = store.get('best', {});

// ---------- renderer ----------
const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.25, 6000);
const post = new Post(renderer, scene, camera);
const snowfall = new Snowfall(scene);
const spray = new Spray(scene);
const smoke = new Smoke(scene);
const probe = new CarProbe();
let cascades = null, ownModel = null;
const tracks = new TyreTracks(scene);
const audio = new Audio(settings);

let dyn = 1; // dynamic resolution
function resize() {
  const w = innerWidth, h = innerHeight;
  const cap = [1, 1.2, 1.8][settings.quality];
  const pr = Math.min(devicePixelRatio || 1, cap) * dyn;
  renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
  post.setSize(w, h, pr);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------- game state ----------
const G = {
  mode: 'menu', stage: 0, track: null, world: null, veh: null, player: null, rivals: [], lights: [],
  paused: false, t: 0, raceTime: 0, countdown: 0, started: false, finished: false, laps: 2,
  champ: null, camMode: 0, shake: 0, progress: 0, lastS: 0, sector: 0, splits: [], lapStart: 0,
  drift: { score: 0, chain: 0, mul: 1, hold: 0 }, crystals: [], got: 0, wrongT: 0, stuckT: 0, menuShot: 0, garageAngle: 0.7, garageDrag: null
};

const RIVALS = [['E. Lindqvist', 1.02, 2, 1, 12], ['M. Takeda', 0.98, -2, 3, 23], ['S. Gurung', 0.94, 1.5, 5, 41]];

function disposeCar(car) {
  scene.remove(car.root);
  car.root.traverse(o => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } if (o.isSpotLight) o.dispose(); });
}

function loadStage(index) {
  probe.detach(); cascades?.dispose(); cascades = null;
  if (G.world) G.world.dispose();
  G.stage = index;
  G.track = new Track(STAGES[index]);
  G.track.offroad = settings.terrain === 'offroad';
  snowfall.setDensity(G.track.offroad ? 0 : settings.snow);
  G.world = new World(scene, renderer, G.track, settings.quality);
  G.stage = index;
  const night = STAGES[index].sky.night;
  snowfall.mat.uniforms.bright.value = night ? 0.7 : 1;
  spray.mat.uniforms.tint.value.set(night ? 0x8fa6cf : index === 1 ? 0xffe2d2 : 0xe8f0fc);
  tracks.mesh.material.color.set(night ? 0x0c1428 : 0x4a5a78);
  if (G.track.offroad) { spray.mat.uniforms.tint.value.set(night ? 0x4a3a2c : 0xa98560); tracks.mesh.material.color.set(0x2a1a0e); }
  smoke.clear();
  smoke.mat.uniforms.tint.value.set(G.track.offroad ? (night ? 0x54483c : 0xbfa283) : night ? 0x8794b4 : index === 1 ? 0xf3ddd4 : 0xe4e9f2);
  if (settings.quality > 1) cascades = new Cascades(scene, camera, G.world, STAGES[index].sky);
  post.bloom.threshold = night ? 0.95 : 1.15;
  applyGrade();
}

function applyGrade() {
  const sky = STAGES[G.stage ?? 0].sky, on = settings.grade, u = post.grade.uniforms;
  renderer.toneMappingExposure = sky.exposure * 2 ** (on ? settings.exposure : 0);
  post.bloom.strength = (sky.night ? 0.34 : 0.22) * settings.bloom;
  post.bloom.enabled = settings.bloom > 0 && (settings.quality > 1 || (settings.quality > 0 && !!sky.night));
  for (const [k, v] of Object.entries(gradeFor(G.stage ?? 0, settings))) u[k].value = v;
  u.amount.value = on ? settings.intensity : 0;
  u.vignette.value = settings.vignette;
  u.grain.value = settings.grain;
}

function buildCars() {
  if (G.player) disposeCar(G.player);
  G.rivals.forEach(r => disposeCar(r.car));
  const night = G.track.def.sky.night;
  G.player = makeCar(CARS[garage.car], garage.paint, garage.num);
  scene.add(G.player.root);
  const built = [...G.player.body.children];
  addHeadlights(G.player, night);
  // Desktop only: the model is an 11 MB download with about 213k triangles.
  const url = settings.model === 'own' ? ownModel : settings.model === 'concept' && !touchDevice && settings.quality > 0 ? 'assets/car-concept.glb' : null;
  const player = G.player;
  probe.detach();
  if (url) upgradeCar(player, PAINTS[garage.paint][1], built, url, settings.turn)
    .then(() => { if (G.player === player) { cascades?.apply(); if (settings.quality > 1) probe.attach(player); } })
    .catch(e => { console.error('Car model failed to load', e); $('modelNote').textContent = 'That model could not be loaded. Use an uncompressed .glb file.'; });
  G.veh = new Vehicle(G.player);
  G.rivals = RIVALS.map(([name, skill, lane, paint, num], i) => {
    const car = makeCar(CARS[(i + 1) % 3], paint === garage.paint ? paint + 1 : paint, num);
    scene.add(car.root);
    return new Rival(car, name, skill, lane);
  });
  cascades?.apply();
  if (settings.quality > 1) probe.attach(G.player);
}

function clearCrystals() { for (const c of G.crystals) { scene.remove(c.mesh); c.mesh.geometry.dispose(); c.mesh.material.dispose(); } G.crystals = []; }

function spawnCrystals() {
  clearCrystals();
  const tr = G.track, L = tr.lake;
  for (let i = 0; i < 20; i++) {
    let x, z;
    if (i < 12) { const p = tr.at((i + 0.6) / 12 * tr.length), d = ((i * 7) % 9) - 4; x = p.x + p.nx * d; z = p.z + p.nz * d; }
    else { const a = (i - 12) / 8 * 6.283; x = L.x + Math.cos(a) * L.r * 0.55; z = L.z + Math.sin(a) * L.r * 0.55; }
    const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.7), new THREE.MeshStandardMaterial({ color: 0x7ff0ff, emissive: 0x2ad4ff, emissiveIntensity: 1.8, roughness: 0.1, metalness: 0.3 }));
    mesh.scale.y = 1.5; mesh.position.set(x, tr.ground(x, z).y + 1.4, z);
    scene.add(mesh);
    G.crystals.push({ mesh, got: false });
  }
  cascades?.apply();
}

function gridStart() {
  const tr = G.track;
  spray.clear(); smoke.clear(); tracks.clear(); clearCrystals();
  const solo = G.mode === 'free';
  const slot = (s, d) => { const p = tr.at(s); return [p.x + p.nx * d, p.z + p.nz * d, p.h]; };
  const [x, z, h] = slot(solo ? 6 : -20, solo ? 0 : -2.6);
  G.veh.place(x, z, h, tr);
  G.rivals.forEach((r, i) => {
    r.car.root.visible = !solo;
    r.place(tr, [-6, -13, -6][i], [2.6, 2.6, -2.6][i]);
  });
  G.progress = solo ? 6 : -20;
  G.lastS = (G.progress + tr.length) % tr.length;
  Object.assign(G, { raceTime: 0, finished: false, sector: 0, lapStart: 0, got: 0, wrongT: 0, stuckT: 0, shake: 0, splits: [], lapTimes: [] });
  G.drift = { score: 0, chain: 0, mul: 1, hold: 0 };
  camState.init = false;
  lastCount = 0; $('count').textContent = '';
  if (solo) { spawnCrystals(); G.countdown = 0; G.started = true; flash('FREE ROAM — FIND 20 ICE CRYSTALS', 3.5); }
  else { G.countdown = 3.999; G.started = false; flash(G.track.def.name.toUpperCase(), 2.5); }
}

// ---------- screens ----------
const SCREENS = ['menu', 'stages', 'garage', 'settings', 'pause', 'results'];
let current = 'menu';
function show(name) {
  current = name;
  for (const s of SCREENS) $(s).hidden = s !== name;
  $('hud').hidden = !(G.mode !== 'menu' && (name === null || name === 'pause'));
  if (name && name !== 'results') requestAnimationFrame(() => $(name).querySelector('button, select')?.focus({ preventScroll: true }));
}

let busy = false;
function transition(fn) {
  if (busy) return;
  busy = true;
  $('fade').classList.add('on');
  setTimeout(() => {
    try { fn(); } finally { $('fade').classList.remove('on'); busy = false; }
  }, 340);
}

function startGame(mode, stage) {
  audio.init();
  transition(() => {
    G.mode = mode; G.paused = false;
    loadStage(stage); buildCars(); gridStart();
    show(null);
    audio.setMusic(false);
    document.activeElement?.blur();
  });
}

function toMenu() {
  transition(() => {
    G.mode = 'menu'; G.paused = false; G.champ = null;
    clearCrystals(); spray.clear(); tracks.clear(); $('count').textContent = '';
    setupMenuScene();
    show('menu');
    audio.setMusic(true);
  });
}

// The menu is a live cinematic: a rally car sliding along the first stage.
function setupMenuScene() {
  if (!G.world || G.stage !== 0) loadStage(0);
  buildCars();
  G.rivals.forEach(r => r.car.root.visible = false);
  G.demo = new Rival(G.player, 'demo', 1.0, 0);
  G.demo.place(G.track, G.track.length * 0.05, 0);
  G.demo.v = 25;
  G.menuShot = 0;
  camState.init = false;
  $('menuFoot').textContent = `${CARS[garage.car].name}  ·  #${garage.num}  ·  ${PAINTS[garage.paint][0]}`;
}

function drawStagePreview(canvas, def) {
  const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, tr = new Track(def);
  const gr = g.createLinearGradient(0, 0, 0, h);
  const css = c => '#' + c.toString(16).padStart(6, '0');
  gr.addColorStop(0, css(def.sky.top)); gr.addColorStop(1, css(def.sky.horizon));
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.25)'; g.beginPath(); g.moveTo(0, h);
  for (let x = 0; x <= w; x += 30) g.lineTo(x, h * 0.55 + Math.sin(x * 0.11 + def.seed) * 24 + Math.sin(x * 0.037) * 18);
  g.lineTo(w, h); g.fill();
  const sc = h * 0.4 / (def.radius + 90);
  g.beginPath();
  tr.samples.forEach((p, i) => { const x = w / 2 + p.x * sc, y = h / 2 + p.z * sc; i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.closePath();
  g.lineWidth = 9; g.strokeStyle = 'rgba(3,10,24,.75)'; g.stroke();
  g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
}

function openStages(mode) {
  const list = $('stageList'); list.textContent = '';
  $('stagesTitle').textContent = mode === 'free' ? 'FREE ROAM: CHOOSE A REGION' : 'QUICK RACE: CHOOSE A STAGE';
  STAGES.forEach((def, i) => {
    const b = document.createElement('button');
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    drawStagePreview(c, def);
    const n = document.createElement('b'); n.textContent = def.name;
    const d = document.createElement('small'); d.textContent = def.blurb;
    const r = document.createElement('small'); r.textContent = best[def.id] ? 'Best lap ' + fmt(best[def.id]) : 'No lap time yet';
    b.append(c, n, d, r);
    b.onclick = () => { audio.click(); startGame(mode, i); };
    list.append(b);
  });
  show('stages');
}

// ---------- garage ----------
function renderGarage() {
  const list = $('carList'); list.textContent = '';
  CARS.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = i === garage.car ? 'on' : '';
    b.innerHTML = `<b>${c.name}</b><small>${c.type}</small>`;
    b.onclick = () => { garage.car = i; updateGarage(); };
    list.append(b);
  });
  const c = CARS[garage.car];
  $('carBlurb').textContent = c.blurb;
  $('bars').innerHTML = ['Speed', 'Handling', 'Stability'].map((n, i) => `<div class="stat">${n}<i><u style="width:${c.bars[i] * 10}%"></u></i></div>`).join('');
  const p = $('paints'); p.textContent = '';
  PAINTS.forEach((paint, i) => {
    const b = document.createElement('button');
    b.style.background = '#' + paint[1].toString(16).padStart(6, '0');
    b.className = i === garage.paint ? 'on' : '';
    b.title = paint[0]; b.setAttribute('aria-label', paint[0]);
    b.onclick = () => { garage.paint = i; updateGarage(); };
    p.append(b);
  });
  $('paintName').textContent = '· ' + PAINTS[garage.paint][0];
  $('num').textContent = garage.num;
}
function updateGarage() {
  audio.click();
  store.set('garage', garage);
  buildCars(); placeGarageCar(); renderGarage();
}
function placeGarageCar() {
  G.rivals.forEach(r => r.car.root.visible = false);
  const p = G.track.at(6);
  G.veh.place(p.x, p.z, p.h, G.track);
  G.demo = null;
}

// ---------- settings ----------
const fields = { quality: 'sQuality', volume: 'sVolume', music: 'sMusic', voice: 'sVoice', snow: 'sSnow', blur: 'sBlur', diff: 'sDiff', assist: 'sAssist', units: 'sUnits', terrain: 'sTerrain', model: 'sModel', turn: 'sTurn' };
Object.assign(fields, { grade: 'sGrade', preset: 'sPreset', intensity: 'sIntensity', contrast: 'sContrast', saturation: 'sSaturation', exposure: 'sExposure', temp: 'sTemp', tint: 'sTint', shadows: 'sShadows', highlights: 'sHighlights', bloom: 'sBloom', vignette: 'sVignette', grain: 'sGrain' });
for (const [key, id] of Object.entries(fields)) {
  const el = $(id);
  if (el.type === 'checkbox') el.checked = settings[key]; else el.value = String(settings[key]);
  el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
    settings[key] = el.type === 'checkbox' ? el.checked : (key === 'units' || key === 'terrain' || key === 'preset' || key === 'model' ? el.value : Number(el.value));
    store.set('settings', settings);
    applySettings(key);
  });
}
$('sFile').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  if (ownModel) URL.revokeObjectURL(ownModel);
  ownModel = URL.createObjectURL(file);
  $('modelNote').textContent = 'Loaded ' + file.name + '.';
  settings.model = 'own'; $('sModel').value = 'own';
  applySettings('model');
});
function applySettings(key) {
  snowfall.setDensity(G.track?.offroad ? 0 : settings.snow);
  post.enabled = settings.quality > 0 || settings.grade;
  post.setSamples([0, 2, 4][settings.quality]);
  applyGrade();
  renderer.shadowMap.enabled = settings.quality > 0;
  if (!key || key === 'quality') resize();
  // changing tier or car rebuilds the scene so shadows, probe and materials match
  if ((key === 'quality' || key === 'model' || key === 'turn') && G.world) {
    if (key === 'quality') loadStage(G.stage);
    buildCars(); if (G.mode === 'menu') setupMenuScene(); else gridStart();
  }
  if (key === 'music') audio.setMusic(G.mode === 'menu');
}

let settingsReturn = 'menu';
function action(act) {
  audio.init(); audio.click();
  switch (act) {
    case 'play': openStages('race'); break;
    case 'free': openStages('free'); break;
    case 'champ': G.champ = { stage: 0, points: [0, 0, 0, 0] }; startGame('champ', 0); break;
    case 'garage': transition(() => { placeGarageCar(); renderGarage(); camState.init = false; show('garage'); }); break;
    case 'settings': settingsReturn = current; show('settings'); break;
    case 'back':
      if (current === 'settings') show(settingsReturn);
      else if (current === 'garage') transition(() => { setupMenuScene(); show('menu'); });
      else show('menu');
      break;
    case 'numUp': garage.num = garage.num % 99 + 1; updateGarage(); break;
    case 'numDown': garage.num = (garage.num + 97) % 99 + 1; updateGarage(); break;
    case 'resume': G.paused = false; show(null); document.activeElement?.blur(); break;
    case 'restart': if (G.champ && G.finished) break; G.paused = false; transition(() => { gridStart(); show(null); document.activeElement?.blur(); }); break;
    case 'quit': toMenu(); break;
    case 'next':
      if (G.champ && G.champ.stage < 2) { G.champ.stage++; startGame('champ', G.champ.stage); }
      else if (G.champ) toMenu();
      else startGame(G.mode, (G.stage + 1) % 3);
      break;
  }
}
document.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => action(b.dataset.act)));
addEventListener('pointerdown', () => { audio.init(); audio.setMusic(G.mode === 'menu'); }, { once: true });

// ---------- input ----------
const keys = {}, touch = {};
addEventListener('keydown', e => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) && current === null) e.preventDefault();
  keys[e.code] = true;
  if (e.repeat) return;
  if ((e.code === 'Escape' || e.code === 'KeyP')) togglePause();
  if (current === null && e.code === 'KeyC') cycleCamera();
  if (current === null && e.code === 'KeyR') resetCar();
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (current === null && G.mode !== 'menu') togglePause(); audio.ctx?.suspend(); }
  else audio.ctx?.resume();
});
function togglePause() {
  if (G.mode === 'menu') { if (current && current !== 'menu') action('back'); return; }
  if (current === null) { G.paused = true; show('pause'); }
  else if (current === 'pause') action('resume');
  else if (current === 'settings') show('pause');
}
$('pauseBtn').addEventListener('click', togglePause);
document.querySelectorAll('#touch button').forEach(b => {
  const k = b.dataset.key;
  const set = v => { touch[k] = v; b.classList.toggle('on', v); };
  b.addEventListener('pointerdown', e => { e.preventDefault(); set(true); if (k === 'cam') cycleCamera(); try { b.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => set(false));
  b.addEventListener('contextmenu', e => e.preventDefault());
});
$('gl').addEventListener('pointerdown', e => { G.garageDrag = e.clientX; });
addEventListener('pointermove', e => { if (current === 'garage' && G.garageDrag !== null) { G.garageAngle -= (e.clientX - G.garageDrag) * 0.008; G.garageDrag = e.clientX; } });
addEventListener('pointerup', () => { G.garageDrag = null; });

let padPrev = {};
function readInput() {
  const k = (...c) => c.some(x => keys[x]) ? 1 : 0;
  const inp = {
    throttle: Math.max(k('KeyW', 'ArrowUp'), touch.gas ? 1 : 0),
    brake: Math.max(k('KeyS', 'ArrowDown'), touch.brake ? 1 : 0),
    steer: (k('KeyA', 'ArrowLeft') || touch.left ? 1 : 0) - (k('KeyD', 'ArrowRight') || touch.right ? 1 : 0),
    hand: !!(keys.Space || touch.hand)
  };
  const pad = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null;
  if (pad) {
    const ax = pad.axes[0] || 0;
    if (Math.abs(ax) > 0.12) inp.steer = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.12) / 0.88, 1.3);
    inp.throttle = Math.max(inp.throttle, pad.buttons[7]?.value || 0);
    inp.brake = Math.max(inp.brake, pad.buttons[6]?.value || 0);
    inp.hand ||= !!pad.buttons[0]?.pressed;
    const edge = i => { const p = !!pad.buttons[i]?.pressed, was = padPrev[i]; padPrev[i] = p; return p && !was; };
    if (edge(3) && current === null) cycleCamera();
    if (edge(9)) togglePause();
    if (edge(8) && current === null) resetCar();
  }
  return inp;
}

// ---------- camera ----------
const CAMS = ['CHASE', 'CLOSE CHASE', 'BONNET', 'BUMPER', 'HELICOPTER'];
function cycleCamera() { if (G.mode === 'menu') return; G.camMode = (G.camMode + 1) % CAMS.length; camState.init = false; flash(CAMS[G.camMode] + ' CAMERA', 1.2); }
const camState = { yaw: 0, pos: new THREE.Vector3(), look: new THREE.Vector3(), init: false };

function chaseCamera(dt) {
  const v = G.veh, sp = v.speed;
  let wantYaw = v.h;
  if (sp > 6 && v.vf > 0) {
    const vel = v.velocity;
    wantYaw = v.h + wrapAngle(Math.atan2(vel.x, vel.z) - v.h) * 0.55;
  }
  if (!camState.init) camState.yaw = wantYaw;
  camState.yaw += wrapAngle(wantYaw - camState.yaw) * (1 - Math.exp(-5.5 * dt));
  const f = new THREE.Vector3(Math.sin(camState.yaw), 0, Math.cos(camState.yaw));
  const fwd = v.forward, m = G.camMode;
  const portrait = camera.aspect < 1;
  let fov = (portrait ? 72 : 50) + clamp(sp / 50, 0, 1) * 9;
  if (m === 2 || m === 3) {
    const h = m === 2 ? 1.76 + (G.player.spec.roof - 1.45) : 0.75, z = m === 2 ? 0.15 : 2.2;
    camera.position.set(0, h, z).applyQuaternion(G.player.root.quaternion).add(v.pos);
    camera.lookAt(new THREE.Vector3(0, h - 0.5, z + 10).applyQuaternion(G.player.root.quaternion).add(v.pos));
    fov += 8;
  } else {
    const [dist, height] = m === 0 ? [7.4, 2.75] : m === 1 ? [5.6, 2.05] : [14, 12];
    const back = dist + clamp(v.ax * 0.09, -0.6, 0.9);
    const want = v.pos.clone().addScaledVector(f, -back);
    want.y += height;
    const ground = G.track.ground(want.x, want.z).y + 0.9;
    if (want.y < ground) want.y = ground;
    const look = v.pos.clone().addScaledVector(f, 3.2).addScaledVector(fwd, 0.5); look.y += 1.0;
    if (!camState.init) { camState.pos.copy(want); camState.look.copy(look); }
    camState.pos.x = damp(camState.pos.x, want.x, 16, dt);
    camState.pos.z = damp(camState.pos.z, want.z, 16, dt);
    camState.pos.y = damp(camState.pos.y, want.y, 7, dt);
    camState.look.lerp(look, 1 - Math.exp(-18 * dt));
    camera.position.copy(camState.pos);
    camera.lookAt(camState.look);
  }
  const shake = G.shake + (v.surf !== 'road' && v.surf !== 'ice' ? clamp(sp / 40, 0, 1) * 0.035 : clamp(sp / 55, 0, 1) * 0.008);
  camera.position.x += (Math.random() - 0.5) * shake;
  camera.position.y += (Math.random() - 0.5) * shake;
  camera.rotateZ((Math.random() - 0.5) * shake * 0.05);
  camState.init = true;
  camera.fov = damp(camera.fov, fov, 6, dt);
  camera.updateProjectionMatrix();
}

function menuCamera(dt) {
  G.menuShot += dt;
  const d = G.demo, p = d.pos;
  const shot = Math.floor(G.menuShot / 9) % 3, u = (G.menuShot % 9) / 9;
  const f = new THREE.Vector3(Math.sin(d.h), 0, Math.cos(d.h)), l = new THREE.Vector3(f.z, 0, -f.x);
  const want = p.clone();
  if (shot === 0) want.addScaledVector(f, 6.5 - u * 2).addScaledVector(l, -3.8 - u).setY(p.y + 1.35);
  else if (shot === 1) want.addScaledVector(f, -7 + u * 2).addScaledVector(l, 3.2 - u * 2).setY(p.y + 2.3);
  else want.addScaledVector(f, 1 - u * 6).addScaledVector(l, -7).setY(p.y + 1.6 + u * 2);
  camera.position.copy(want);
  const look = p.clone(); look.y += 0.75;
  // keep the car right of the menu on wide screens
  if (camera.aspect > 1.1) {
    const dir = look.clone().sub(camera.position).normalize();
    const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();
    look.addScaledVector(right, -camera.position.distanceTo(p) * 0.2);
  }
  camera.lookAt(look);
  camera.fov = camera.aspect < 1 ? 70 : 46; camera.updateProjectionMatrix();
}

function garageCamera(dt) {
  if (G.garageDrag === null) G.garageAngle += dt * 0.16;
  const p = G.veh.pos, a = G.veh.h + G.garageAngle;
  const wide = camera.aspect > 1.1;
  const dist = wide ? 7.2 : 11;
  camera.position.set(p.x + Math.sin(a) * dist, p.y + 2.3, p.z + Math.cos(a) * dist);
  const look = p.clone(); look.y += 0.65;
  const dir = look.clone().sub(camera.position).normalize();
  const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();
  look.addScaledVector(right, -dist * (wide ? 0.17 : 0.2));
  camera.lookAt(look);
  camera.fov = wide ? 42 : 52; camera.updateProjectionMatrix();
}

// ---------- race logic ----------
const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
let msgUntil = 0;
function flash(text, secs = 2) { $('msg').textContent = text; $('msg').style.opacity = 1; msgUntil = G.t + secs; }

function resetCar() {
  if (G.mode === 'menu') return;
  const tr = G.track, q = tr.query(G.veh.pos.x, G.veh.pos.z, 12);
  const s = q ? q.s : G.lastS, p = tr.at(s);
  G.veh.place(p.x, p.z, p.h, tr);
  camState.init = false; G.stuckT = 0; tracks.last = [null, null];
  flash('CAR RECOVERED', 1.2);
}

function standings() {
  const list = [{ name: 'You', me: true, progress: G.progress, time: G.finished ? G.finishTime : 0, id: 0 },
    ...G.rivals.map((r, i) => ({ name: r.name, progress: r.progress, time: r.finishTime, id: i + 1 }))];
  return list.sort((a, b) => (a.time && b.time) ? a.time - b.time : a.time ? -1 : b.time ? 1 : b.progress - a.progress);
}

function raceLogic(dt) {
  const tr = G.track, v = G.veh;
  const q = tr.query(v.pos.x, v.pos.z, 4);
  const onCourse = q && q.dist < 45;
  if (onCourse) {
    let ds = q.s - G.lastS;
    if (ds > tr.length / 2) ds -= tr.length;
    if (ds < -tr.length / 2) ds += tr.length;
    // large jumps mean a shortcut: they do not count
    if (Math.abs(ds) < 40) { G.progress += ds; G.lastS = q.s; }
    else if (G.mode === 'free') G.lastS = q.s;
  }
  if (G.mode === 'free') {
    for (const c of G.crystals) {
      if (c.got) continue;
      c.mesh.rotation.y += dt * 2;
      if (Math.hypot(c.mesh.position.x - v.pos.x, c.mesh.position.z - v.pos.z) < 2.6) {
        c.got = true; c.mesh.visible = false; G.got++; audio.chime();
        flash(G.got === 20 ? 'ALL CRYSTALS FOUND!' : `CRYSTAL ${G.got}/20`, 2);
        if (G.got === 20) audio.fanfare();
      }
    }
    return;
  }
  if (!G.started || G.finished) return;
  G.raceTime += dt;
  // eight checkpoints per lap
  const gate = tr.length / 8;
  while (G.progress >= (G.sector + 1) * gate) {
    G.sector++;
    if (G.sector % 8 === 0) {
      const lap = G.raceTime - G.lapStart; G.lapStart = G.raceTime; G.lapTimes.push(lap);
      const id = tr.def.id;
      if (!best[id] || lap < best[id]) { best[id] = lap; store.set('best', best); flash('NEW BEST LAP ' + fmt(lap), 2.5); }
      else flash('LAP ' + fmt(lap), 2.2);
      audio.chime();
      if (G.sector / 8 >= G.laps) { finishRace(); return; }
      if (G.sector / 8 === G.laps - 1) setTimeout(() => G.mode !== 'menu' && flash('FINAL LAP', 2), 2300);
    } else {
      const ahead = standings().findIndex(e => e.me) + 1;
      flash(`CHECKPOINT ${G.sector % 8}/7  ·  P${ahead}`, 1.3); audio.chime();
    }
  }
  for (const r of G.rivals) if (!r.finishTime && r.progress >= tr.length * G.laps) r.finishTime = G.raceTime;
  const forwardDot = Math.cos(v.h - tr.at(G.lastS).h);
  G.wrongT = forwardDot < -0.3 && v.speed > 5 && onCourse ? G.wrongT + dt : 0;
  if (G.wrongT > 1.2) flash('WRONG WAY', 0.2);
  G.stuckT = (v.speed < 1.2 && G.raceTime > 4) || !onCourse ? G.stuckT + dt : 0;
  if (G.stuckT > 3) flash(touchDevice ? 'STUCK? PAUSE AND RESTART, OR REVERSE' : 'PRESS R TO GET BACK ON THE ROAD', 0.3);
  if (touchDevice && G.stuckT > 6) resetCar();
}

function finishRace() {
  G.finished = true; G.finishTime = G.raceTime;
  bankDrift();
  audio.fanfare();
  const order = standings();
  const place = order.findIndex(e => e.me) + 1;
  flash(place === 1 ? 'STAGE WIN!' : `FINISHED P${place}`, 3);
  setTimeout(() => {
    if (G.mode === 'menu' || !G.finished) return;
    const pts = [10, 6, 4, 2];
    const table = $('resTable'); table.textContent = '';
    const row = (cells, me, tag = 'td') => {
      const tr = table.insertRow(); if (me) tr.className = 'me';
      for (const c of cells) { const el = document.createElement(tag); el.textContent = c; tr.append(el); }
    };
    const champ = G.champ;
    if (champ) order.forEach((e, i) => champ.points[e.id] += pts[i]);
    row(champ ? ['Pos', 'Driver', 'Time', 'Stage', 'Total'] : ['Pos', 'Driver', 'Time'], false, 'th');
    order.forEach((e, i) => {
      const cells = [i + 1, e.name, e.time ? fmt(e.time) : '+' + Math.max(0.1, (G.track.length * G.laps - e.progress) / 30).toFixed(1) + 's'];
      if (!e.time) cells[2] = fmt(G.finishTime + Math.max(0.1, (G.track.length * G.laps - e.progress) / 30));
      if (champ) cells.push('+' + pts[i], champ.points[e.id]);
      row(cells, e.me);
    });
    $('resTitle').textContent = place === 1 ? 'STAGE WIN' : `FINISHED P${place}`;
    let sub = `${G.track.def.name} · best lap ${fmt(Math.min(...G.lapTimes))} · drift score ${Math.round(G.drift.score).toLocaleString()}`;
    let next = 'Next stage';
    if (champ) {
      if (champ.stage === 2) {
        const mine = champ.points[0], rank = 1 + champ.points.filter((p, i) => i && p > mine).length;
        $('resTitle').textContent = rank === 1 ? '🏆 RALLY CHAMPION' : `CHAMPIONSHIP: P${rank}`;
        next = 'Finish';
      } else sub += ` · championship round ${champ.stage + 1} of 3`;
    }
    $('resSub').textContent = sub;
    $('nextBtn').textContent = next;
    show('results');
  }, 2600);
}

function bankDrift() {
  const d = G.drift;
  d.score += d.chain * d.mul; d.chain = 0; d.mul = 1;
}

function driftScoring(dt) {
  const v = G.veh, d = G.drift;
  if (G.finished) return;
  if (v.drifting) {
    d.chain += v.slip * v.speed * dt * 14; d.hold = 1.1;
    d.mul = 1 + Math.min(4, Math.floor(d.chain / 400));
  } else if (d.hold > 0) { d.hold -= dt; if (d.hold <= 0) bankDrift(); }
  $('drift').style.opacity = d.chain > 40 ? 1 : 0;
  $('driftVal').textContent = Math.round(d.chain).toLocaleString();
  $('driftMul').textContent = d.mul > 1 ? '×' + d.mul : '';
}

// ---------- contact between cars ----------
function carContacts() {
  const v = G.veh;
  for (const r of G.rivals) {
    const dx = v.pos.x - r.pos.x, dz = v.pos.z - r.pos.z, d = Math.hypot(dx, dz);
    if (d > 2.5 || d < 0.01) continue;
    const nx = dx / d, nz = dz / d, over = 2.5 - d;
    v.pos.x += nx * over * 0.7; v.pos.z += nz * over * 0.7;
    const vel = v.velocity, rvx = Math.sin(r.h) * r.v, rvz = Math.cos(r.h) * r.v;
    const rel = (vel.x - rvx) * nx + (vel.z - rvz) * nz;
    if (rel < 0) {
      v.setVelocity(vel.x - nx * rel * 0.7, vel.z - nz * rel * 0.7);
      v.impact = Math.max(v.impact, -rel * 0.8);
      r.v *= 0.96;
    }
    const p = G.track.at(r.s);
    r.push -= (nx * p.nx + nz * p.nz) * over * 4;
  }
}

// ---------- wheel effects ----------
const tmp = new THREE.Vector3();
function wheelEffects(dt, inp) {
  const v = G.veh, vel = v.velocity, f = v.forward, rx = -f.z, rz = f.x, sp = v.speed;
  v.car.wheels.forEach((w, i) => {
    tmp.set(w.x, 0, w.z).applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.h).add(v.pos);
    const g = G.track.ground(tmp.x, tmp.z); tmp.y = g.y;
    if (i >= 2) tracks.add(i - 2, tmp, rx, rz, !v.air && g.surf !== 'ice' && sp > 1);
    if (v.air || g.surf === 'ice' && !v.drifting) return;
    const rear = i >= 2;
    let rate = clamp((sp - 4) / 30, 0, 1) * (rear ? 46 : 12);
    if (rear && (v.drifting || (inp.throttle && sp < 9))) rate += 55;
    if (g.surf === 'deep' || g.surf === 'bank') rate += sp * 3;
    let n = rate * dt + Math.random();
    while (n-- >= 1) {
      tmp.x += (Math.random() - 0.5) * 0.3; tmp.z += (Math.random() - 0.5) * 0.3; tmp.y = g.y + 0.18;
      const back = 1.5 + Math.random() * 3.5 + (inp.throttle ? 2 : 0), side = (Math.random() - 0.5) * 3 + Math.sign(-w.x) * 0.6;
      const big = v.drifting || g.surf !== 'road';
      if (rear && (v.drifting || (inp.throttle && sp < 9)) && Math.random() < 0.3)
        smoke.emit(tmp, vel.x * 0.25 + (Math.random() - 0.5) * 1.6, 0.3 + Math.random() * 0.8, vel.z * 0.25 + (Math.random() - 0.5) * 1.6, 0.7 + Math.random() * 0.6, 0.5);
      spray.emit(tmp, vel.x * 0.4 - f.x * back + rx * side, 0.8 + Math.random() * (big ? 3 : 1.6), vel.z * 0.4 - f.z * back + rz * side,
        0.24 + Math.random() * 0.4, big ? 0.55 : 0.34);
    }
  });
}
function rivalEffects(dt) {
  for (const r of G.rivals) {
    if (!r.car.root.visible || r.v < 8 || r.pos.distanceToSquared(camera.position) > 8000) continue;
    if (Math.random() > dt * 60) continue;
    const f = tmp.set(Math.sin(r.h), 0, Math.cos(r.h)).clone();
    const s = Math.random() < 0.5 ? -0.8 : 0.8;
    spray.emit({ x: r.pos.x - f.x * 1.6 + f.z * s, y: r.pos.y + 0.2, z: r.pos.z - f.z * 1.6 - f.x * s }, f.x * r.v * 0.25, 1 + Math.random() * 2, f.z * r.v * 0.25, 0.4, 0.45);
  }
}

// ---------- HUD ----------
const mapCtx = $('map').getContext('2d'), dialCtx = $('dial').getContext('2d');
function drawMap() {
  const g = mapCtx, tr = G.track, sc = 82 / (tr.def.radius + 100), c = 90;
  g.clearRect(0, 0, 180, 180);
  const px = x => c + x * sc, py = z => c + z * sc;
  g.fillStyle = 'rgba(90,180,235,.4)'; g.beginPath(); g.arc(px(tr.lake.x), py(tr.lake.z), tr.lake.r * sc, 0, 7); g.fill();
  g.beginPath();
  for (let i = 0; i < tr.N; i += 8) { const p = tr.samples[i]; i ? g.lineTo(px(p.x), py(p.z)) : g.moveTo(px(p.x), py(p.z)); }
  g.closePath(); g.lineWidth = 5; g.strokeStyle = 'rgba(255,255,255,.8)'; g.stroke();
  const s = tr.at(0); g.fillStyle = '#ffd23f'; g.fillRect(px(s.x) - 4, py(s.z) - 4, 8, 8);
  const dot = (p, col, r) => { g.fillStyle = col; g.beginPath(); g.arc(px(p.x), py(p.z), r, 0, 7); g.fill(); };
  if (G.mode === 'free') for (const k of G.crystals) { if (!k.got) dot(k.mesh.position, '#63e6ff', 3); }
  else for (const r of G.rivals) dot(r.pos, '#ff8a3d', 4.5);
  const v = G.veh;
  g.save(); g.translate(px(v.pos.x), py(v.pos.z)); g.rotate(Math.atan2(Math.cos(v.h), Math.sin(v.h)));
  g.fillStyle = '#35e0ff'; g.strokeStyle = '#032033'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(9, 0); g.lineTo(-6, 6); g.lineTo(-3, 0); g.lineTo(-6, -6); g.closePath(); g.fill(); g.stroke(); g.restore();
}
function drawDial() {
  const g = dialCtx, v = G.veh, c = 130, a0 = Math.PI * 0.75, span = Math.PI * 1.5;
  g.clearRect(0, 0, 260, 260);
  g.fillStyle = 'rgba(4,12,26,.62)'; g.beginPath(); g.arc(c, c, 118, 0, 7); g.fill();
  g.lineWidth = 12;
  g.strokeStyle = 'rgba(150,190,240,.18)'; g.beginPath(); g.arc(c, c, 104, a0, a0 + span); g.stroke();
  g.strokeStyle = v.rpm > 0.86 ? '#ff4d2e' : '#4fd8ff'; g.beginPath(); g.arc(c, c, 104, a0, a0 + span * clamp(v.rpm, 0, 1)); g.stroke();
  g.lineWidth = 2; g.strokeStyle = 'rgba(230,242,255,.7)'; g.fillStyle = '#cfe4ff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '600 15px "Barlow Condensed", Arial';
  for (let i = 0; i <= 8; i++) {
    const a = a0 + span * i / 8;
    g.beginPath(); g.moveTo(c + Math.cos(a) * 90, c + Math.sin(a) * 90); g.lineTo(c + Math.cos(a) * 82, c + Math.sin(a) * 82); g.stroke();
    g.fillText(i, c + Math.cos(a) * 68, c + Math.sin(a) * 68);
  }
  const mph = settings.units === 'mph';
  g.fillStyle = '#fff'; g.font = 'italic 900 58px "Barlow Condensed", Arial';
  g.fillText(Math.round(v.speed * (mph ? 2.237 : 3.6)), c, c + 6);
  g.font = '600 15px "Barlow Condensed", Arial'; g.fillStyle = '#9fc4ee'; g.fillText(mph ? 'MPH' : 'KM/H', c, c + 40);
  g.fillStyle = '#ffd23f'; g.font = 'italic 900 40px "Barlow Condensed", Arial';
  g.fillText(v.gear < 0 ? 'R' : v.speed < 0.5 ? 'N' : v.gear, c, c + 84);
}

// Co-driver pace notes read from the curvature ahead.
let lastNote = '';
function paceNote() {
  const note = $('note');
  if (G.mode === 'free' || !G.started || G.finished) { note.style.opacity = 0; return; }
  const tr = G.track, v = G.veh;
  let text = '', icon = '';
  const look = 25 + v.speed * 1.5;
  for (let d = 12; d < look; d += 6) {
    const k = tr.at(G.lastS + d).k;
    if (Math.abs(k) > 0.0075) {
      let peak = Math.abs(k);
      for (let e = d; e < d + 40; e += 5) peak = Math.max(peak, Math.abs(tr.at(G.lastS + e).k));
      const grade = peak > 0.02 ? 'HAIRPIN' : peak > 0.015 ? 'SHARP' : peak > 0.011 ? 'MEDIUM' : 'EASY';
      text = `${grade} ${k > 0 ? 'LEFT' : 'RIGHT'}`; icon = k > 0 ? '↰' : '↱';
      break;
    }
  }
  if (tr.isIce(G.lastS + look * 0.6)) { text = text ? text + ' · ICE' : 'CAUTION: ICE'; icon ||= '❄'; }
  note.style.opacity = text ? 1 : 0;
  if (text) { $('noteText').textContent = text; $('noteIcon').textContent = icon; }
  if (text && text !== lastNote && settings.voice && window.speechSynthesis) {
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text.replace('·', ',')); u.rate = 1.25; u.volume = settings.volume; speechSynthesis.speak(u); } catch { /* voice unavailable */ }
  }
  lastNote = text;
}

function updateHud() {
  const free = G.mode === 'free';
  $('posLabel').textContent = free ? 'CRYSTALS' : 'POSITION';
  $('posVal').textContent = free ? `${G.got}/20` : `${standings().findIndex(e => e.me) + 1}/${G.rivals.length + 1}`;
  $('lapVal').textContent = free ? G.track.def.name.toUpperCase() : `LAP ${clamp(Math.floor(G.sector / 8) + 1, 1, G.laps)}/${G.laps}`;
  $('timeVal').textContent = free ? Math.round(G.drift.score).toLocaleString() : fmt(G.raceTime);
  const b = best[G.track.def.id];
  $('bestVal').textContent = free ? 'DRIFT SCORE' : b ? 'BEST LAP ' + fmt(b) : 'SET A BEST LAP';
  drawMap(); drawDial(); paceNote();
  if (G.t > msgUntil) $('msg').style.opacity = 0;
}

// ---------- loop ----------
const timer = new THREE.Timer();
let acc = 0, lastCount = 0, perf = { n: 0, t: 0 };
const STEP = 1 / 120;

function frame(now) {
  timer.update(now);
  const raw = timer.getDelta();
  const dt = Math.min(raw, 0.066);
  const inp = readInput();
  if (!G.paused) {
    G.t += dt;
    if (G.mode === 'menu') {
      if (current === 'garage') { G.veh.sync(dt, G.track); garageCamera(dt); }
      else if (G.demo) {
        G.demo.update(dt, G.track);
        G.demo.h = G.demo.h + G.demo.drift * 0.5;
        G.player.root.rotation.y = G.demo.h;
        menuCamera(dt);
        const d = G.demo, f = { x: Math.sin(d.h), z: Math.cos(d.h) };
        for (let i = 0; i < 2; i++) {
          const s = i ? -0.85 : 0.85;
          const p = { x: d.pos.x - f.x * 1.6 + f.z * s, y: d.pos.y + 0.2, z: d.pos.z - f.z * 1.6 - f.x * s };
          spray.emit(p, f.x * d.v * 0.2 + (Math.random() - 0.5) * 3, 0.8 + Math.random() * 2.6, f.z * d.v * 0.2 + (Math.random() - 0.5) * 3, 0.3 + Math.random() * 0.4, 0.5);
          tracks.add(i, p, f.z, -f.x, true);
        }
      }
    } else {
      if (!G.started) {
        G.countdown -= dt;
        const n = Math.ceil(G.countdown - 0.999);
        if (n !== lastCount && G.countdown < 3.99) {
          lastCount = n;
          if (n >= 1 && n <= 3) { $('count').innerHTML = `<span>${n}</span>`; audio.beep(false); }
        }
        if (G.countdown <= 1) { G.started = true; $('count').innerHTML = '<span style="color:#63e6ff">GO!</span>'; audio.beep(true); setTimeout(() => $('count').textContent = '', 1000); }
      }
      const drive = !G.started ? { throttle: 0, brake: 0, steer: inp.steer, hand: true } : G.finished ? { throttle: 0, brake: G.veh.vf > 2 ? 0.5 : 0, steer: 0, hand: false } : inp;
      G.veh.handbrake = drive.hand && G.started;
      acc = Math.min(acc + dt, 0.1);
      while (acc >= STEP) {
        if (G.started) G.veh.step(STEP, drive, G.track, G.world, settings.assist);
        acc -= STEP;
      }
      if (!G.started) G.veh.rpm = damp(G.veh.rpm, 0.15 + inp.throttle * 0.7, 6, dt);
      if (G.mode !== 'free') {
        for (const r of G.rivals) r.update(dt, G.track, G.progress, G.started);
        // skill is scaled by the difficulty setting
        for (let i = 0; i < G.rivals.length; i++) G.rivals[i].skill = RIVALS[i][1] * settings.diff;
        carContacts();
      }
      let restore = G.veh.interpolate(acc / STEP);
      G.veh.sync(dt, G.track);
      restore();
      if (G.veh.impact > 2.5) {
        audio.crash(G.veh.impact);
        G.shake = Math.min(0.7, G.veh.impact * 0.045);
        post.grade.uniforms.flash.value = Math.min(0.12, G.veh.impact * 0.006);
      }
      G.veh.impact = 0;
      G.shake *= Math.exp(-5 * dt);
      post.grade.uniforms.flash.value *= Math.exp(-9 * dt);
      G.player.tailMat.emissiveIntensity = inp.brake || inp.hand ? 3.2 : G.track.def.sky.night ? 1.3 : 0.6;
      raceLogic(dt);
      driftScoring(dt);
      wheelEffects(dt, inp);
      rivalEffects(dt);
      restore = G.veh.interpolate(acc / STEP);
      chaseCamera(dt);
      restore();
      updateHud();
    }
    spray.update(dt); smoke.update(dt);
  }
  const focus = G.mode === 'menu' ? (current === 'garage' ? G.veh.pos : G.demo?.pos ?? G.veh.pos) : G.veh.pos;
  G.world.update(G.t, dt, focus, camera);
  const bufH = renderer.domElement.height;
  snowfall.update(G.t, camera, bufH * 0.9);
  spray.mat.uniforms.scale.value = bufH * 0.9;
  smoke.mat.uniforms.scale.value = bufH * 0.9;
  post.grade.uniforms.blur.value = settings.blur && G.mode !== 'menu' && !G.paused ? clamp((G.veh.speed - 18) / 30, 0, 1) : 0;
  audio.update(G.veh, inp.throttle, G.mode !== 'menu' && !G.paused && !G.finished);
  const cine = settings.quality > 1;
  post.lens.enabled = cine;
  if (cine) {
    post.lens.dt = dt; post.lens.motion = settings.blur && G.mode !== 'menu' && !G.paused;
    if (post.lens.motion) post.grade.uniforms.blur.value = 0;
    post.lens.uniforms.subject.value.copy(focus).y += 0.7;
    post.lens.uniforms.focus.value = clamp(camera.position.distanceTo(focus), 2, 30);
    probe.update(renderer, scene, [G.world.mirror, snowfall.points, spray.points, smoke.points]);
  }
  cascades?.update(camera);
  post.render();

  // Hold the frame rate by adjusting resolution. The chosen quality setting is never changed.
  if (!G.paused && G.mode !== 'menu' && raw < 0.5) {
    perf.n++; perf.t += raw;
    if (perf.t > 2.5) {
      const avg = perf.t / perf.n;
      const next = avg > 1 / 45 ? Math.max(0.65, dyn - 0.1) : avg < 1 / 57 ? Math.min(1, dyn + 0.05) : dyn;
      if (next !== dyn) { dyn = next; resize(); }
      perf = { n: 0, t: 0 };
    }
  }
}

// ---------- boot ----------
function boot() {
  try {
    applySettings();
    loadStage(0);
    setupMenuScene();
    $('loading').hidden = true;
    show('menu');
    renderer.setAnimationLoop(frame);
    window.__dh = { G, settings, garage, keys, startGame, action, toMenu };
  } catch (e) {
    console.error(e);
    $('loadText').textContent = 'Could not start: ' + e.message + '. Reload, or try a browser with WebGL 2.';
  }
}
$('loadText').textContent = 'Carving the mountain pass…';
setTimeout(boot, 60);
