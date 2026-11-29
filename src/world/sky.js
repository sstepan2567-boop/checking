import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/utils.js';

// Day/night + weather controller. The physical sky (scattering, volumetric clouds, stars,
// Milky Way, sun/moon) lives in the valley renderer; this drives it and keeps rain particles.
export class Sky {
  constructor(scene, renderer, valley) {
    this.scene = scene;
    this.valley = valley;
    this.hour = 17.6;
    this.dayLength = 480;
    this.weather = 'clear';
    this.weatherT = 0;
    this.rainAmount = 0;
    this.fogAmount = 0;
    this._nextWeather = 90 + Math.random() * 120;
    this.lightning = 0;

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
    this.rain.visible = false;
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

    this.lightning = Math.max(0, this.lightning - dt * 3);
    if (this.weather === 'rain' && Math.random() < dt * 0.05) {
      this.lightning = 1;
      if (audio) audio.sfx('thunderEnv');
    }

    this.valley.setHour(this.hour);
    this.valley.setWeather(this.rainAmount, this.fogAmount);

    this.rainMat.opacity = this.rainAmount * 0.55;
    this.rain.visible = this.rainAmount > 0.02;
    if (this.rain.visible && playerPos) {
      this.rain.position.set(playerPos.x, playerPos.y, playerPos.z);
      const p = this._rainPos;
      for (let i = 0; i < p.length; i += 3) {
        p[i + 1] -= dt * 32;
        if (p[i + 1] < -2) { p[i + 1] = 38; p[i] = (Math.random() - 0.5) * 90; p[i + 2] = (Math.random() - 0.5) * 90; }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
    return this.night;
  }
}
