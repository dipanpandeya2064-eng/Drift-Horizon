// Draw-call reduction: bake all meshes under `root` that share a material into one mesh.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function mergeStatic(root, skip = new Set()) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert(), groups = new Map(), used = [];
  const walk = o => {
    if (skip.has(o)) return;
    if (o.isMesh && !o.isInstancedMesh && !Array.isArray(o.material)) {
      let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      g.clearGroups();
      g.applyMatrix4(inverse.clone().multiply(o.matrixWorld));
      const key = o.material.uuid;
      if (!groups.has(key)) groups.set(key, { material: o.material, list: [], cast: false, receive: false });
      const e = groups.get(key);
      e.list.push(g); e.cast ||= o.castShadow; e.receive ||= o.receiveShadow;
      used.push(o);
    }
    o.children.forEach(walk);
  };
  root.children.forEach(walk);
  used.forEach(o => { o.geometry.dispose(); o.removeFromParent(); });
  for (const e of groups.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(e.list), e.material);
    mesh.castShadow = e.cast; mesh.receiveShadow = e.receive;
    root.add(mesh);
    e.list.forEach(g => g.dispose());
  }
}
