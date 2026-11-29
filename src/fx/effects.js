import * as THREE from 'three';
import { rand, TAU } from '../core/utils.js';

// Pooled particle systems: sparks, petals, fireflies, smoke, slash trails, water/fire ribbons.
const MAX_SPARKS = 600;
const MAX_PETALS = 260;
const MAX_FIREFLIES = 0; // night fireflies are provided by the valley renderer's mote layer

export class Effects {
  constructor(scene, quality) {
    this.scene = scene;
    this.quality = quality;
    this.time = 0;
    // sparks pool
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkPos = new Float32Array(MAX_SPARKS * 3);
    for (let i = 0; i < MAX_SPARKS; i++) this.sparkPos[i * 3 + 1] = -999;
    this.sparkCol = new Float32Array(MAX_SPARKS * 3);
    this.sparkVel = new Float32Array(MAX_SPARKS * 3);
    this.sparkLife = new Float32Array(MAX_SPARKS);
    this.sparkMax = new Float32Array(MAX_SPARKS);
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparkGeo.setAttribute('color', new THREE.BufferAttribute(this.sparkCol, 3));
    this.sparkMat = new THREE.PointsMaterial({ size: 0.16, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending });
    this.sparks = new THREE.Points(this.sparkGeo, this.sparkMat);
    this.sparks.frustumCulled = false;
    scene.add(this.sparks);
    this._sparkCursor = 0;

    // petals (sakura drift)
    const pg = new THREE.BufferGeometry();
    this.petalPos = new Float32Array(MAX_PETALS * 3);
    this.petalSeed = new Float32Array(MAX_PETALS);
    for (let i = 0; i < MAX_PETALS; i++) {
      this.petalPos[i * 3] = rand(-160, 160);
      this.petalPos[i * 3 + 1] = rand(0, 16);
      this.petalPos[i * 3 + 2] = rand(-160, 160);
      this.petalSeed[i] = Math.random() * TAU;
    }
    pg.setAttribute('position', new THREE.BufferAttribute(this.petalPos, 3));
    this.petalMat = new THREE.PointsMaterial({ color: 0xf5b8cc, size: 0.22, transparent: true, opacity: 0.85, depthWrite: false });
    this.petals = new THREE.Points(pg, this.petalMat);
    this.petals.frustumCulled = false;
    scene.add(this.petals);

    // fireflies
    const fg = new THREE.BufferGeometry();
    this.ffPos = new Float32Array(MAX_FIREFLIES * 3);
    this.ffSeed = new Float32Array(MAX_FIREFLIES);
    for (let i = 0; i < MAX_FIREFLIES; i++) {
      this.ffPos[i * 3] = rand(-200, 200);
      this.ffPos[i * 3 + 1] = rand(0.5, 3);
      this.ffPos[i * 3 + 2] = rand(-200, 200);
      this.ffSeed[i] = Math.random() * TAU;
    }
    fg.setAttribute('position', new THREE.BufferAttribute(this.ffPos, 3));
    this.ffMat = new THREE.PointsMaterial({ color: 0xd8ff90, size: 0.18, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.fireflies = new THREE.Points(fg, this.ffMat);
    this.fireflies.frustumCulled = false;
    scene.add(this.fireflies);

    // slash trail ribbons (pooled meshes)
    this.trails = [];
    this.trailPool = [];
    for (let i = 0; i < 10; i++) {
      const geo = new THREE.PlaneGeometry(1, 1, 8, 1);
      const mat = new THREE.MeshBasicMaterial({ color: 0x6fd8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.frustumCulled = false;
      scene.add(m);
      this.trailPool.push(m);
    }
    // shockwave rings
    this.rings = [];
    for (let i = 0; i < 8; i++) {
      const geo = new THREE.RingGeometry(0.8, 1, 32);
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const m = new THREE.Mesh(geo, mat);
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      scene.add(m);
      this.rings.push({ mesh: m, life: -1, max: 0.5, scale: 1 });
    }
    // floating damage texts via sprites
    this.dmgSprites = [];
    this._dmgCanvas = document.createElement('canvas');
    this._dmgCanvas.width = 128; this._dmgCanvas.height = 64;
  }

  burst(x, y, z, color, count = 14, speed = 5, life = 0.5, up = 2) {
    const c = new THREE.Color(color);
    for (let n = 0; n < count; n++) {
      const i = this._sparkCursor;
      this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;
      this.sparkPos[i * 3] = x; this.sparkPos[i * 3 + 1] = y; this.sparkPos[i * 3 + 2] = z;
      const a = Math.random() * TAU, e = rand(-0.4, 1);
      const sp = speed * rand(0.4, 1);
      this.sparkVel[i * 3] = Math.cos(a) * sp;
      this.sparkVel[i * 3 + 1] = e * sp + up;
      this.sparkVel[i * 3 + 2] = Math.sin(a) * sp;
      this.sparkLife[i] = life * rand(0.6, 1.2);
      this.sparkMax[i] = this.sparkLife[i];
      this.sparkCol[i * 3] = c.r; this.sparkCol[i * 3 + 1] = c.g; this.sparkCol[i * 3 + 2] = c.b;
    }
  }

  slashTrail(from, to, color, width = 0.5, life = 0.28) {
    const m = this.trailPool.find(t => !t.visible);
    if (!m) return;
    const dir = new THREE.Vector3().subVectors(to, from);
    const len = dir.length();
    if (len < 0.01) return;
    m.visible = true;
    m.material.color.setHex(color);
    m.material.opacity = 0.85;
    m.position.copy(from).add(to).multiplyScalar(0.5);
    m.scale.set(len, width, 1);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.normalize());
    // random roll for variety
    m.rotateX(rand(0, TAU));
    this.trails.push({ mesh: m, life, max: life });
  }

  ring(x, y, z, color, scale = 4, life = 0.5) {
    const r = this.rings.find(r => r.life < 0);
    if (!r) return;
    r.life = 0; r.max = life; r.scale = scale;
    r.mesh.visible = true;
    r.mesh.position.set(x, y + 0.1, z);
    r.mesh.material.color.setHex(color);
    r.mesh.material.opacity = 0.8;
    r.mesh.scale.setScalar(0.5);
  }

  damageText(x, y, z, text, color = '#ffd93c') {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const g = c.getContext('2d');
    g.clearRect(0, 0, 128, 64);
    g.font = 'bold 34px sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 6;
    g.strokeText(text, 64, 32);
    g.fillStyle = color;
    g.fillText(text, 64, 32);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const s = new THREE.Sprite(mat);
    s.position.set(x, y, z);
    s.scale.set(1.6, 0.8, 1);
    this.scene.add(s);
    this.dmgSprites.push({ sprite: s, life: 0.9, vy: 1.6 });
  }

  update(dt, playerPos, night) {
    this.time += dt;
    // sparks
    let anySpark = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (this.sparkLife[i] <= 0) continue;
      anySpark = true;
      this.sparkLife[i] -= dt;
      this.sparkVel[i * 3 + 1] -= 9 * dt;
      this.sparkPos[i * 3] += this.sparkVel[i * 3] * dt;
      this.sparkPos[i * 3 + 1] += this.sparkVel[i * 3 + 1] * dt;
      this.sparkPos[i * 3 + 2] += this.sparkVel[i * 3 + 2] * dt;
      if (this.sparkLife[i] <= 0) { this.sparkPos[i * 3 + 1] = -999; }
    }
    if (anySpark) {
      this.sparkGeo.attributes.position.needsUpdate = true;
      this.sparkGeo.attributes.color.needsUpdate = true;
    }
    // petals drift around player
    const pp = this.petalPos;
    for (let i = 0; i < MAX_PETALS; i++) {
      const s = this.petalSeed[i];
      pp[i * 3] += Math.sin(this.time * 0.7 + s) * dt * 1.2 + dt * 0.8;
      pp[i * 3 + 1] -= dt * (0.5 + Math.sin(s) * 0.2);
      pp[i * 3 + 2] += Math.cos(this.time * 0.5 + s) * dt * 0.9;
      if (pp[i * 3 + 1] < 0 || Math.abs(pp[i * 3] - playerPos.x) > 90 || Math.abs(pp[i * 3 + 2] - playerPos.z) > 90) {
        pp[i * 3] = playerPos.x + rand(-80, 80);
        pp[i * 3 + 1] = rand(8, 18);
        pp[i * 3 + 2] = playerPos.z + rand(-80, 80);
      }
    }
    this.petalMat.opacity = 0.85 - night * 0.5;
    this.petals.geometry.attributes.position.needsUpdate = true;
    // fireflies at night
    this.ffMat.opacity = night * 0.9;
    if (night > 0.05) {
      const fp = this.ffPos;
      for (let i = 0; i < MAX_FIREFLIES; i++) {
        const s = this.ffSeed[i];
        fp[i * 3] += Math.sin(this.time * 0.9 + s * 3) * dt * 0.7;
        fp[i * 3 + 1] += Math.cos(this.time * 1.3 + s) * dt * 0.3;
        fp[i * 3 + 2] += Math.cos(this.time * 0.7 + s * 2) * dt * 0.7;
        if (Math.abs(fp[i * 3] - playerPos.x) > 100 || Math.abs(fp[i * 3 + 2] - playerPos.z) > 100) {
          fp[i * 3] = playerPos.x + rand(-90, 90);
          fp[i * 3 + 1] = rand(0.5, 3.5);
          fp[i * 3 + 2] = playerPos.z + rand(-90, 90);
        }
      }
      this.fireflies.geometry.attributes.position.needsUpdate = true;
    }
    // trails fade
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i];
      t.life -= dt;
      t.mesh.material.opacity = Math.max(0, t.life / t.max) * 0.85;
      if (t.life <= 0) { t.mesh.visible = false; this.trails.splice(i, 1); }
    }
    // rings expand
    for (const r of this.rings) {
      if (r.life < 0) continue;
      r.life += dt;
      const p = r.life / r.max;
      r.mesh.scale.setScalar(0.5 + p * r.scale);
      r.mesh.material.opacity = (1 - p) * 0.8;
      if (p >= 1) { r.life = -1; r.mesh.visible = false; }
    }
    // damage sprites
    for (let i = this.dmgSprites.length - 1; i >= 0; i--) {
      const d = this.dmgSprites[i];
      d.life -= dt;
      d.sprite.position.y += d.vy * dt;
      d.sprite.material.opacity = clamp01(d.life / 0.9);
      if (d.life <= 0) {
        this.scene.remove(d.sprite);
        d.sprite.material.map.dispose();
        d.sprite.material.dispose();
        this.dmgSprites.splice(i, 1);
      }
    }
  }
}
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
