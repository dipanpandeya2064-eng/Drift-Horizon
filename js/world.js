// Builds the whole stage: sky, terrain, road, forests, mountains, lake, village and props.
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { surface, groundMaterial } from './ground.js';
import { mergeStatic } from './merge.js';
import { HALF_W, BANK_POINTS, bankProfile } from './track.js';
import { rng, fbm, noise, smooth, lerp, clamp, canvasTex, pixelTex, normalTex } from './util.js';

let TEX = null;
function textures() {
  if (TEX) return TEX;
  const snowN = normalTex(256, (u, v) => fbm(u * 8, v * 8, 5, 8) + 0.25 * noise(u * 90, v * 90, 90), 3.2, [1, 1]);
  const ice = canvasTex(512, 512, (g, w) => {
    g.fillStyle = '#7fa9c4'; g.fillRect(0, 0, w, w);
    const R = rng(5);
    for (let i = 0; i < 220; i++) {
      g.fillStyle = `rgba(${R() < 0.5 ? '230,245,255' : '40,80,115'},${0.05 + R() * 0.08})`;
      g.beginPath(); g.ellipse(R() * w, R() * w, 8 + R() * 60, 6 + R() * 40, R() * 3, 0, 7); g.fill();
    }
    g.strokeStyle = 'rgba(235,248,255,.55)';
    for (let i = 0; i < 60; i++) {
      let x = R() * w, y = R() * w, a = R() * 7;
      g.lineWidth = 0.5 + R() * 1.2; g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 9; k++) { a += (R() - 0.5) * 1.1; x += Math.cos(a) * 14; y += Math.sin(a) * 14; g.lineTo(x, y); }
      g.stroke();
    }
  }, { repeat: [1, 1] });
  const branch = canvasTex(256, 256, (g) => {
    const R = rng(3);
    g.lineCap = 'round';
    const needle = (x, y, a, l, col) => { g.strokeStyle = col; g.lineWidth = 2.4; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); };
    g.strokeStyle = '#2e2118'; g.lineWidth = 7; g.beginPath(); g.moveTo(0, 128); g.lineTo(235, 128); g.stroke();
    for (let i = 0; i < 1500; i++) {
      const t = R(), x = t * 232, spread = (1 - t * 0.85) * 92 * Math.min(1, t * 5 + 0.25);
      const side = R() < 0.5 ? -1 : 1, off = R() * spread, y = 128 + side * off;
      needle(x, y, side * (0.5 + R() * 0.7), 12 + R() * 16, `hsl(${150 + R() * 25},${28 + R() * 22}%,${11 + R() * 17}%)`);
    }
    // snow resting on top of the bough
    for (let i = 0; i < 520; i++) {
      const t = R(), x = 8 + t * 215, spread = (1 - t * 0.85) * 46;
      g.fillStyle = `rgba(${225 + R() * 30 | 0},${235 + R() * 20 | 0},255,${0.55 + R() * 0.45})`;
      g.beginPath(); g.ellipse(x, 128 + (R() - 0.5) * spread * 1.5, 3 + R() * 9, 2 + R() * 5, 0, 0, 7); g.fill();
    }
  }, { aniso: 4 });
  const wood = canvasTex(256, 256, (g, w) => {
    const R = rng(8);
    for (let i = 0; i < 8; i++) {
      const gr = g.createLinearGradient(0, i * 32, 0, i * 32 + 32);
      gr.addColorStop(0, '#2a180d'); gr.addColorStop(0.45, '#7a4d2b'); gr.addColorStop(1, '#2a180d');
      g.fillStyle = gr; g.fillRect(0, i * 32, w, 32);
      for (let k = 0; k < 40; k++) { g.fillStyle = 'rgba(20,10,4,.35)'; g.fillRect(R() * w, i * 32 + R() * 30, 6 + R() * 36, 1.2); }
    }
  }, { repeat: [1, 1] });
  const rockN = normalTex(256, (u, v) => fbm(u * 10, v * 10, 5, 10), 9, [2, 2]);
  return TEX = { snowN, ice, branch, wood, rockN };
}

