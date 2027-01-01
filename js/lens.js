// One depth-based pass: ambient occlusion, 22 mm f/1.4 depth of field and 1/60 s shutter motion blur.
import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const shader = {
  uniforms: {
    tDiffuse: { value: null }, tDepth: { value: null },
    projInv: { value: new THREE.Matrix4() }, camWorld: { value: new THREE.Matrix4() }, prevViewProj: { value: new THREE.Matrix4() },
    focus: { value: 7 }, shutter: { value: 0 }, subject: { value: new THREE.Vector3() }, px: { value: new THREE.Vector2(1, 1) }, projY: { value: 2 }
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse,tDepth; uniform mat4 projInv,camWorld,prevViewProj; uniform float focus,shutter,projY; uniform vec3 subject; uniform vec2 px; varying vec2 vUv;
    vec3 viewAt(vec2 uv){ float d=texture2D(tDepth,uv).x; vec4 p=projInv*vec4(uv*2.-1., d*2.-1., 1.); return p.xyz/p.w; }
    // circle of confusion as a fraction of frame width, 36 mm sensor
    float coc(float dist){ return min(.0096/focus*abs(1.-focus/max(dist,.3)), .004); }
    void main(){
      float depth=texture2D(tDepth,vUv).x;
      vec3 P=viewAt(vUv); float dist=-P.z;
      float ang=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))*6.2831;
      // motion: where this world point was on screen last frame
      vec3 W=(camWorld*vec4(P,1.)).xyz;
      vec4 q=prevViewProj*vec4(W,1.);
      vec2 vel=(vUv-(q.xy/q.w*.5+.5))*shutter;
      vel*=smoothstep(2.6,3.8,distance(W,subject)); // the car travels with the camera
      float len=length(vel); if(len>.03) vel*=.03/len;
      float r=depth<1. ? coc(dist) : coc(1000.);
      vec3 col=vec3(0.);
      for(int i=0;i<10;i++){
        float f=(float(i)+.5)/10.; float a=ang+float(i)*2.399963;
        vec2 disk=vec2(cos(a),sin(a)*px.y/px.x)*r*sqrt(f)*.5;
        col+=texture2D(tDiffuse, vUv+disk+vel*(f-.5)).rgb;
      }
      col/=10.;
      // occlusion from the depth buffer
      if(depth<1. && dist<70.){
        vec3 N=normalize(cross(dFdx(P),dFdy(P)));
        float radius=.9, occ=0.;
        float scr=min(radius*projY*.5/dist, .09);
        for(int i=0;i<12;i++){
          float f=(float(i)+1.)/12.; float a=ang+float(i)*2.399963;
          vec2 o=vec2(cos(a)*px.x/px.y, sin(a))*scr*f;
          vec3 v=viewAt(vUv+o)-P; float l=length(v);
          occ+=max(0., dot(N,v/max(l,1e-4))-.12)*smoothstep(radius*1.6,radius*.4,l);
        }
        col*=1.-clamp(occ/12.*2.1,0.,.65)*(1.-smoothstep(35.,70.,dist));
      }
      gl_FragColor=vec4(col,1.);
    }`
};

export class LensPass extends ShaderPass {
  constructor(camera) {
    super(shader);
    this.camera = camera; this.dt = 1 / 60; this.prev = new THREE.Matrix4(); this.motion = true; this.has = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.uniforms, cam = this.camera;
    const now = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    u.tDepth.value = readBuffer.depthTexture;
    u.projInv.value.copy(cam.projectionMatrixInverse); u.camWorld.value.copy(cam.matrixWorld);
    u.prevViewProj.value.copy(this.has ? this.prev : now);
    u.shutter.value = this.motion ? Math.min(1, (1 / 60) / Math.max(this.dt, 1e-3)) : 0;
    u.projY.value = cam.projectionMatrix.elements[5];
    u.px.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    super.render(renderer, writeBuffer, readBuffer);
    this.prev.copy(now); this.has = true;
  }
}
