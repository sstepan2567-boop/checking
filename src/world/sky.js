import * as THREE from 'three';
import { clamp, lerp, smoothstep, hexLerp } from '../core/utils.js';

// Day/night cycle + weather (rain, fog) + sky dome + stars + sun/moon.
export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.hour = 17.6; // start at dusk
    this.dayLength = 480; // seconds per full day
    this.weather = 'clear'; // clear | rain | fog
    this.weatherT = 0;
    this.rainAmount = 0;
    this.fogAmount = 0;
    this._nextWeather = 90 + Math.random() * 120;
    this.lightning = 0;

    // dome
    this.uniforms = {
      uHour: { value: this.hour },
      uRain: { value: 0 },
      uFog: { value: 0 },
      uFlash: { value: 0 }
    };
    const domeGeo = new THREE.SphereGeometry(640, 24, 14);
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: this.uniforms,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        uniform float uHour; uniform float uRain; uniform float uFog; uniform float uFlash;
        varying vec3 vDir;
        vec3 palette(float h){
          // night -> dawn -> day -> dusk
          vec3 night = vec3(0.03,0.04,0.10);
          vec3 dawn  = vec3(0.95,0.52,0.35);
          vec3 day   = vec3(0.45,0.68,0.92);
          vec3 dusk  = vec3(0.85,0.38,0.32);
          float t = h;
          if(t < 5.0) return night;
          if(t < 7.0) return mix(night, dawn, (t-5.0)/2.0);
          if(t < 9.0) return mix(dawn, day, (t-7.0)/2.0);
          if(t < 16.5) return day;
          if(t < 18.5) return mix(day, dusk, (t-16.5)/2.0);
          if(t < 20.5) return mix(dusk, night, (t-18.5)/2.0);
          return night;
        }
        float hash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
        void main(){
          float h = clamp(vDir.y, -0.1, 1.0);
          vec3 top = palette(uHour);
          vec3 horizon = mix(top, vec3(0.82,0.78,0.72), 0.22);
          float night = 1.0 - smoothstep(5.5, 7.5, uHour) + smoothstep(18.0, 20.0, uHour);
          night = clamp(night, 0.0, 1.0);
          horizon = mix(horizon, vec3(0.08,0.09,0.16), night*0.8);
          vec3 col = mix(horizon, top, smoothstep(0.0, 0.45, h));
          // sun
          float sunA = (uHour-6.0)/12.0*3.14159;
          vec3 sunDir = normalize(vec3(cos(sunA)*0.6, sin(sunA), 0.35));
          float sd = max(dot(vDir, sunDir), 0.0);
          col += vec3(1.0,0.85,0.6)*pow(sd, 220.0)*2.2*(1.0-night);
          col += vec3(1.0,0.6,0.35)*pow(sd, 8.0)*0.25*(1.0-night);
          // moon
          vec3 moonDir = normalize(vec3(-cos(sunA)*0.6, max(0.2,-sin(sunA)), -0.3));
          float md = max(dot(vDir, moonDir), 0.0);
          col += vec3(0.85,0.9,1.0)*pow(md, 600.0)*1.6*night;
          col += vec3(0.4,0.5,0.7)*pow(md, 24.0)*0.12*night;
          // stars
          if(night > 0.3 && h > 0.02){
            vec3 sp = floor(vDir*160.0);
            float s = hash(sp);
            if(s > 0.997){
              float tw = 0.6+0.4*sin(uHour*40.0+s*90.0);
              col += vec3(0.9,0.95,1.0)*tw*night*smoothstep(0.02,0.2,h);
            }
          }
          // clouds (procedural bands)
          float cl = sin(vDir.x*6.0+uHour*0.3)*sin(vDir.z*5.0-uHour*0.2);
          cl = smoothstep(0.45,0.9,cl)*smoothstep(0.05,0.35,h);
          col = mix(col, mix(vec3(0.95), vec3(0.12,0.12,0.18), night), cl*(0.25+uRain*0.6));
          // weather grey
          col = mix(col, vec3(0.42,0.45,0.5)*(1.0-night*0.75), uRain*0.65);
          col = mix(col, vec3(0.6,0.62,0.65)*(1.0-night*0.7), uFog*0.5);
          col += vec3(0.9,0.92,1.0)*uFlash;
          gl_FragColor = vec4(col, 1.0);
        }`
    });
    this.dome = new THREE.Mesh(domeGeo, domeMat);
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    // lights
    this.sun = new THREE.DirectionalLight(0xfff2d8, 2.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 220;
    const s = 70;
    this.sun.shadow.camera.left = -s; this.sun.shadow.camera.right = s;
    this.sun.shadow.camera.top = s; this.sun.shadow.camera.bottom = -s;
    this.sun.shadow.bias = -0.0015;
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.moon = new THREE.DirectionalLight(0x8fa8ff, 0.0);
    scene.add(this.moon); scene.add(this.moon.target);
    this.hemi = new THREE.HemisphereLight(0xbdd4ff, 0x3a3228, 0.7);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0x404060, 0.25);
    scene.add(this.ambient);

    scene.fog = new THREE.FogExp2(0x9ab5cf, 0.0028);
    this.fog = scene.fog;

    // rain particles
    const N = 1400;
    const rg = new THREE.BufferGeometry();
    const rp = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      rp[i * 3] = (Math.random() - 0.5) * 90;
      rp[i * 3 + 1] = Math.random() * 40;
      rp[i * 3 + 2] = (Math.random() - 0.5) * 90;
    }
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rainMat = new THREE.PointsMaterial({ color: 0xaac4dd, size: 0.12, transparent: true, opacity: 0, depthWrite: false });
    this.rain = new THREE.Points(rg, this.rainMat);
    this.rain.frustumCulled = false;
    scene.add(this.rain);
    this._rainPos = rp;
  }

  get night() {
    const h = this.hour;
    return clamp((1 - smoothstep(5.2, 6.8, h)) + smoothstep(18.2, 19.8, h), 0, 1);
  }
  get isDay() { return this.hour > 6.5 && this.hour < 18.0; }
  get sunUp() { return this.hour > 5.8 && this.hour < 18.6; }

  setWeather(w) { this.weather = w; }

  update(dt, playerPos, audio) {
    this.hour = (this.hour + dt * 24 / this.dayLength) % 24;
    this.uniforms.uHour.value = this.hour;
    this._nextWeather -= dt;
    if (this._nextWeather <= 0) {
      const r = Math.random();
      this.weather = r < 0.55 ? 'clear' : r < 0.8 ? 'rain' : 'fog';
      this._nextWeather = 80 + Math.random() * 140;
      if (audio) audio.setRain(this.weather === 'rain');
    }
    const targetRain = this.weather === 'rain' ? 1 : 0;
    const targetFog = this.weather === 'fog' ? 1 : 0;
    this.rainAmount = lerp(this.rainAmount, targetRain, dt * 0.4);
    this.fogAmount = lerp(this.fogAmount, targetFog, dt * 0.4);
    this.uniforms.uRain.value = this.rainAmount;
    this.uniforms.uFog.value = this.fogAmount;

    // lightning
    this.lightning = Math.max(0, this.lightning - dt * 3);
    if (this.weather === 'rain' && Math.random() < dt * 0.05) {
      this.lightning = 1;
      if (audio) audio.sfx('thunderEnv');
    }
    this.uniforms.uFlash.value = this.lightning * 0.6;

    const n = this.night;
    const sunA = (this.hour - 6) / 12 * Math.PI;
    const sunY = Math.sin(sunA);
    const sunX = Math.cos(sunA) * 0.6;
    this.sun.position.set(playerPos.x + sunX * 120, Math.max(8, sunY * 140), playerPos.z + 45);
    this.sun.target.position.set(playerPos.x, playerPos.y, playerPos.z);
    const dayStrength = clamp(sunY * 1.6, 0, 1) * (1 - this.rainAmount * 0.6) * (1 - this.fogAmount * 0.4);
    this.sun.intensity = dayStrength * 2.2 + this.lightning * 1.5;
    this.sun.color.setHex(hexLerp(0xffe8c0, 0xff9a50, clamp(1 - sunY * 2, 0, 1)));
    this.sun.castShadow = dayStrength > 0.08;
    this.moon.intensity = n * 0.35;
    this.moon.position.set(playerPos.x - sunX * 100, 90, playerPos.z - 40);
    this.moon.target.position.copy(playerPos);
    this.hemi.intensity = lerp(0.75, 0.16, n) * (1 - this.rainAmount * 0.3) + this.lightning * 0.8;
    this.ambient.intensity = lerp(0.22, 0.1, n) + this.lightning * 0.5;
    this.ambient.color.setHex(hexLerp(0x404060, 0x1a1a30, n));

    // fog color/density
    const fogDay = 0x9ab5cf, fogNight = 0x0a0c18, fogRain = 0x6a7480;
    let fc = hexLerp(fogDay, fogNight, n);
    fc = hexLerp(fc, fogRain, this.rainAmount * 0.6);
    this.fog.color.setHex(fc);
    this.fog.density = 0.0026 + n * 0.0012 + this.fogAmount * 0.006 + this.rainAmount * 0.002;
    this.renderer.setClearColor(fc);

    // dome follows camera
    this.dome.position.copy(playerPos);

    // rain follows player
    this.rainMat.opacity = this.rainAmount * 0.55;
    this.rain.visible = this.rainAmount > 0.02;
    if (this.rain.visible) {
      this.rain.position.set(playerPos.x, playerPos.y, playerPos.z);
      const p = this._rainPos;
      for (let i = 0; i < p.length; i += 3) {
        p[i + 1] -= dt * 32;
        if (p[i + 1] < -2) { p[i + 1] = 38; p[i] = (Math.random() - 0.5) * 90; p[i + 2] = (Math.random() - 0.5) * 90; }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
    return n;
  }
}