// Planar mirror for the lake: rippled open water in the middle, frosted ice toward the shore.
const WaterShader = {
  name: 'LakeMirror',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    iceAmt: { value: 1 }, time: { value: 0 }, tIce: { value: null }, tWave: { value: null }, centre: { value: new THREE.Vector2() },
    radius: { value: 100 }, deep: { value: new THREE.Color() }, sunC: { value: new THREE.Color() },
    sunD: { value: new THREE.Vector3() }, fogC: { value: new THREE.Color() }, fogD: { value: 0 }
  },
  vertexShader: `
    uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW;
    void main(){ vUv = textureMatrix * vec4(position, 1.); vW = (modelMatrix * vec4(position, 1.)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse, tIce, tWave; uniform float time, radius, fogD, iceAmt; uniform vec2 centre;
    uniform vec3 color, deep, sunC, sunD, fogC; varying vec4 vUv; varying vec3 vW;
    void main(){
      vec2 p = vW.xz;
      vec3 w1 = texture2D(tWave, p / 17. + time * vec2(.018, .007)).xyz * 2. - 1.;
      vec3 w2 = texture2D(tWave, p / 6.3 - time * vec2(.011, .023)).xyz * 2. - 1.;
      vec3 w3 = texture2D(tWave, p / 2.1 + time * vec2(.05, -.031)).xyz * 2. - 1.;
      vec2 slope = w1.xy + w2.xy * .6 + w3.xy * .35 * (1. - smoothstep(30., 120., length(cameraPosition - vW)));
      vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
      float frozen = smoothstep(.62, .95, length(p - centre) / radius + (texture2D(tIce, p / 90.).r - .45) * .5);
      frozen *= iceAmt;
      vec2 bend = slope * mix(.05, .004, frozen) * clamp(40. / dist, .25, 1.);
      vec4 uv = vUv; uv.xy += bend * uv.w;
      vec3 mirror = texture2DProj(tDiffuse, uv).rgb;
      vec3 N = normalize(vec3(slope.x * .3, 1., slope.y * .3));
      float fres = .18 + .82 * pow(1. - max(dot(V, N), 0.), 3.);
      vec3 water = mix(deep, mirror, clamp(fres + .2, 0., .97));
      water += sunC * pow(max(dot(reflect(-V, N), sunD), 0.), 380.) * 2.5;
      vec3 ice = texture2D(tIce, p / 30.).rgb;
      vec3 sheet = mix(ice * (.35 + .65 * length(deep + fogC) * .6), mirror, clamp(fres * .6, 0., .6));
      vec3 col = mix(water, sheet, frozen);
      float foam = frozen * (1. - frozen) * 4. * smoothstep(.1, .5, slope.x + slope.y + texture2D(tIce, p / 9.).r - .4);
      col = mix(col, vec3(.75, .82, .9) * (.25 + length(fogC) * .45), foam * .6);
      col = mix(col, fogC, 1. - exp(-fogD * fogD * dist * dist));
      gl_FragColor = vec4(col, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
};

export function makeSkyMaterial(sky) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: new THREE.Color(sky.top) }, hor: { value: new THREE.Color(sky.horizon) },
      sunC: { value: new THREE.Color(sky.sun) }, sunD: { value: new THREE.Vector3(...sky.sunDir).normalize() },
      cloud: { value: sky.cloud }, night: { value: sky.night }, time: { value: 0 }
    },
    vertexShader: `varying vec3 vD; void main(){ vD=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `
      uniform vec3 top,hor,sunC,sunD; uniform float cloud,night,time; varying vec3 vD;
      float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      float fb(vec2 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*n(p); p*=2.03; a*=.5; } return s; }
      void main(){
        vec3 d=normalize(vD); float up=max(d.y,0.);
        vec3 col=mix(hor,top,pow(up,.55));
        float sd=max(dot(d,sunD),0.);
        col+=sunC*(pow(sd,900.)*(night>.5?2.:6.)+pow(sd,14.)*.28*(1.-night*.8));
        vec2 uv=d.xz/(up+.16);
        float c=smoothstep(.48,.82,fb(uv*1.6+time*.006))*smoothstep(.02,.2,d.y)*cloud;
        col=mix(col,mix(hor*1.12,sunC,.45*pow(sd,3.)+.12),c);
        if(night>.5){
          vec3 g=floor(d*260.); float st=step(.9972,fract(sin(dot(g,vec3(12.9,78.2,37.7)))*43758.5));
          col+=st*up*(.6+.4*sin(time*2.+g.x));
          float a=atan(d.x,d.z);
          for(int i=0;i<3;i++){
            float fi=float(i);
            float base=.2+fi*.11+.07*sin(a*3.+time*.07+fi*2.)+.05*n(vec2(a*4.+fi*7.,time*.05));
            float band=smoothstep(base-.015,base+.02,d.y)*exp(-max(d.y-base,0.)*9.);
            float rays=.35+.65*n(vec2(a*38.+fi*11.+time*.25,time*.12));
            float m=smoothstep(.3,.75,fb(vec2(a*2.+fi*3.,time*.03)));
            col+=mix(vec3(.05,.95,.5),vec3(.35,.25,.9),clamp((d.y-base)*5.,0.,1.))*band*rays*m*1.15;
          }
        }
        gl_FragColor=vec4(col,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}

function ribbon(track, offsets, heights, uvU, vScale, colorFn, uvScaleU = 1) {
  const S = track.samples, N = track.N, M = offsets.length;
  const pos = [], uv = [], col = [], idx = [];
  const vTotal = Math.round(track.length / vScale);
  for (let i = 0; i <= N; i++) {
    const p = S[i % N];
    const s = i === N ? track.length : p.s;
    for (let j = 0; j < M; j++) {
      const o = offsets[j];
      pos.push(p.x + p.nx * o, p.y + heights(j, i % N, o), p.z + p.nz * o);
      uv.push(uvU[j] * uvScaleU, s / track.length * vTotal);
      if (colorFn) col.push(...colorFn(i % N, j));
    }
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < M - 1; j++) {
    const a = i * M + j, b = a + 1, c = a + M, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (colorFn) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function pineGeometry(seed) {
  const R = rng(seed), H = 9, tiers = 10;
  const pos = [], uv = [], nor = [], idx = [];
  for (let t = 0; t < tiers; t++) {
    const f = t / (tiers - 1);
    const y = 1.3 + f * (H - 1.9) + (R() - 0.5) * 0.45, len = lerp(3.1, 0.55, f) * (0.75 + R() * 0.5);
    const n = f > 0.7 ? 5 : 7;
    const off = R() * 6.28;
    for (let b = 0; b < n; b++) {
      const a = off + b / n * 6.283 + R() * 0.35;
      const l = len * (0.82 + R() * 0.35), w = l * 0.52;
      const c = Math.cos(a), s = Math.sin(a), droop = l * (0.3 + R() * 0.18);
      const base = pos.length / 3;
      // two segments so the bough curves downward
      for (const [t2, dy] of [[0, 0.25], [0.55, -droop * 0.35], [1, -droop]]) {
        for (const side of [-1, 1]) {
          pos.push(c * l * t2 - s * w * side, y + dy + 0.2 - Math.abs(side) * 0.18 * t2, s * l * t2 + c * w * side);
          uv.push(t2, side < 0 ? 0 : 1);
          nor.push(c * 0.45, 0.85, s * 0.45);
        }
      }
      for (let k = 0; k < 2; k++) {
        const o = base + k * 2;
        idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      }
    }
  }
  // crown
  for (let k = 0; k < 3; k++) {
    const a = k * 1.047, c = Math.cos(a) * 0.62, s = Math.sin(a) * 0.62, base = pos.length / 3;
    pos.push(-c, H - 1.4, -s, c, H - 1.4, s, -c, H + 0.7, -s, c, H + 0.7, s);
    uv.push(0, 0, 0, 1, 1, 0, 1, 1);
    for (let i = 0; i < 4; i++) nor.push(0, 1, 0);
    idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  for (let i = 0; i < 3; i++) { // upright cards hide the bare trunk
    const a = i * Math.PI / 3, c = Math.cos(a), sn = Math.sin(a), base = pos.length / 3;
    for (const [u, y, w] of [[0, 1.6, 1.5], [1, H + 0.4, 0.05]]) for (const side of [-1, 1]) {
      pos.push(c * w * side, y, sn * w * side); uv.push(u, side < 0 ? 0 : 1); nor.push(-sn * 0.5, 0.85, c * 0.5);
    }
    idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function rockGeometry(seed, snowy = true) {
  const ico = new THREE.IcosahedronGeometry(1, 3);
  ico.deleteAttribute('uv'); ico.deleteAttribute('normal');
  const g = mergeVertices(ico);
  const p = g.attributes.position, col = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.6 + 0.7 * fbm(x * 1.7 + seed, (y + z) * 1.7, 4) + 0.16 * Math.abs(fbm(x * 6 + z * 2, y * 6 - z * 3, 3) - 0.45);
    p.setXYZ(i, x * k, y * k * 0.7, z * k);
  }
  g.computeVertexNormals();
  const n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    const s = snowy ? smooth(0.2, 0.55, n.getY(i)) : 0;
    const v = 0.09 + 0.08 * noise(p.getX(i) * 5, p.getZ(i) * 5);
    col.push(lerp(v, 0.82, s), lerp(v * 1.04, 0.86, s), lerp(v * 1.14, 0.93, s));
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const uv = [];
  for (let i = 0; i < p.count; i++) uv.push(p.getX(i) + p.getY(i) * 0.5, p.getZ(i) + p.getY(i) * 0.5);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

function signTexture(draw) { return canvasTex(256, 256, draw); }

export class World {
  constructor(scene, renderer, track, quality) {
    this.scene = scene; this.track = track; this.quality = quality;
    this.group = new THREE.Group(); scene.add(this.group);
    this.colliders = new Map(); this.rails = []; this.smoke = []; this.flags = [];
    this.R = rng(track.def.seed * 97);
    const T = textures(), sky = track.def.sky;

    this.skyMat = makeSkyMaterial(sky);
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3800, 48, 24), this.skyMat);
    this.sky.frustumCulled = false; this.sky.renderOrder = -1;
    this.group.add(this.sky);
    // environment reflections come from the same sky
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.skyMat));
    const floor = new THREE.Mesh(new THREE.CircleGeometry(90, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(sky.hemiGround).lerp(new THREE.Color(0xffffff), sky.night ? 0 : 0.35) }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -6; envScene.add(floor);
    const pm = new THREE.PMREMGenerator(renderer);
    this.env = pm.fromScene(envScene, 0.02); pm.dispose();
    scene.environment = this.env.texture;
    scene.environmentIntensity = sky.night ? 0.55 : 0.6;
    scene.fog = new THREE.FogExp2(sky.fog, sky.fogD);

    this.sunDir = new THREE.Vector3(...sky.sunDir).normalize();
    this.sun = new THREE.DirectionalLight(sky.sun, sky.sunI);
    this.sun.castShadow = quality > 0;
    const ms = quality > 1 ? 2048 : 1024;
    this.sun.shadow.mapSize.set(ms, ms);
    const c = this.sun.shadow.camera;
    c.left = c.bottom = -42; c.right = c.top = 42; c.near = 10; c.far = 320;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.05;
    this.group.add(this.sun, this.sun.target);
    this.group.add(new THREE.HemisphereLight(sky.hemiSky, sky.hemiGround, sky.hemiI));

    const off = track.offroad, res = quality > 0 ? 1024 : 512;
    this.snowMat = groundMaterial(surface(off ? 'land' : 'snow', res), { color: off ? 0xffffff : 0xdce5f4, roughness: off ? 0.95 : 0.78, sparkle: off ? 0 : sky.night ? 0.8 : 1.8 });
    this.snowMat.vertexColors = true;
    this.roadMat = groundMaterial(surface(off ? 'gravelRoad' : 'snowRoad', res), { color: off ? 0xf2e8de : 0xd4deee, roughness: off ? 0.95 : 0.62, sparkle: off ? 0 : sky.night ? 0.4 : 0.9 });

    this.buildTerrain();
    this.buildRoad(T);
    this.buildLake(T);
    this.buildForest(T);
    this.buildRocks(T);
    this.buildMountains(sky);
    this.buildRails();
    this.buildSigns();
    this.buildPoles();
    this.buildVillage(T);
    this.buildStartArea();
    this.buildTufts();
  }

  addCollider(x, z, r) {
    const k = Math.floor(x / 20) + ',' + Math.floor(z / 20);
    if (!this.colliders.has(k)) this.colliders.set(k, []);
    this.colliders.get(k).push({ x, z, r });
  }
  nearColliders(x, z) {
    const out = [], cx = Math.floor(x / 20), cz = Math.floor(z / 20);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = this.colliders.get((cx + i) + ',' + (cz + j));
      if (l) out.push(...l);
    }
    return out;
  }

  add(mesh, cast = false, receive = false) {
    mesh.castShadow = cast; mesh.receiveShadow = receive; this.group.add(mesh); return mesh;
  }

  buildTerrain() {
    const size = 1560, chunks = 8, per = this.quality > 0 ? 40 : 28;
    const cs = size / chunks, step = cs / per;
    for (let cx = 0; cx < chunks; cx++) for (let cz = 0; cz < chunks; cz++) {
      const pos = [], uv = [], col = [], nor = [], idx = [];
      const x0 = -size / 2 + cx * cs, z0 = -size / 2 + cz * cs;
      for (let i = 0; i <= per; i++) for (let j = 0; j <= per; j++) {
        const x = x0 + i * step, z = z0 + j * step;
        const y = this.track.terrain(x, z);
        const dx = this.track.terrain(x + 2, z) - y, dz = this.track.terrain(x, z + 2) - y;
        const l = Math.hypot(dx, 2, dz);
        const ny = 2 / l;
        pos.push(x, y, z); uv.push(x / 14, z / 14); nor.push(-dx / l, ny, -dz / l);
        const rock = smooth(0.86, 0.68, ny);
        const tint = 0.93 + 0.1 * fbm(x * 0.03, z * 0.03, 3);
        col.push(lerp(tint, 0.2, rock), lerp(tint, 0.22, rock), lerp(tint * 1.02, 0.26, rock));
      }
      for (let i = 0; i < per; i++) for (let j = 0; j < per; j++) {
        const a = i * (per + 1) + j, b = a + 1, c = a + per + 1, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      this.add(new THREE.Mesh(g, this.snowMat), false, true);
    }
  }

  buildRoad(T) {
    const tr = this.track;
    const off = [-HALF_W - 0.3, -HALF_W * 0.66, -HALF_W * 0.33, 0, HALF_W * 0.33, HALF_W * 0.66, HALF_W + 0.3];
    const u = off.map(o => (o + HALF_W + 0.3) / (2 * HALF_W + 0.6));
    const roadGeo = ribbon(tr, off, () => 0.015, u, 13);
    this.add(new THREE.Mesh(roadGeo, this.roadMat), false, true);

    for (const side of [1, -1]) {
      const pts = side > 0 ? BANK_POINTS : [...BANK_POINTS].reverse();
      const offs = pts.map(d => side * (HALF_W + d));
      const geo = ribbon(tr, offs, (j, i) => {
        const d = pts[j];
        const n = d > 0.3 && d < 4 ? (noise(tr.samples[i].s * 0.35, side * 3 + j) - 0.5) * 0.34 : 0;
        return bankProfile(d) + n + (d < 0 ? 0.01 : 0.02);
      }, pts.map(d => d / 14), 14, (i, j) => {
        const shade = pts[j] < 0.5 ? 0.8 : 0.98;
        return [shade, shade, shade * 1.02];
      });
      this.add(new THREE.Mesh(geo, this.snowMat), false, true);
    }

    // glossy black-ice sheets
    const iceMat = new THREE.MeshStandardMaterial({ map: T.ice, roughness: 0.08, metalness: 0.35, transparent: true, opacity: 0.72, envMapIntensity: 1.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    for (const f of tr.def.ice) {
      const pos = [], uv = [], idx = [];
      const n = 30;
      for (let i = 0; i <= n; i++) {
        const s = (f + 0.035 * i / n) * tr.length, p = tr.at(s);
        const w = HALF_W * (0.55 + 0.4 * Math.sin(Math.PI * i / n)) + noise(i * 0.6, f * 40) * 0.7;
        for (const e of [-1, 1]) { pos.push(p.x + p.nx * w * e, p.y + 0.04, p.z + p.nz * w * e); uv.push(e * w / 12, s / 12); }
      }
      for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      if (!this.track.offroad) this.add(new THREE.Mesh(g, iceMat), false, true);
    }
  }

  buildLake(T) {
    const L = this.track.lake, sky = this.track.def.sky;
    const n = 128, pos = [0, 0, 0], uv = [L.x / 30, L.z / 30], idx = [];
    for (let i = 0; i <= n; i++) {
      const a = i / n * Math.PI * 2;
      const r = L.r * (1 + 0.14 * Math.sin(3 * a + 1) + 0.07 * Math.sin(7 * a)) + 1.5;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      pos.push(x, -z, 0); uv.push((L.x + x) / 30, (L.z + z) / 30);
      if (i < n) idx.push(0, i + 2, i + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();

    // cheap glossy ice for the Performance setting
    const flat = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: T.ice, roughness: 0.06, metalness: 0.45, envMapIntensity: 1.5 }));
    const size = this.quality > 1 ? 768 : 320;
    const mirror = new Reflector(g.clone(), { shader: WaterShader, textureWidth: size, textureHeight: size, clipBias: 0.003, multisample: 2 });
    const u = mirror.material.uniforms;
    u.tIce.value = T.ice;
    u.iceAmt.value = this.track.offroad ? 0 : 1;
    u.tWave.value = normalTex(256, (x, y) => fbm(x * 7, y * 7, 4, 7), 7, [1, 1]);
    u.centre.value.set(L.x, L.z); u.radius.value = L.r;
    u.deep.value.set(sky.night ? 0x030a16 : 0x0d2c40);
    u.sunC.value.set(sky.sun); u.sunD.value.copy(this.sunDir);
    u.fogC.value.set(sky.fog); u.fogD.value = sky.fogD * 0.75;
    for (const m of [flat, mirror]) { m.rotation.x = -Math.PI / 2; m.position.set(L.x, L.y - 0.02, L.z); this.group.add(m); }
    flat.receiveShadow = true;
    // reflections use the flat tree cards and skip grass: far cheaper, hard to tell apart in water
    const render = mirror.onBeforeRender;
    mirror.onBeforeRender = (...args) => {
      const cam = args[2];
      this.treeDetail(cam.position.x, cam.position.z, 0);
      const tufts = this.tuftTiles.map(u => u.mesh.visible);
      this.tuftTiles.forEach(u => u.mesh.visible = false);
      render.apply(mirror, args);
      this.tuftTiles.forEach((u, i) => u.mesh.visible = tufts[i]);
      this.treeDetail(cam.position.x, cam.position.z, this.range);
    };
    this.mirror = mirror; this.flatLake = flat;
    this.setReflections(this.quality > 0);
  }

  setReflections(on) { this.reflect = on; this.mirror.visible = on; this.flatLake.visible = !on; }

  buildForest(T) {
    const R = this.R, tr = this.track;
    const spots = [];
    const tryAdd = (x, z, minD, scale) => {
      if (Math.abs(x) > 700 || Math.abs(z) > 700) return false;
      const q = tr.query(x, z);
      if (q && q.dist < minD) return false;
      if (tr.lakeDist(x, z) < 7) return false;
      const p0 = tr.at(0);
      if (Math.hypot(x - p0.x, z - p0.z) < 40) return false;
      const y = tr.terrain(x, z) - 0.25;
      spots.push({ x, y, z, s: scale, r: R() * 6.28, v: R() < 0.5 ? 0 : 1 });
      if (q && q.dist < 40) this.addCollider(x, z, 0.55 * scale);
      return true;
    };
    const dense = this.quality > 0 ? 1 : 0.55;
    // tree walls along the road
    for (let s = 0; s < tr.length; s += 5.2 / dense) {
      const p = tr.at(s);
      for (const side of [-1, 1]) {
        const d = HALF_W + 7.5 + R() * R() * 26;
        if (noise(s * 0.02, side * 9) > 0.3) tryAdd(p.x + p.nx * d * side + R() * 3, p.z + p.nz * d * side + R() * 3, HALF_W + 6.8, 0.65 + R() * 0.75);
      }
    }
    // clustered forest
    const want = spots.length + Math.floor(3600 * dense);
    for (let i = 0; i < 30000 && spots.length < want; i++) {
      const x = (R() - 0.5) * 1400, z = (R() - 0.5) * 1400;
      if (fbm(x * 0.012 + 4, z * 0.012, 3) < 0.43) continue;
      tryAdd(x, z, HALF_W + 24, 0.8 + R() * 0.9);
    }
    const foliage = new THREE.MeshStandardMaterial({ map: T.branch, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9, color: this.track.offroad ? 0x5f8a48 : 0xdfe8ee });
    // keep the normals pointing up on both faces so boughs are never black underneath
    foliage.onBeforeCompile = s => {
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n normal = normalize(vNormal);');
    };
    const trunkGeo = new THREE.CylinderGeometry(0.12, 0.36, 7, 7).translate(0, 3.3, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ map: T.wood, color: 0x6b5445, roughness: 1 });
    const geos = [pineGeometry(1), pineGeometry(2)];
    const off = tr.offroad;
    const card = canvasTex(128, 256, c => {
      const r = rng(17);
      c.fillStyle = '#2b1f16'; c.fillRect(60, 200, 8, 56);
      for (let i = 0; i < 17; i++) {
        const t = i / 16, y = 14 + t * 206, half = 5 + t * 54;
        c.fillStyle = `hsl(${152 + r() * 20},${off ? 36 : 24}%,${13 + r() * 8}%)`;
        c.beginPath(); c.moveTo(64, y - 22);
        for (let k = 0; k <= 8; k++) c.lineTo(64 - half + k * half / 4, y + 8 + (k % 2) * 9 * r() - Math.abs(k - 4) * -1.5);
        c.fill();
        if (!off) { c.fillStyle = 'rgba(232,240,252,.85)'; for (let k = 0; k < 9; k++) { c.beginPath(); c.ellipse(64 + (r() - 0.5) * half * 1.6, y - 2 + r() * 8, 2 + r() * 7, 1.5 + r() * 2.5, 0, 0, 7); c.fill(); } }
      }
    });
    const cardGeo = (() => {
      const a = new THREE.PlaneGeometry(5.6, 10.4).translate(0, 5, 0);
      const g = mergeGeometries([a, a.clone().rotateY(Math.PI / 2)]);
      const nrm = g.attributes.normal;
      for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
      return g;
    })();
    const cardMat = new THREE.MeshStandardMaterial({ map: card, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, color: off ? 0x9fc48a : 0xdfe8ee });
    cardMat.onBeforeCompile = foliage.onBeforeCompile;
    const tiles = new Map();
    for (const t of spots) {
      const q = tr.query(t.x, t.z);
      const near = !!q && q.dist < 30;
      const k = Math.floor(t.x / 130) + ',' + Math.floor(t.z / 130) + ',' + t.v + (near ? 'n' : 'f');
      if (!tiles.has(k)) tiles.set(k, { near, v: t.v, list: [] });
      tiles.get(k).list.push(t);
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    this.treeTiles = [];
    for (const { near, v, list } of tiles.values()) {
      const far = new THREE.InstancedMesh(cardGeo, cardMat, list.length);
      const leaves = near ? new THREE.InstancedMesh(geos[v], foliage, list.length) : null;
      const trunks = near ? new THREE.InstancedMesh(trunkGeo, trunkMat, list.length) : null;
      let x = 0, z = 0;
      list.forEach((t, i) => {
        m.compose(new THREE.Vector3(t.x, t.y, t.z), q.setFromAxisAngle(up, t.r), new THREE.Vector3(t.s, t.s * (0.9 + R() * 0.3), t.s));
        col.setScalar(0.8 + R() * 0.3);
        far.setMatrixAt(i, m); far.setColorAt(i, col);
        if (near) { leaves.setMatrixAt(i, m); leaves.setColorAt(i, col); trunks.setMatrixAt(i, m); }
        x += t.x / list.length; z += t.z / list.length;
      });
      far.computeBoundingSphere(); this.add(far, false, false);
      if (near) {
        leaves.computeBoundingSphere(); trunks.computeBoundingSphere();
        this.add(leaves, true, true); this.add(trunks, false, false);
        leaves.visible = trunks.visible = false;
        this.treeTiles.push({ x, z, far, leaves, trunks });
      }
    }
    this.treeCount = spots.length;
  }

  treeDetail(px, pz, range) {
    for (const t of this.treeTiles) {
      const on = (t.x - px) ** 2 + (t.z - pz) ** 2 < range * range;
      t.leaves.visible = t.trunks.visible = on; t.far.visible = !on;
    }
  }

  // Dry grass poking through beside the road breaks up the smooth verge.
  buildTufts() {
    const tr = this.track, R = rng(tr.def.seed * 7), off = tr.offroad;
    const tex = canvasTex(128, 128, c => {
      const r = rng(9); c.lineCap = 'round';
      for (let i = 0; i < 90; i++) {
        const x = 64 + (r() - 0.5) * 46, lean = (r() - 0.5) * 70, h = 40 + r() * 84;
        c.strokeStyle = off ? `hsl(${55 + r() * 45},${35 + r() * 25}%,${24 + r() * 28}%)` : `hsl(${34 + r() * 14},${25 + r() * 20}%,${28 + r() * 30}%)`;
        c.lineWidth = 1.4 + r() * 1.6;
        c.beginPath(); c.moveTo(x, 128); c.quadraticCurveTo(x + lean * 0.2, 128 - h * 0.7, x + lean, 128 - h); c.stroke();
      }
    });
    const a = new THREE.PlaneGeometry(1, 0.8).translate(0, 0.36, 0);
    const geo = mergeGeometries([a, a.clone().rotateY(1.05), a.clone().rotateY(2.1)]);
    const nrm = geo.attributes.normal;
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
    const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 1 });
    mat.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal = normalize(vNormal);'); };
    const tiles = new Map(), d = new THREE.Object3D();
    for (let s = 0; s < tr.length; s += (this.quality > 0 ? 0.9 : 2.5) / (off ? 1.6 : 1)) {
      if (noise(s * 0.05, 4) < (off ? 0.25 : 0.42)) continue;
      const p = tr.at(s + R() * 2), side = R() < 0.5 ? -1 : 1, o = (HALF_W + 2.4 + R() * R() * 11) * side;
      const x = p.x + p.nx * o, z = p.z + p.nz * o;
      if (tr.lakeDist(x, z) < 1) continue;
      d.position.set(x, tr.ground(x, z).y - 0.06, z); d.rotation.y = R() * 6.3; d.scale.setScalar(0.45 + R() * (off ? 1 : 0.65)); d.updateMatrix();
      const k = Math.floor(x / 90) + ',' + Math.floor(z / 90);
      if (!tiles.has(k)) tiles.set(k, []);
      tiles.get(k).push({ m: d.matrix.clone(), x, z });
    }
    this.tuftTiles = [];
    for (const list of tiles.values()) {
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((t, i) => mesh.setMatrixAt(i, t.m));
      mesh.computeBoundingSphere();
      this.add(mesh, false, true);
      this.tuftTiles.push({ mesh, x: list[0].x, z: list[0].z });
    }
  }

  buildRocks(T) {
    const R = this.R, tr = this.track;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, normalMap: T.rockN, roughness: 0.92, flatShading: false });
    const geo = rockGeometry(3, !this.track.offroad);
    const d = new THREE.Object3D(), tiles = new Map();
    for (let i = 0, n = 0; i < 5000 && n < 420; i++) {
      const p = tr.at(R() * tr.length), side = R() < 0.5 ? -1 : 1;
      const off = HALF_W + 6 + R() * R() * 45;
      const x = p.x + p.nx * off * side, z = p.z + p.nz * off * side;
      const q = tr.query(x, z);
      if ((q && q.dist < HALF_W + 5.5) || tr.lakeDist(x, z) < 3) continue;
      const s = 0.4 + R() ** 3 * 3.6;
      d.position.set(x, tr.terrain(x, z) + s * 0.12, z);
      d.rotation.set(R() * 0.3, R() * 6.28, R() * 0.3);
      d.scale.set(s, s * (0.7 + R() * 0.6), s);
      d.updateMatrix(); n++;
      const k = Math.floor(x / 220) + ',' + Math.floor(z / 220);
      if (!tiles.has(k)) tiles.set(k, []);
      tiles.get(k).push(d.matrix.clone());
      if (s > 0.8) this.addCollider(x, z, s * 0.85);
    }
    for (const list of tiles.values()) {
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.computeBoundingSphere();
      this.add(mesh, true, true);
    }
  }

  buildMountains(sky) {
    const seg = 540, rings = 80, pos = [], col = [], idx = [];
    const seed = this.track.def.seed;
    const height = (a, t, r) => {
      const x = Math.cos(a), z = Math.sin(a);
      const wx = x * r * 0.0028 + seed, wz = z * r * 0.0028;
      const ridge = 1 - Math.abs(fbm(wx, wz, 5) * 2 - 0.94);
      const peak = fbm(x * 2.2 + 7, z * 2.2 + seed, 3);
      const env = Math.sin(Math.PI * clamp(t * 1.06 - 0.03, 0, 1));
      return -40 + env * (Math.pow(clamp(ridge, 0, 1), 1.9) * 300 * (0.35 + peak * 1.2) + (fbm(wx * 5, wz * 5, 4) - 0.5) * 70);
    };
    const haze = new THREE.Color(sky.horizon);
    const lit = new THREE.Color(sky.night ? 0x7188b5 : this.track.offroad ? 0x8c8a62 : 0xf4f7ff), shade = new THREE.Color(sky.night ? 0x1a2745 : this.track.offroad ? 0x3b4a42 : 0x5a739f);
    const rock = new THREE.Color(sky.night ? 0x111a2e : this.track.offroad ? 0x5b4a3c : 0x343d55);
    const sunTint = new THREE.Color(sky.sun);
    const pts = [];
    for (let j = 0; j <= rings; j++) {
      const t = j / rings, r = 730 + t * 1800;
      for (let i = 0; i <= seg; i++) {
        const a = (i % seg) / seg * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, height(a, t, r), Math.sin(a) * r));
      }
    }
    for (let j = 0; j <= rings; j++) for (let i = 0; i <= seg; i++) {
      const id = j * (seg + 1) + i, p = pts[id];
      const pa = pts[j * (seg + 1) + (i + 1) % seg], pb = pts[Math.min(rings, j + 1) * (seg + 1) + i];
      const pc = pts[j * (seg + 1) + (i - 1 + seg) % seg], pd = pts[Math.max(0, j - 1) * (seg + 1) + i];
      const nrm = new THREE.Vector3().subVectors(pb, pd).cross(new THREE.Vector3().subVectors(pa, pc)).normalize();
      if (nrm.y < 0) nrm.negate();
      const light = smooth(-0.15, 0.75, nrm.dot(this.sunDir));
      const c = shade.clone().lerp(lit, light);
      if (!sky.night) c.lerp(sunTint, light * 0.22);
      const bare = smooth(0.82, 0.55, nrm.y + (fbm(p.x * 0.022, p.z * 0.022, 3) - 0.45) * 0.75);
      c.lerp(rock, bare * 0.9);
      c.multiplyScalar(0.86 + fbm(p.x * 0.011, p.y * 0.07, 3) * 0.28); // rock strata
      if (this.track.offroad) c.lerp(lit.clone().setScalar(sky.night ? 0.25 : 0.85), smooth(190, 260, p.y) * (1 - bare));
      const dist = Math.hypot(p.x, p.z);
      c.lerp(haze, clamp(smooth(800, 2600, dist) * 0.46 + smooth(80, -20, p.y) * 0.62, 0, 0.9));
      pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b);
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    this.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })));
  }

  buildRails() {
    const tr = this.track;
    const metal = new THREE.MeshStandardMaterial({ color: 0x9aa6b5, metalness: 0.85, roughness: 0.35, side: THREE.DoubleSide });
    const red = new THREE.MeshStandardMaterial({ color: 0xd32b2b, emissive: 0x55100c, roughness: 0.4 });
    const posts = [], reflectors = [];
    let run = null;
    const runs = [];
    for (let i = 0; i < tr.N; i++) {
      const p = tr.samples[i];
      // guard the outside of sharp corners and anything next to the lake
      const lakeSide = tr.lakeDist(p.x + p.nx * 14, p.z + p.nz * 14) < 6 ? 1 : (tr.lakeDist(p.x - p.nx * 14, p.z - p.nz * 14) < 6 ? -1 : 0);
      const side = Math.abs(p.k) > 0.0085 ? -Math.sign(p.k) : lakeSide;
      if (side && run && run.side === side) run.end = i;
      else { if (run) runs.push(run); run = side ? { start: i, end: i, side } : null; }
    }
    if (run) runs.push(run);
    for (const r of runs) {
      if (r.end - r.start < 12) continue;
      this.rails.push(r);
      const beam = [], idx = [];
      const o = r.side * (HALF_W + 1.15);
      for (let i = r.start; i <= r.end; i += 2) {
        const p = tr.samples[i];
        const x = p.x + p.nx * o, z = p.z + p.nz * o, y = p.y + bankProfile(1.15);
        for (const [dy, inset] of [[0.18, 0], [0.3, 0.09], [0.42, 0], [0.54, 0.09], [0.66, 0]]) {
          beam.push(x - p.nx * r.side * inset, y + dy, z - p.nz * r.side * inset);
        }
        if ((i - r.start) % 6 === 0) posts.push(new THREE.BoxGeometry(0.14, 1.4, 0.14).translate(x + p.nx * r.side * 0.1, y, z + p.nz * r.side * 0.1));
        if ((i - r.start) % 18 === 0) reflectors.push(new THREE.BoxGeometry(0.16, 0.13, 0.16).translate(x + p.nx * r.side * 0.1, y + 0.76, z + p.nz * r.side * 0.1));
      }
      const rows = beam.length / 15;
      for (let i = 0; i < rows - 1; i++) for (let j = 0; j < 4; j++) {
        const a = i * 5 + j, b = a + 1, c = a + 5, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(beam, 3));
      g.setIndex(idx); g.computeVertexNormals();
      this.add(new THREE.Mesh(g, metal), true, true);
    }
    if (posts.length) this.add(new THREE.Mesh(mergeGeometries(posts), metal), true);
    if (reflectors.length) this.add(new THREE.Mesh(mergeGeometries(reflectors), red));
  }

  railAt(i) {
    for (const r of this.rails) if (i >= r.start && i <= r.end) return r.side;
    return 0;
  }

  sign(x, y, z, ry, tex, w, h, lift = 1.5) {
    const g = new THREE.Group();
    g.position.set(x, y, z); g.rotation.y = ry;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: this.track.def.sky.night ? 0.35 : 0.06 }));
    face.position.y = lift; face.castShadow = true;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ color: 0x555c66, metalness: 0.6, roughness: 0.5 }));
    back.position.set(0, lift, -0.02); back.rotation.y = Math.PI;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, lift + 0.4, 6), back.material);
    post.position.set(0, (lift - 0.4) / 2, -0.06);
    g.add(face, back, post); this.group.add(g);
    return g;
  }

  buildSigns() {
    const tr = this.track;
    const chevron = dir => signTexture(c => {
      c.fillStyle = '#ffcc16'; c.fillRect(0, 0, 256, 256);
      c.strokeStyle = '#111'; c.lineWidth = 44; c.lineJoin = 'miter';
      for (const x of [60, 140]) {
        c.beginPath();
        c.moveTo(128 + dir * (x - 128), 30); c.lineTo(128 + dir * (x - 128 + 56), 128); c.lineTo(128 + dir * (x - 128), 226);
        c.stroke();
      }
    });
    const L = chevron(-1), Rt = chevron(1);
    let last = -999;
    for (let i = 0; i < tr.N; i += 3) {
      const p = tr.samples[i];
      if (Math.abs(p.k) < 0.012 || p.s - last < 11) continue;
      last = p.s;
      const side = -Math.sign(p.k), o = HALF_W + 2.4;
      const x = p.x + p.nx * o * side, z = p.z + p.nz * o * side;
      // face the oncoming driver; arrow points into the bend
      this.sign(x, p.y + 0.2, z, p.h + Math.PI + side * 0.35, p.k > 0 ? L : Rt, 1.3, 1.3);
    }
    const sponsors = [['NORDPEAK', '#0b3d91', '#fff'], ['KAIRO OIL', '#e8442e', '#fff'], ['GLACIA', '#f4f8ff', '#0a2a55'], ['VOLTEDGE', '#111', '#c6ff3d'], ['DRIFT HORIZON', '#071a33', '#5fd8ff']];
    const boards = sponsors.map(([name, bg, fg]) => canvasTex(512, 128, c => {
      c.fillStyle = bg; c.fillRect(0, 0, 512, 128);
      c.fillStyle = fg; c.fillRect(0, 108, 512, 8);
      c.font = 'italic 800 62px Arial Narrow, Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(name, 256, 60, 470);
    }));
    for (let k = 0; k < 22; k++) {
      const p = tr.at((k + 0.5) / 22 * tr.length), side = k % 2 ? 1 : -1;
      if (Math.abs(p.k) > 0.009) continue;
      const o = HALF_W + 4.2;
      const x = p.x + p.nx * o * side, z = p.z + p.nz * o * side;
      this.sign(x, p.y, z, p.h - side * Math.PI / 2 - side * 0.3, boards[k % 5], 4.2, 1.05, 0.95);
    }
  }

  buildPoles() {
    const tr = this.track;
    const poles = [], tips = [];
    for (let s = 0; s < tr.length; s += 17) {
      const p = tr.at(s);
      for (const side of [-1, 1]) {
        const o = side * (HALF_W + 1.9);
        const x = p.x + p.nx * o, z = p.z + p.nz * o, y = p.y + 0.6;
        poles.push(new THREE.CylinderGeometry(0.035, 0.035, 1.3, 5).translate(x, y + 0.5, z));
        tips.push(new THREE.CylinderGeometry(0.05, 0.05, 0.24, 6).translate(x, y + 1.25, z));
      }
    }
    this.add(new THREE.Mesh(mergeGeometries(poles), new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.8 })));
    this.add(new THREE.Mesh(mergeGeometries(tips), new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0xff4a10, emissiveIntensity: this.track.def.sky.night ? 2.2 : 0.35 })));
  }

  cabinMaterials(T) {
    const night = this.track.def.sky.night;
    return this.cabinMats ||= {
      wall: new THREE.MeshStandardMaterial({ map: T.wood, roughness: 0.9 }),
      stone: new THREE.MeshStandardMaterial({ color: 0x55585f, normalMap: T.rockN, roughness: 0.95 }),
      roofSnow: new THREE.MeshStandardMaterial({ color: 0xe9f0fb, normalMap: T.snowN, roughness: 0.85 }),
      trim: new THREE.MeshStandardMaterial({ color: 0x241409, roughness: 0.8 }),
      glow: new THREE.MeshStandardMaterial({ color: 0x35210c, emissive: 0xffb347, emissiveIntensity: night ? 2.4 : 0.9 })
    };
  }

  cabin(T, x, y, z, ry, s) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; g.scale.setScalar(s);
    const { wall, stone, roofSnow, trim, glow } = this.cabinMaterials(T);
    const box = (w, h, d, m, px, py, pz, rz = 0) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      b.position.set(px, py, pz); b.rotation.z = rz; b.castShadow = b.receiveShadow = true; g.add(b); return b;
    };
    box(7.4, 1.4, 5.4, stone, 0, 0, 0);
    box(7, 3, 5, wall, 0, 2.1, 0);
    const gable = new THREE.Shape([new THREE.Vector2(-3.5, 0), new THREE.Vector2(3.5, 0), new THREE.Vector2(0, 2.3)]);
    const gg = new THREE.ExtrudeGeometry(gable, { depth: 5, bevelEnabled: false }).translate(0, 3.6, -2.5);
    const gm = new THREE.Mesh(gg, wall); gm.castShadow = true; g.add(gm);
    for (const e of [-1, 1]) {
      box(4.9, 0.18, 6.2, trim, e * 2.05, 4.73, 0, -e * 0.581);
      box(4.95, 0.34, 6.3, roofSnow, e * 2.14, 4.98, 0, -e * 0.581);
      for (const zz of [-2.5, 2.5]) for (let k = 0; k < 6; k++) box(0.3, 0.3, 0.5, trim, e * 3.55, 0.85 + k * 0.5, zz);
    }
    for (const px of [-2.1, 2.1]) {
      box(1.25, 1.2, 0.1, trim, px, 2.2, 2.52); box(1.05, 1, 0.12, glow, px, 2.2, 2.53);
      box(0.07, 1, 0.14, trim, px, 2.2, 2.54); box(1.05, 0.07, 0.14, trim, px, 2.2, 2.54);
      box(1.4, 0.16, 0.3, roofSnow, px, 1.55, 2.62);
    }
    box(1.2, 2.2, 0.12, trim, 0, 1.75, 2.52);
    box(0.9, 2.6, 0.9, stone, 2.2, 5, -1);
    box(1.05, 0.25, 1.05, roofSnow, 2.2, 6.4, -1);
    mergeStatic(g);
    this.group.add(g);
    const c = Math.cos(ry), sn = Math.sin(ry);
    this.smoke.push(new THREE.Vector3(x + (2.2 * c - 1 * sn) * s, y + 6.7 * s, z + (-2.2 * sn - 1 * c) * s));
  }

  buildVillage(T) {
    const R = this.R, tr = this.track;
    const sites = [0.02, 0.15, 0.3, 0.33, 0.47, 0.66, 0.69, 0.9];
    sites.forEach((f, i) => {
      const p = tr.at(f * tr.length);
      for (const side of [i % 2 ? 1 : -1, i % 2 ? -1 : 1]) {
        const o = HALF_W + 17 + R() * 6;
        const x = p.x + p.nx * o * side, z = p.z + p.nz * o * side;
        const q = tr.query(x, z);
        if (tr.lakeDist(x, z) < 8 || (q && q.dist < HALF_W + 13)) continue;
        const s = 0.85 + R() * 0.3;
        this.cabin(T, x, tr.terrain(x, z) + 0.15, z, Math.atan2(-p.nx * side, -p.nz * side), s);
        this.addCollider(x, z, 4.4 * s);
        break;
      }
    });
    // chimney smoke
    const tex = canvasTex(64, 64, g => {
      const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
      gr.addColorStop(0, 'rgba(220,225,235,.6)'); gr.addColorStop(1, 'rgba(220,225,235,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    });
    this.puffs = [];
    for (const base of this.smoke) for (let k = 0; k < 7; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      this.group.add(sp); this.puffs.push({ sp, base, t: k / 7 });
    }
  }

  buildStartArea() {
    const tr = this.track, p = tr.at(0);
    const g = new THREE.Group(); g.position.set(p.x, p.y, p.z); g.rotation.y = p.h; this.group.add(g);
    const steel = new THREE.MeshStandardMaterial({ color: 0x20262f, metalness: 0.85, roughness: 0.35 });
    const parts = [];
    const W = HALF_W + 1.4;
    for (const x of [-W, W]) {
      for (const dx of [-0.25, 0.25]) for (const dz of [-0.25, 0.25]) parts.push(new THREE.BoxGeometry(0.09, 7.4, 0.09).translate(x + dx, 3.4, dz));
      for (let y = 0.6; y < 7; y += 0.8) parts.push(new THREE.BoxGeometry(0.6, 0.06, 0.6).translate(x, y, 0));
      this.addCollider(p.x + Math.cos(p.h) * x, p.z - Math.sin(p.h) * x, 0.55);
    }
    for (const y of [5.9, 7.1]) for (const dz of [-0.25, 0.25]) parts.push(new THREE.BoxGeometry(W * 2, 0.09, 0.09).translate(0, y, dz));
    const truss = new THREE.Mesh(mergeGeometries(parts), steel); truss.castShadow = true; g.add(truss);
    const banner = canvasTex(1024, 128, c => {
      const gr = c.createLinearGradient(0, 0, 1024, 0);
      gr.addColorStop(0, '#04122a'); gr.addColorStop(0.5, '#0d3b73'); gr.addColorStop(1, '#04122a');
      c.fillStyle = gr; c.fillRect(0, 0, 1024, 128);
      for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) {
        c.fillStyle = (i + j) % 2 ? '#fff' : '#0a0a0a';
        c.fillRect(i * 10, j * 32, 10, 32); c.fillRect(1024 - 160 + i * 10, j * 32, 10, 32);
      }
      c.fillStyle = '#fff'; c.font = 'italic 900 76px Arial Narrow, Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('DRIFT HORIZON', 512, 66, 600);
    });
    for (const [dz, ry] of [[0.3, 0], [-0.3, Math.PI]]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(W * 2, 1.3), new THREE.MeshStandardMaterial({ map: banner, emissive: 0xffffff, emissiveMap: banner, emissiveIntensity: 0.3 }));
      b.position.set(0, 6.5, dz); b.rotation.y = ry; g.add(b);
    }
    // chequered line
    const chk = canvasTex(256, 32, c => {
      for (let i = 0; i < 32; i++) for (let j = 0; j < 4; j++) { c.fillStyle = (i + j) % 2 ? '#e8eef8' : '#14181f'; c.fillRect(i * 8, j * 8, 8, 8); }
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, 1.6), new THREE.MeshStandardMaterial({ map: chk, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3 }));
    line.rotation.x = -Math.PI / 2; line.position.y = 0.045; line.receiveShadow = true; g.add(line);
    // flags and spectators
    const R = this.R, cols = [0xe63946, 0x1d8cf8, 0xffd166, 0x06d6a0, 0xf8f9fa, 0x8338ec];
    const crowd = [];
    const paint = (geo, hex) => {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const c = new THREE.Color(hex), arr = [];
      for (let i = 0; i < g.attributes.position.count; i++) arr.push(c.r, c.g, c.b);
      g.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
      crowd.push(g);
    };
    for (let k = 0; k < 90; k++) {
      const s = -24 + R() * 48, a = tr.at(s), side = R() < 0.5 ? -1 : 1, o = side * (HALF_W + 4.6 + R() * 2.4);
      const x = a.x + a.nx * o, z = a.z + a.nz * o, y = tr.ground(x, z).y;
      const ry = Math.atan2(-a.nx * side, -a.nz * side) + (R() - 0.5), h = 0.9 + R() * 0.2;
      const coat = cols[(R() * 6) | 0], hat = cols[(R() * 6) | 0], up = R() < 0.35;
      const part = (geo, hex, px, py, pz, rz = 0) => paint(geo.rotateZ(rz).translate(px, py, pz).scale(h, h, h).rotateY(ry).translate(x, y, z), hex);
      for (const e of [-1, 1]) {
        part(new THREE.CapsuleGeometry(0.085, 0.62, 3, 7), 0x1d2230, e * 0.11, 0.4, 0);
        part(new THREE.SphereGeometry(0.1, 7, 5).scale(1, 0.7, 1.5), 0x0c0d10, e * 0.11, 0.06, 0.04);
        part(new THREE.CapsuleGeometry(0.065, 0.5, 3, 7), coat, e * (up ? 0.36 : 0.29), up ? 1.5 : 1.04, 0, e * (up ? -0.55 : 0.16));
      }
      part(new THREE.CylinderGeometry(0.23, 0.19, 0.6, 10).scale(1, 1, 0.68), coat, 0, 1.07, 0);
      part(new THREE.SphereGeometry(0.23, 10, 6, 0, 6.29, 0, 1.57).scale(1, 0.55, 0.68), coat, 0, 1.36, 0);
      part(new THREE.TorusGeometry(0.1, 0.045, 5, 10).rotateX(1.57), hat, 0, 1.44, 0);
      part(new THREE.SphereGeometry(0.14, 10, 8), 0xb9836a, 0, 1.58, 0);
      part(new THREE.SphereGeometry(0.153, 10, 6, 0, 6.29, 0, 1.35), hat, 0, 1.6, -0.012);
    }
    this.add(new THREE.Mesh(mergeGeometries(crowd), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })), true);
  }

  update(t, dt, focus, camera) {
    this.skyMat.uniforms.time.value = t;
    this.mirror.material.uniforms.time.value = t;
    const L = this.track.lake, fine = this.quality > 1;
    const mirrorOn = this.reflect && Math.hypot(camera.position.x - L.x, camera.position.z - L.z) < L.r + (fine ? 220 : 120);
    this.mirror.visible = mirrorOn; this.flatLake.visible = !mirrorOn;
    this.range = fine ? 210 : this.quality ? 130 : 80;
    this.treeDetail(camera.position.x, camera.position.z, this.range);
    for (const u of this.tuftTiles) u.mesh.visible = (u.x - camera.position.x) ** 2 + (u.z - camera.position.z) ** 2 < (this.range * 0.9) ** 2;
    this.sky.position.copy(camera.position);
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 150);
    this.sun.target.position.copy(focus);
    for (const p of this.puffs) {
      const u = (p.t + t * 0.13) % 1;
      p.sp.position.set(p.base.x + u * u * 3 + Math.sin(u * 9 + p.base.x) * 0.3, p.base.y + u * 6, p.base.z + u * 1.5);
      p.sp.scale.setScalar(0.8 + u * 3.2);
      p.sp.material.opacity = 0.75 * (1 - u) * Math.min(1, u * 6);
    }
    for (let f = 0; f < this.flags.length; f++) {
      const a = this.flags[f].geometry.attributes.position;
      for (let i = 0; i < a.count; i++) {
        const x = a.getX(i);
        a.setZ(i, Math.sin(x * 4 - t * 7 + f) * 0.14 * x);
      }
      a.needsUpdate = true;
    }
  }

  dispose() {
    this.mirror.material.uniforms.tWave.value.dispose();
    this.mirror.getRenderTarget().dispose();
    this.group.traverse(o => {
      o.geometry?.dispose();
      if (o.material) o.material.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    this.env.dispose();
    this.sun.shadow.map?.dispose();
    this.scene.remove(this.group);
  }
}
