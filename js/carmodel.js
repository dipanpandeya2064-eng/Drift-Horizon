// Swaps the code-built player car for a detailed GLB. The built car stays if loading fails.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const cache = new Map();
const load = url => {
  if (!cache.has(url)) cache.set(url, new GLTFLoader().loadAsync(url).catch(e => { cache.delete(url); throw e; }));
  return cache.get(url);
};

// A model with unknown part names: fit it to the physics car by its bounds. Its wheels stay still.
function fitStatic(car, model, old, turn) {
  const rig = new THREE.Group(); rig.add(model);
  const size = () => new THREE.Box3().setFromObject(rig).getSize(new THREE.Vector3());
  model.updateMatrixWorld(true);
  const s = size();
  rig.rotation.y = (s.x > s.z ? Math.PI / 2 : 0) + turn * Math.PI / 180;
  rig.updateMatrixWorld(true);
  rig.scale.setScalar(car.spec.len / Math.max(size().z, 1e-3));
  rig.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(rig), mid = box.getCenter(new THREE.Vector3());
  rig.position.set(-mid.x, -box.min.y, -mid.z);
  old.forEach(o => o.visible = false);
  car.wheels.forEach(o => o.pivot.visible = false);
  car.body.add(rig);
  car.root.add(blob(car.spec));
}

function blob(spec) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 8, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,.7)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(spec.width * 1.35, spec.len * 1.15),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.04;
  return m;
}

// `old` lists the built car's parts, captured before headlights were added.
export async function upgradeCar(car, paint, old, url = 'assets/car-concept.glb', turn = 0) {
  const gltf = await load(url);
  if (!car.root.parent) return; // car was replaced while loading
  const model = gltf.scene.clone(true), mats = new Map();
  model.traverse(o => {
    if (!o.isMesh) return;
    o.geometry = o.geometry.clone();
    let m = mats.get(o.material);
    if (!m) {
      m = o.material.clone(); mats.set(o.material, m);
      for (const k in m) if (m[k]?.isTexture) m[k] = m[k].clone();
      if (/^Paint 1/.test(m.name)) { m.color.set(paint); m.map = null; }
      if (m.transmission) { m.transmission = 0; m.transparent = true; m.opacity = 0.35; }
      if (m.name === 'Brakelight') { m.emissive.set(0xff1020); car.tailMat = m; }
    }
    o.material = m;
    o.castShadow = !m.transparent && /^Body/.test(o.name); o.receiveShadow = true;
  });
  const find = re => { const a = []; model.traverse(o => { if (re.test(o.name)) a.push(o); }); return a; };
  find(/^(License|Engine|InteriorPedal|InteriorFloor)/i).forEach(o => o.visible = false);
  const names = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR'];
  const nodes = names.map(n => model.getObjectByName(n));
  if (nodes.some(n => !n)) {
    model.traverse(o => { if (o.isMesh) o.castShadow = !o.material.transparent; });
    return fitStatic(car, model, old, turn);
  }
  const centre = o => new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());

  // Turn the nose to +Z, match the physics wheelbase and stand the tyres on the ground.
  model.updateMatrixWorld(true);
  const w = nodes.map(centre);
  const axis = w[0].clone().add(w[1]).sub(w[2]).sub(w[3]).multiplyScalar(0.5);
  const rig = new THREE.Group(); rig.add(model);
  rig.rotation.y = -Math.atan2(axis.x, axis.z);
  rig.scale.setScalar(car.spec.wheelbase / Math.hypot(axis.x, axis.z));
  rig.updateMatrixWorld(true);
  const mid = nodes.map(centre).reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(0.25);
  rig.position.set(-mid.x, -new THREE.Box3().setFromObject(rig).min.y, -mid.z);
  rig.updateMatrixWorld(true);

  // The model's front wheels are saved steered. Find that angle from the brake disc and straighten them, or they wobble when spun.
  const straighten = node => {
    const disc = node.getObjectByName(node.name + 'BrakeDisc'), pts = [], v = new THREE.Vector3();
    disc?.traverse(o => { const a = o.isMesh && o.geometry.attributes.position; for (let i = 0; a && i < a.count; i += 3) pts.push(v.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).clone()); });
    let best = 0, width = Infinity;
    for (let d = -45; d <= 45 && pts.length; d += 0.5) {
      const c = Math.cos(d * Math.PI / 180), s = Math.sin(d * Math.PI / 180);
      let lo = Infinity, hi = -Infinity;
      for (const p of pts) { const x = p.x * c + p.z * s; lo = Math.min(lo, x); hi = Math.max(hi, x); }
      if (hi - lo < width) { width = hi - lo; best = d * Math.PI / 180; }
    }
    return best;
  };
  const wheels = nodes.map(node => {
    const yaw = straighten(node);
    const p = centre(node), radius = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3()).y / 2;
    const pivot = new THREE.Group(), spin = new THREE.Group();
    pivot.position.copy(p); pivot.add(spin); pivot.updateMatrixWorld(true);
    const fix = new THREE.Group(), pad = new THREE.Group();
    spin.add(fix); pivot.add(pad); pivot.updateMatrixWorld(true);
    fix.attach(node); fix.rotation.y = pad.rotation.y = yaw; pivot.updateMatrixWorld(true);
    const pads = []; node.traverse(o => { if (/BrakePad/.test(o.name)) pads.push(o); });
    pads.forEach(o => { pad.rotation.y = 0; pad.updateMatrixWorld(true); pad.attach(o); pad.rotation.y = yaw; }); // calipers steer but do not spin
    return { pivot, spin, front: p.z > 0, x: p.x, z: p.z, baseY: p.y, radius };
  });
  // Physics expects front-left (+x), front-right, rear-left, rear-right.
  wheels.sort((a, b) => (b.front - a.front) || (b.x - a.x));

  old.forEach(o => o.visible = false);
  car.wheels.forEach(o => o.pivot.visible = false);
  car.body.add(rig);
  wheels.forEach(o => car.root.add(o.pivot));
  car.wheels.splice(0, car.wheels.length, ...wheels);
  car.wheelR = wheels[0].radius;
  car.root.add(blob(car.spec));
}
