import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Bloom + vignette + grain + color grade + cel tint
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.55 },
    uGrain: { value: 0.05 },
    uNight: { value: 0 },
    uDamage: { value: 0 },
    uSlow: { value: 0 }
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uVignette; uniform float uGrain;
    uniform float uNight; uniform float uDamage; uniform float uSlow;
    varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
    void main(){
      vec2 uv = vUv;
      // subtle chromatic aberration when slow-mo
      float ca = uSlow * 0.003;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + vec2(ca, 0.0)).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - vec2(ca, 0.0)).b;
      // anime color grade: lift shadows toward teal at night, warm highlights
      vec3 shadowTint = mix(vec3(0.02,0.03,0.06), vec3(0.0,0.02,0.06), uNight);
      col = col + shadowTint * (1.0 - col);
      col = pow(col, vec3(0.96, 0.98, 1.0));
      // saturation boost
      float l = dot(col, vec3(0.299,0.587,0.114));
      col = mix(vec3(l), col, 1.18);
      // vignette
      vec2 d = uv - 0.5;
      float vig = 1.0 - dot(d,d) * uVignette * 2.2;
      col *= clamp(vig, 0.0, 1.0);
      // grain
      float g = hash(uv * vec2(1920.0,1080.0) + fract(uTime)*7.0) - 0.5;
      col += g * uGrain;
      // damage red pulse
      col = mix(col, vec3(0.6,0.05,0.08), uDamage * (0.5 - dot(d,d)) * 1.2);
      // slow-mo cool tint
      col = mix(col, col * vec3(0.85,0.95,1.15), uSlow * 0.5);
      gl_FragColor = vec4(col, 1.0);
    }`
};

export class PostFX {
  constructor(renderer, scene, camera, quality) {
    this.renderer = renderer;
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.42, 0.65, 0.85);
    this.composer.addPass(this.bloom);
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    this.output = new OutputPass();
    this.composer.addPass(this.output);
    this.setQuality(quality);
  }
  setQuality(q) {
    this.bloom.enabled = q !== 'low';
    this.bloom.strength = q === 'high' ? 0.55 : 0.42;
    this.grade.uniforms.uGrain.value = q === 'low' ? 0.03 : 0.05;
  }
  setSize(w, h) { this.composer.setSize(w, h); }
  render(dt, time, night, damage, slow) {
    this.grade.uniforms.uTime.value = time;
    this.grade.uniforms.uNight.value = night;
    this.grade.uniforms.uDamage.value = damage;
    this.grade.uniforms.uSlow.value = slow;
    this.composer.render(dt);
  }
}
