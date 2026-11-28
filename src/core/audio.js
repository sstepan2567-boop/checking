// Fully procedural Web Audio: folk-style generative music + SFX. No audio files.
import { rand, pick } from './utils.js';

const HIRAJOSHI = [0, 2, 3, 7, 8]; // in-scale pentatonic
const RYUKYU = [0, 4, 5, 7, 11];
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.musicVol = 0.55; this.sfxVol = 0.8;
    this.mode = 'menu';
    this._timer = null; this._beat = 0;
    this._rain = null; this._wind = null;
    this.started = false;
  }
  init() {
    if (this.ctx) return;
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const c = this.ctx;
      this.master = c.createGain(); this.master.gain.value = 0.9;
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -18; comp.ratio.value = 6;
      this.master.connect(comp); comp.connect(c.destination);
      this.musicBus = c.createGain(); this.musicBus.gain.value = this.musicVol; this.musicBus.connect(this.master);
      this.sfxBus = c.createGain(); this.sfxBus.gain.value = this.sfxVol; this.sfxBus.connect(this.master);
      // simple reverb via feedback delay network (cheap)
      this.verb = c.createGain(); this.verb.gain.value = 0.25;
      const d1 = c.createDelay(1); d1.delayTime.value = 0.21;
      const d2 = c.createDelay(1); d2.delayTime.value = 0.33;
      const fb = c.createGain(); fb.gain.value = 0.35;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
      this.verb.connect(d1); d1.connect(lp); lp.connect(d2); d2.connect(fb); fb.connect(d1);
      lp.connect(this.master);
      this.started = true;
    } catch { this.ctx = null; }
  }
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }
  setVolumes(m, s) {
    this.musicVol = m; this.sfxVol = s;
    if (this.ctx) { this.musicBus.gain.value = m; this.sfxBus.gain.value = s; }
  }
  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode; this._beat = 0;
  }
  start() {
    if (!this.ctx || this._timer) return;
    const tick = () => {
      if (!this.ctx) return;
      this._schedule();
      const bpm = this.mode === 'combat' ? 132 : this.mode === 'night' ? 66 : 84;
      this._timer = setTimeout(tick, (60 / bpm) * 1000 * 0.5);
    };
    tick();
  }
  stop() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } }

  // ---------- music ----------
  _schedule() {
    const c = this.ctx, t = c.currentTime + 0.05;
    const b = this._beat++;
    const night = this.mode === 'night' || this.mode === 'menu';
    const combat = this.mode === 'combat';
    const scale = night ? HIRAJOSHI : RYUKYU;
    const root = night ? 220 : 261.6; // A3 / C4
    // koto pluck melody on most beats
    if (b % 2 === 0 || (combat && Math.random() < 0.7)) {
      const deg = pick(scale);
      const oct = Math.random() < 0.3 ? 2 : 1;
      this._pluck(root * oct * Math.pow(2, deg / 12), t, night ? 0.16 : 0.13);
    }
    // shakuhachi long tone every 8 beats
    if (b % 16 === 4 && !combat) {
      const deg = pick(scale);
      this._flute(root * 2 * Math.pow(2, deg / 12), t, 1.6, 0.07);
    }
    // taiko
    if (combat ? (b % 2 === 0) : (b % 8 === 0)) this._taiko(t, combat ? 0.5 : 0.3);
    if (combat && b % 4 === 2) this._taiko(t + 0.12, 0.25, 180);
    // bass drone
    if (b % 16 === 0) this._drone(root / 2, t, 3.2, night ? 0.08 : 0.05);
  }
  _pluck(freq, t, vol) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = 'triangle';
    const o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.value = freq * 2.01;
    o.frequency.setValueAtTime(freq * 1.02, t);
    o.frequency.exponentialRampToValueAtTime(freq, t + 0.06);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    const g2 = c.createGain(); g2.gain.value = 0.35;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(freq * 8, t);
    f.frequency.exponentialRampToValueAtTime(freq * 2, t + 0.5);
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(f);
    f.connect(this.musicBus); f.connect(this.verb);
    o.start(t); o2.start(t); o.stop(t + 1.2); o2.stop(t + 1.2);
  }
  _flute(freq, t, dur, vol) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
    const vib = c.createOscillator(); vib.frequency.value = 5.2;
    const vibG = c.createGain(); vibG.gain.value = freq * 0.012;
    vib.connect(vibG); vibG.connect(o.frequency);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.35);
    g.gain.setValueAtTime(vol, t + dur - 0.5);
    g.gain.linearRampToValueAtTime(0, t + dur);
    // breath noise
    const n = this._noise(dur); const ng = c.createGain(); ng.gain.value = vol * 0.35;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = freq * 2; nf.Q.value = 2;
    n.connect(nf); nf.connect(ng); ng.connect(g);
    o.connect(g); g.connect(this.musicBus); g.connect(this.verb);
    o.start(t); vib.start(t); o.stop(t + dur); vib.stop(t + dur);
  }
  _taiko(t, vol, freq = 90) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.8, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.6, t + 0.18);
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
    o.connect(g); g.connect(this.musicBus);
    const n = this._noise(0.1); const ng = c.createGain(); ng.gain.value = vol * 0.4;
    const nf = c.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 900;
    n.connect(nf); nf.connect(ng); ng.connect(this.musicBus);
    o.start(t); o.stop(t + 0.5);
  }
  _drone(freq, t, dur, vol) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 300;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.8);
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(f); f.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + dur);
  }
  _noise(dur) {
    const c = this.ctx;
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(); src.buffer = buf; src.start();
    return src;
  }

  // ---------- SFX ----------
  sfx(name, opt = {}) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime;
    const v = (opt.vol ?? 1);
    switch (name) {
      case 'swing': {
        const n = this._noise(0.22);
        const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.4;
        f.frequency.setValueAtTime(600, t); f.frequency.exponentialRampToValueAtTime(3200, t + 0.12);
        const g = c.createGain(); g.gain.setValueAtTime(0.32 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
        n.connect(f); f.connect(g); g.connect(this.sfxBus); break;
      }
      case 'hit': {
        const o = c.createOscillator(); o.type = 'square';
        o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(60, t + 0.12);
        const g = c.createGain(); g.gain.setValueAtTime(0.35 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
        o.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.16);
        const n = this._noise(0.08); const ng = c.createGain(); ng.gain.value = 0.25 * v;
        const nf = c.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 1500;
        n.connect(nf); nf.connect(ng); ng.connect(this.sfxBus); break;
      }
      case 'crit': {
        this.sfx('hit', { vol: 1.2 });
        const o = c.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(1200, t); o.frequency.exponentialRampToValueAtTime(2400, t + 0.08);
        const g = c.createGain(); g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
        o.connect(g); g.connect(this.verb); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.5); break;
      }
      case 'parry': {
        const o = c.createOscillator(); o.type = 'triangle';
        o.frequency.setValueAtTime(2600, t); o.frequency.exponentialRampToValueAtTime(1400, t + 0.25);
        const g = c.createGain(); g.gain.setValueAtTime(0.35 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
        o.connect(g); g.connect(this.sfxBus); g.connect(this.verb); o.start(t); o.stop(t + 0.45); break;
      }
      case 'dodge': {
        const n = this._noise(0.18);
        const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(2400, t);
        f.frequency.exponentialRampToValueAtTime(400, t + 0.16); f.Q.value = 0.8;
        const g = c.createGain(); g.gain.setValueAtTime(0.2 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
        n.connect(f); f.connect(g); g.connect(this.sfxBus); break;
      }
      case 'skill': {
        const kind = opt.kind || 'water';
        if (kind === 'flame') {
          const n = this._noise(0.7); const f = c.createBiquadFilter(); f.type = 'lowpass';
          f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(2600, t + 0.15);
          f.frequency.exponentialRampToValueAtTime(200, t + 0.65);
          const g = c.createGain(); g.gain.setValueAtTime(0.45 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
          n.connect(f); f.connect(g); g.connect(this.sfxBus);
        } else if (kind === 'thunder') {
          const n = this._noise(0.4); const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2000;
          const g = c.createGain(); g.gain.setValueAtTime(0.5 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
          n.connect(f); f.connect(g); g.connect(this.sfxBus);
          const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(180, t);
          o.frequency.exponentialRampToValueAtTime(40, t + 0.3);
          const og = c.createGain(); og.gain.setValueAtTime(0.3 * v, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
          o.connect(og); og.connect(this.sfxBus); o.start(t); o.stop(t + 0.4);
        } else {
          const n = this._noise(0.5); const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
          f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(1800, t + 0.2);
          f.frequency.exponentialRampToValueAtTime(300, t + 0.48);
          const g = c.createGain(); g.gain.setValueAtTime(0.35 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
          n.connect(f); f.connect(g); g.connect(this.sfxBus); g.connect(this.verb);
        }
        break;
      }
      case 'growl': {
        const o = c.createOscillator(); o.type = 'sawtooth';
        o.frequency.setValueAtTime(rand(70, 110), t); o.frequency.linearRampToValueAtTime(rand(45, 65), t + 0.5);
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500;
        const g = c.createGain(); g.gain.setValueAtTime(0.28 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
        o.connect(f); f.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.65); break;
      }
      case 'demonDie': {
        const o = c.createOscillator(); o.type = 'sawtooth';
        o.frequency.setValueAtTime(300, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.9);
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(1600, t);
        f.frequency.exponentialRampToValueAtTime(120, t + 0.9);
        const g = c.createGain(); g.gain.setValueAtTime(0.35 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1);
        o.connect(f); f.connect(g); g.connect(this.sfxBus); g.connect(this.verb); o.start(t); o.stop(t + 1.05);
        const n = this._noise(0.9); const ng = c.createGain(); ng.gain.setValueAtTime(0.15, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
        const nf = c.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 3000;
        n.connect(nf); nf.connect(ng); ng.connect(this.sfxBus); break;
      }
      case 'coin': {
        [1568, 2093].forEach((fr, i) => {
          const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = fr;
          const g = c.createGain(); g.gain.setValueAtTime(0.18, t + i * 0.07);
          g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.07 + 0.25);
          o.connect(g); g.connect(this.sfxBus); o.start(t + i * 0.07); o.stop(t + i * 0.07 + 0.3);
        }); break;
      }
      case 'ui': {
        const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = 880;
        const g = c.createGain(); g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
        o.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.12); break;
      }
      case 'quest': {
        [523, 659, 784, 1047].forEach((fr, i) => {
          const o = c.createOscillator(); o.type = 'triangle'; o.frequency.value = fr;
          const g = c.createGain(); g.gain.setValueAtTime(0.16, t + i * 0.12);
          g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.12 + 0.5);
          o.connect(g); g.connect(this.sfxBus); g.connect(this.verb); o.start(t + i * 0.12); o.stop(t + i * 0.12 + 0.55);
        }); break;
      }
      case 'hurt': {
        const o = c.createOscillator(); o.type = 'square';
        o.frequency.setValueAtTime(160, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.2);
        const g = c.createGain(); g.gain.setValueAtTime(0.3 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        o.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.3); break;
      }
      case 'jump': {
        const o = c.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(300, t); o.frequency.exponentialRampToValueAtTime(600, t + 0.12);
        const g = c.createGain(); g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
        o.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + 0.16); break;
      }
      case 'step': {
        const n = this._noise(0.05); const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500;
        const g = c.createGain(); g.gain.setValueAtTime(0.08 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
        n.connect(f); f.connect(g); g.connect(this.sfxBus); break;
      }
      case 'train': {
        const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 311;
        const o2 = c.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = 415;
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1200;
        const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16, t + 0.15);
        g.gain.linearRampToValueAtTime(0, t + 1.4);
        o.connect(f); o2.connect(f); f.connect(g); g.connect(this.sfxBus); g.connect(this.verb);
        o.start(t); o2.start(t); o.stop(t + 1.5); o2.stop(t + 1.5); break;
      }
      case 'horse': {
        for (let i = 0; i < 2; i++) {
          const n = this._noise(0.06); const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700;
          const g = c.createGain(); g.gain.setValueAtTime(0.14, t + i * 0.12); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.12 + 0.06);
          n.connect(f); f.connect(g); g.connect(this.sfxBus);
        } break;
      }
      case 'thunderEnv': {
        const n = this._noise(1.6); const f = c.createBiquadFilter(); f.type = 'lowpass';
        f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(80, t + 1.4);
        const g = c.createGain(); g.gain.setValueAtTime(0.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.5);
        n.connect(f); f.connect(g); g.connect(this.sfxBus); break;
      }
      case 'burn': {
        const n = this._noise(1.2); const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.6;
        f.frequency.setValueAtTime(800, t); f.frequency.linearRampToValueAtTime(2400, t + 1);
        const g = c.createGain(); g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
        n.connect(f); f.connect(g); g.connect(this.sfxBus); break;
      }
    }
  }
  setRain(on) {
    if (!this.ctx) return;
    if (on && !this._rain) {
      const c = this.ctx;
      const len = c.sampleRate * 2;
      const buf = c.createBuffer(1, len, c.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = c.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3000; f.Q.value = 0.4;
      const g = c.createGain(); g.gain.value = 0;
      g.gain.linearRampToValueAtTime(0.12, c.currentTime + 2);
      src.connect(f); f.connect(g); g.connect(this.sfxBus);
      src.start();
      this._rain = { src, g };
    } else if (!on && this._rain) {
      const { src, g } = this._rain;
      g.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 1.5);
      setTimeout(() => { try { src.stop(); } catch { /* noop */ } }, 1700);
      this._rain = null;
    }
  }
}
