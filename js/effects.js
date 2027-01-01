// Falling snow, wheel spray, tyre tracks, headlight beams and the post-processing chain.
import * as THREE from 'three';
import { fbm } from './util.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { LensPass } from './lens.js';

export class Snowfall {
  constructor(scene, count = 9000) {
    const pos = new Float32Array(count * 3), seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = Math.random() * 90; pos[i * 3 + 1] = Math.random() * 40; pos[i * 3 + 2] = Math.random() * 90;
      seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.count = count;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { time: { value: 0 }, centre: { value: new THREE.Vector3() }, vel: { value: new THREE.Vector3() }, scale: { value: 800 }, bright: { value: 1 } },
      vertexShader: `
        attribute float seed; uniform float time,scale; uniform vec3 centre; varying float vA;
        void main(){
          vec3 box=vec3(90.,40.,90.);
          vec3 p=position+vec3(sin(time*.7+seed*40.)*1.2+time*1.4, -time*(2.2+seed*2.), cos(time*.5+seed*30.)*1.2);
          p=mod(p-centre+box*.5,box)+centre-box*.5;
          vec4 mv=viewMatrix*vec4(p,1.);
          gl_PointSize=clamp((.05+seed*.07)*scale/-mv.z,1.,14.);
          vA=(.45+seed*.5)*smoothstep(1.2,5.,-mv.z)*smoothstep(48.,28.,-mv.z);
          gl_Position=projectionMatrix*mv;
        }`,
      fragmentShader: `
        uniform float bright; varying float vA;
        void main(){ float d=length(gl_PointCoord-.5); if(d>.5) discard;
          gl_FragColor=vec4(vec3(.93,.96,1.)*bright, vA*smoothstep(.5,.1,d)); }`
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
  setDensity(f) { this.points.geometry.setDrawRange(0, Math.floor(this.count * f)); }
  update(t, camera, height) {
    this.mat.uniforms.time.value = t;
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
    this.mat.uniforms.centre.value.copy(camera.position).addScaledVector(dir, 22);
    this.mat.uniforms.scale.value = height;
  }
}

export class Spray {
  constructor(scene, max = 2600) {
    this.max = max; this.i = 0;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max); this.data = new Float32Array(max * 2);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('data', new THREE.BufferAttribute(this.data, 2));
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 800 }, tint: { value: new THREE.Color(0xe8f0fc) } },
      vertexShader: `
        attribute vec2 data; uniform float scale; varying float vA;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.);
          gl_PointSize=min(data.x*scale/-mv.z,90.); vA=data.y*smoothstep(1.8,7.,-mv.z); gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `
        uniform vec3 tint; varying float vA;
        void main(){ vec2 q=gl_PointCoord-.5; float d=length(q);
          float a=vA*smoothstep(.5,.0,d+.07*sin(q.x*23.)*sin(q.y*19.)); if(a<.01) discard;
          gl_FragColor=vec4(tint,a); }`
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
  emit(p, vx, vy, vz, size = 0.4, alpha = 0.6) {
    const i = this.i = (this.i + 1) % this.max;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = 1; this.data[i * 2] = size; this.data[i * 2 + 1] = alpha;
  }
  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt * 1.15;
      const k = i * 3, drag = Math.exp(-2.2 * dt);
      this.vel[k] *= drag; this.vel[k + 2] *= drag; this.vel[k + 1] = this.vel[k + 1] * drag - 4.5 * dt;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      this.data[i * 2] += dt * 1.5;
      this.data[i * 2 + 1] *= Math.exp(-2.1 * dt);
      if (this.life[i] <= 0) this.data[i * 2 + 1] = 0;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.data.needsUpdate = true;
  }
  clear() { this.life.fill(0); this.data.fill(0); this.geo.attributes.data.needsUpdate = true; }
}

export class TyreTracks {
  constructor(scene, max = 1800) {
    this.max = max; this.i = 0; this.last = [null, null];
    this.pos = new Float32Array(max * 12);
    const idx = [];
    for (let i = 0; i < max; i++) { const a = i * 4; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setIndex(idx);
    this.geo = g;
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x4a5a78, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  add(wheel, p, rx, rz, on) {
    const prev = this.last[wheel];
    if (!on) { this.last[wheel] = null; return; }
    const w = 0.13;
    const cur = [p.x - rx * w, p.y + 0.035, p.z - rz * w, p.x + rx * w, p.y + 0.035, p.z + rz * w];
    if (!prev) { this.last[wheel] = { cur, x: p.x, z: p.z }; return; }
    const d = Math.hypot(p.x - prev.x, p.z - prev.z);
    if (d < 0.6) return;
    if (d < 4) {
      this.pos.set([...prev.cur, ...cur], this.i * 12);
      this.i = (this.i + 1) % this.max;
      this.geo.attributes.position.needsUpdate = true;
    }
    this.last[wheel] = { cur, x: p.x, z: p.z };
  }
  clear() { this.pos.fill(0); this.last = [null, null]; this.geo.attributes.position.needsUpdate = true; }
}

export function addHeadlights(car, night) {
  const g = new THREE.Group();
  const half = car.spec.len / 2;
  if (night) {
    for (const s of [-1, 1]) {
      const l = new THREE.SpotLight(0xfff1d6, 420, 110, 0.5, 0.55, 1.6);
      l.position.set(s * 0.5, 0.95, half + 0.1);
      l.target.position.set(s * 1.6, -0.6, half + 24);
      g.add(l, l.target);
    }
    const geo = new THREE.ConeGeometry(2.4, 15, 28, 1, true).translate(0, -7.5, 0).rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying float vZ; varying vec3 vN,vV; void main(){ vZ=position.z/15.; vec4 mv=modelViewMatrix*vec4(position,1.); vN=normalMatrix*normal; vV=-mv.xyz; gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `varying float vZ; varying vec3 vN,vV; void main(){ float f=abs(dot(normalize(vN),normalize(vV))); gl_FragColor=vec4(vec3(1.,.93,.75), .026*smoothstep(0.,.18,vZ)*pow(1.-clamp(vZ,0.,1.),1.6)*f*f); }`
    });
    for (const s of [-1, 1]) {
      const c = new THREE.Mesh(geo, mat);
      c.position.set(s * 0.52, 0.66, half); c.rotation.x = 0.04;
      g.add(c);
    }
  }
  car.body.add(g);
  return g;
}

const GradeShader = {
  uniforms: { tDiffuse: { value: null }, blur: { value: 0 }, flash: { value: 0 }, amount: { value: 1 }, vignette: { value: 1 }, grain: { value: 0 }, time: { value: 0 },
    temp: { value: 0 }, tint: { value: 0 }, contrast: { value: 0 }, sat: { value: 0 }, vib: { value: 0 }, shadows: { value: 0 }, highlights: { value: 0 }, lift: { value: 0 }, gamma: { value: 1 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  // Runs after OutputPass, so input is already tone mapped sRGB.
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float blur,flash,amount,vignette,grain,time,temp,tint,contrast,sat,vib,shadows,highlights,lift,gamma; varying vec2 vUv;
    const vec3 LUMA=vec3(.2126,.7152,.0722);
    void main(){
      vec2 c=vUv-vec2(.5,.52); float r=length(c);
      vec3 col;
      if(blur>.001){
        col=vec3(0.); float k=blur*smoothstep(.16,.7,r);
        for(int i=0;i<5;i++) col+=texture2D(tDiffuse, vUv-c*k*(float(i)/4.)*.075).rgb;
        col/=5.;
      } else col=texture2D(tDiffuse,vUv).rgb;
      vec3 src=col;
      vec3 wb=vec3(1.+.14*temp, 1.-.1*tint, 1.-.14*temp); wb/=dot(wb,LUMA);
      vec3 g=pow(pow(max(col,0.),vec3(2.2))*wb, vec3(1./2.2));
      g=pow(clamp(g*(1.-lift)+lift,0.,1.), vec3(1./gamma));
      float l=dot(g,LUMA);
      g+=shadows*.25*(1.-smoothstep(0.,.55,l))*(1.-g) + highlights*.25*smoothstep(.5,1.,l)*g;
      g=clamp(g,0.,1.);
      g=mix(g, g*g*(3.-2.*g), contrast);
      float mx=max(g.r,max(g.g,g.b)), mn=min(g.r,min(g.g,g.b));
      g=mix(vec3(dot(g,LUMA)), g, max(0.,(1.+sat)*(1.+vib*(1.-(mx-mn)))));
      col=mix(src, clamp(g,0.,1.), amount);
      col*=1.-smoothstep(.42,.95,r)*.42*vignette;
      col+=(fract(sin(dot(vUv+fract(time),vec2(12.9898,78.233)))*43758.5453)-.5)*grain*.04;
      col+=flash;
      gl_FragColor=vec4(col,1.);
    }`
};

