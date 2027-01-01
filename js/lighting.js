// Cinematic tier: four sun shadow cascades, and a live probe on the player car for reflections and bounced light.
import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';

export class Cascades {
  constructor(scene, camera, world, sky) {
    this.scene = scene; this.done = new WeakSet(); this.key = '';
    this.csm = new CSM({
      camera, parent: scene, cascades: 4, maxFar: 220, mode: 'practical', shadowMapSize: 1536, lightMargin: 120,
      lightDirection: world.sunDir.clone().negate(), lightIntensity: sky.sunI, shadowBias: -0.00012
    });
    this.csm.fade = true;
    for (const l of this.csm.lights) { l.color.set(sky.sun); l.shadow.normalBias = 0.05; }
    world.sun.visible = false; world.sun.castShadow = false;
    this.apply();
  }
  // Every lit material must join the cascades, including ones added later.
  apply() {
    this.scene.traverse(o => {
      for (const m of [o.material].flat()) {
        if (!m?.isMeshStandardMaterial && !m?.isMeshLambertMaterial && !m?.isMeshPhongMaterial) continue;
        if (this.done.has(m)) continue;
        this.done.add(m);
        const own = m.onBeforeCompile, key = m.customProgramCacheKey();
        this.csm.setupMaterial(m);
        const cascade = m.onBeforeCompile;
        m.onBeforeCompile = (s, r) => { own.call(m, s, r); cascade.call(m, s, r); };
        m.customProgramCacheKey = () => 'csm' + key;
        m.needsUpdate = true;
      }
    });
  }
  update(camera) {
    const key = camera.fov.toFixed(0) + '|' + camera.aspect.toFixed(2);
    if (key !== this.key) { this.key = key; this.csm.updateFrustums(); }
    camera.updateMatrixWorld();
    this.csm.update();
  }
  dispose() { this.csm.remove(); this.csm.dispose(); }
}

export class CarProbe {
  constructor() {
    this.target = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType });
    this.camera = new THREE.CubeCamera(0.5, 900, this.target);
    this.face = 0; this.car = null; this.materials = [];
  }
  attach(car) {
    this.car = car; this.materials = []; this.ready = false; this.face = 0;
    car.root.traverse(o => { for (const m of [o.material].flat()) if (m?.isMeshStandardMaterial && !this.materials.includes(m)) this.materials.push(m); });
  }
  // One cube face per frame; the map is handed to the car once all six exist.
  update(renderer, scene, hidden) {
    if (!this.car) return;
    const rig = this.camera;
    rig.position.copy(this.car.root.position); rig.position.y += 1.1;
    rig.updateMatrixWorld();
    if (rig.coordinateSystem !== renderer.coordinateSystem) { rig.coordinateSystem = renderer.coordinateSystem; rig.updateCoordinateSystem(); }
    const objects = [this.car.root, ...hidden], was = objects.map(o => o.visible);
    objects.forEach(o => o.visible = false);
    const target = renderer.getRenderTarget(), auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target, this.face);
    renderer.render(scene, rig.children[this.face]);
    renderer.setRenderTarget(target);
    renderer.shadowMap.autoUpdate = auto;
    objects.forEach((o, i) => o.visible = was[i]);
    if (++this.face === 6) {
      this.face = 0;
      this.target.texture.needsPMREMUpdate = true;
      if (!this.ready) {
        this.ready = true;
        for (const m of this.materials) { m.envMap = this.target.texture; m.envMapIntensity = Math.max(m.envMapIntensity, 1); m.needsUpdate = true; }
      }
    }
  }
  detach() {
    for (const m of this.materials) { m.envMap = null; m.needsUpdate = true; }
    this.car = null; this.materials = [];
  }
}