export class Post {
  constructor(renderer, scene, camera) {
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    rt.depthTexture = new THREE.DepthTexture(1, 1);
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.lens = new LensPass(camera); this.lens.enabled = false;
    this.composer.addPass(this.lens);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.5, 0.92);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    this.enabled = true;
  }
  setSize(w, h, pr) { this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
  // MSAA samples of the scene buffer; lower on the performance tier.
  setSamples(n) {
    for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) if (t.samples !== n) { t.samples = n; t.dispose(); }
  }
  render() {
    this.grade.uniforms.time.value = performance.now() * .001;
    if (this.enabled) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}

// Tyre smoke: lit, turbulent puffs that roll, swell and rise.
export class Smoke extends Spray {
  constructor(scene, max = 500) {
    super(scene, max);
    this.mat.dispose();
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d'), img = x.createImageData(128, 128);
    for (let j = 0; j < 128; j++) for (let i = 0; i < 128; i++) {
      const u = i / 128, v = j / 128, d = Math.hypot(u - 0.5, v - 0.5) * 2;
      const n = fbm(u * 7, v * 7, 5, 7), a = Math.max(0, Math.min(1, (1 - d - (1 - n) * 0.55) * 2.2));
      const p = (j * 128 + i) * 4;
      img.data[p] = img.data[p + 1] = img.data[p + 2] = 120 + fbm(u * 12 + 3, v * 12, 4, 12) * 200; img.data[p + 3] = a * 255;
    }
    x.putImageData(img, 0, 0);
    this.mat = this.points.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 800 }, tint: { value: new THREE.Color(0xdfe6f0) }, map: { value: new THREE.CanvasTexture(c) } },
      vertexShader: `
        attribute vec2 data; uniform float scale; varying float vA; varying float vS;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.);
          gl_PointSize=min(data.x*scale/-mv.z,220.); vA=data.y*smoothstep(2.5,8.,-mv.z); vS=data.x; gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `
        uniform vec3 tint; uniform sampler2D map; varying float vA; varying float vS;
        void main(){ vec2 q=gl_PointCoord-.5; float a=vS*1.7; mat2 r=mat2(cos(a),-sin(a),sin(a),cos(a));
          vec4 t=texture2D(map, r*q+.5); float alpha=t.a*vA; if(alpha<.008) discard;
          gl_FragColor=vec4(tint*(.55+.6*t.r)*(1.08-.35*gl_PointCoord.y), alpha); }`
    });
  }
  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt * 0.6;
      const k = i * 3, drag = Math.exp(-1.6 * dt);
      this.vel[k] *= drag; this.vel[k + 2] *= drag; this.vel[k + 1] = this.vel[k + 1] * drag + 0.9 * dt;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      this.data[i * 2] += dt * 1.7;
      this.data[i * 2 + 1] = this.life[i] <= 0 ? 0 : this.data[i * 2 + 1] * Math.exp(-1.5 * dt);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.data.needsUpdate = true;
  }
}
