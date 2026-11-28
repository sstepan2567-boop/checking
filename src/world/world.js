import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mulberry32, rand, pick } from '../core/utils.js';
import { buildTerrain, terrainHeight, isWater, toon, HALF } from './terrain.js';

export const CHUNK = 90;
export const POIS = {
  temple: { x: 0, z: -138, label: 'Храм Убуяшики', icon: 'temple' },
  market: { x: 0, z: 0, label: 'Торговая улица', icon: 'shop' },
  guard: { x: 72, z: 36, label: 'Пост стражи', icon: 'guard' },
  smith: { x: -245, z: -40, label: 'Деревня кузнецов', icon: 'smith' },
  station: { x: 250, z: -60, label: 'Станция Тайсё', icon: 'station' },
  canal: { x: -36, z: 48, label: 'Канал', icon: 'quest' },
  shrine: { x: -40, z: -300, label: 'Горный алтарь', icon: 'quest' },
  fields: { x: 255, z: 170, label: 'Рисовые поля', icon: 'quest' },
  stable: { x: 150, z: 120, label: 'Конюшня', icon: 'horse' },
  warehouse: { x: -120, z: 120, label: 'Склады', icon: 'quest' }
};

const KANJI = ['茶', '米', '薬', '宿', '刀', '酒', '布', '菓', '湯', '書'];

function kanjiTexture(ch, fg, bg) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 64, 96);
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 4; g.strokeRect(2, 2, 60, 92);
  g.fillStyle = fg; g.font = 'bold 44px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(ch, 32, 50);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function roofGeometry() {
  // triangular prism (hip roof approximation)
  const g = new THREE.BufferGeometry();
  const v = new Float32Array([
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5,
    -0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, 0.5,
    -0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5,
    -0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5,
    0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, -0.5,
    0.5, 0, 0.5, 0, 1, 0.5, 0, 1, -0.5,
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5,
    -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0, -0.5
  ]);
  g.setAttribute('position', new THREE.BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

export class World {
  constructor(scene, physics, quality) {
    this.scene = scene;
    this.physics = physics;
    this.quality = quality;
    this.chunks = new Map();
    this.buildings = []; // footprints for minimap + collision
    this.colliders = [];
    this.lanterns = [];
    this.interactables = [];
    this.waterMeshes = [];
    this.train = null;
    this.rng = mulberry32(20261128);
    this._dummy = new THREE.Object3D();
    this._color = new THREE.Color();
  }

  async build(onProgress) {
    const steps = [
      ['Земля и горы', () => { this.terrain = buildTerrain(this.scene, this.physics); }],
      ['Кварталы города', () => this._genCity()],
      ['Канал и мосты', () => this._genCanal()],
      ['Храм и алтарь', () => this._genTemple()],
      ['Деревня кузнецов', () => this._genSmith()],
      ['Станция и пути', () => this._genStation()],
      ['Рисовые поля', () => this._genFields()],
      ['Лес и склоны', () => this._genForest()],
      ['Фонари и вывески', () => this._genProps()],
      ['Сборка чанков', () => this._buildChunks()]
    ];
    for (let i = 0; i < steps.length; i++) {
      onProgress(i / steps.length, steps[i][0]);
      steps[i][1]();
      await new Promise(r => setTimeout(r, 16));
    }
    onProgress(1, 'Мир пробудился');
  }

  _chunkKey(x, z) {
    const cx = Math.floor((x + HALF) / CHUNK), cz = Math.floor((z + HALF) / CHUNK);
    return `${cx},${cz}`;
  }
  _push(key, type, matrix, color) {
    let ch = this.chunks.get(key);
    if (!ch) { ch = { items: {}, meshes: [], cx: 0, cz: 0 }; this.chunks.set(key, ch); }
    if (!ch.items[type]) ch.items[type] = [];
    ch.items[type].push({ m: matrix, c: color });
  }
  _addInstance(type, x, y, z, sx, sy, sz, rot, color) {
    const d = this._dummy;
    d.position.set(x, y, z);
    d.rotation.set(0, rot || 0, 0);
    d.scale.set(sx, sy, sz);
    d.updateMatrix();
    this._push(this._chunkKey(x, z), type, d.matrix.clone(), color);
  }
  _boxCollider(x, y, z, sx, sy, sz, rot = 0) {
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(sx / 2, sy / 2, sz / 2)));
    body.position.set(x, y, z);
    if (rot) body.quaternion.setFromEuler(0, rot, 0);
    this.physics.addBody(body);
    this.colliders.push(body);
    return body;
  }

  // ---------------- CITY ----------------
  _genCity() {
    const rng = this.rng;
    const wallColors = [0xd8cbb2, 0xc9b896, 0xbfae8e, 0xe2d6c0, 0xa89878, 0x8f7a5e];
    const roofColors = [0x3a3f4a, 0x2f333d, 0x464b58, 0x3d3a45];
    const street = 36;
    for (let gx = -4; gx <= 4; gx++) {
      for (let gz = -4; gz <= 4; gz++) {
        const bx = gx * street, bz = gz * street;
        if (Math.abs(bz - 48) < 18) continue; // canal band
        if (Math.abs(bx) < 20 && Math.abs(bz) < 20) continue; // central plaza
        if (Math.abs(bx) < 24 && bz < -110) continue; // temple approach
        const n = 2 + Math.floor(rng() * 3);
        for (let i = 0; i < n; i++) {
          const w = 7 + rng() * 7, d = 7 + rng() * 6;
          const ox = (rng() - 0.5) * (street - w - 8);
          const oz = (rng() - 0.5) * (street - d - 8);
          const x = bx + ox, z = bz + oz;
          if (isWater(x, z)) continue;
          const floors = 1 + Math.floor(rng() * 2.4);
          const h = 3.2 + floors * 2.6 + rng() * 1.2;
          const rot = rng() < 0.5 ? 0 : Math.PI / 2;
          const y = terrainHeight(x, z);
          this._addInstance('wall', x, y + h / 2, z, w, h, d, rot, pick(wallColors));
          this._addInstance('roof', x, y + h, z, w + 1.6, 2.2 + rng(), d + 1.6, rot, pick(roofColors));
          // upper roof for tall buildings
          if (floors >= 2 && rng() < 0.5) {
            this._addInstance('roof', x, y + h * 0.55, z, w + 1.0, 1.2, d + 1.0, rot, pick(roofColors));
          }
          // windows (emissive strip)
          const wn = 2 + Math.floor(rng() * 3);
          for (let wi = 0; wi < wn; wi++) {
            const wx = x + (wi - (wn - 1) / 2) * (w / wn) * 0.8;
            this._addInstance('window', wx, y + 2.2 + rng() * (h - 3), z + (d / 2 + 0.06) * (rot ? 0 : 1), 1.1, 1.2, 0.1, rot, 0xffd9a0);
            if (rot) this._addInstance('window', x + (d / 2 + 0.06), y + 2.2 + rng() * (h - 3), wx - x + z, 0.1, 1.2, 1.1, 0, 0xffd9a0);
          }
          // door
          this._addInstance('door', x, y + 1.1, z + d / 2 + 0.05, 1.4, 2.2, 0.12, rot, 0x4a3826);
          this.buildings.push({ x, z, w: rot ? d : w, d: rot ? w : d, h });
          this._boxCollider(x, y + h / 2, z, rot ? d : w, h, rot ? w : d);
          // shop banner on some
          if (rng() < 0.4) {
            this._addInstance('banner', x + (w / 2 - 0.8) * (rot ? 0 : 1), y + 2.6, z + (d / 2 + 0.3) * (rot ? 0 : 1) + (rot ? w / 2 - 0.8 : 0), 0.9, 1.6, 0.06, rot, 0xffffff);
          }
        }
      }
    }
    // plaza fountain / well
    this._addInstance('well', 0, terrainHeight(0, 0) + 0.5, 0, 2.4, 1, 2.4, 0, 0x7d7f86);
    this._boxCollider(0, 0.5, 0, 2.4, 1, 2.4);
    // market stalls along main street
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      const x = i * 10, z = 8;
      const y = terrainHeight(x, z);
      this._addInstance('stall', x, y + 1.1, z, 3.4, 2.2, 2.4, 0, 0x8f5a3c);
      this._addInstance('canopy', x, y + 2.5, z, 4.2, 0.5, 3.2, 0, i % 2 ? 0xc94f4f : 0x3f6b8f);
      this._boxCollider(x, y + 1.1, z, 3.4, 2.2, 2.4);
    }
  }

  // ---------------- CANAL ----------------
  _genCanal() {
    // water surface
    const waterGeo = new THREE.PlaneGeometry(336, 13, 64, 4);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: { uTime: { value: 0 }, uNight: { value: 0 } },
      vertexShader: `
        uniform float uTime; varying vec2 vUv; varying vec3 vPos;
        void main(){ vUv=uv; vec3 p=position; p.y += sin(p.x*0.35+uTime*1.6)*0.06+cos(p.z*0.8+uTime*2.2)*0.04;
        vPos=p; gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0); }`,
      fragmentShader: `
        uniform float uTime; uniform float uNight; varying vec2 vUv; varying vec3 vPos;
        void main(){
          float rip = sin(vPos.x*1.4+uTime*2.0)*0.5+0.5;
          vec3 day = mix(vec3(0.18,0.38,0.46), vec3(0.32,0.55,0.62), rip*0.4+vUv.y*0.3);
          vec3 night = mix(vec3(0.04,0.07,0.14), vec3(0.1,0.16,0.28), rip*0.5);
          vec3 col = mix(day, night, uNight);
          float spark = pow(max(0.0,sin(vPos.x*3.0+uTime*3.0)*sin(vPos.z*4.0-uTime*2.0)),8.0)*0.35;
          col += spark*(1.0-uNight*0.5);
          gl_FragColor = vec4(col, 0.88);
        }`
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set(0, -0.55, 48);
    this.scene.add(water);
    this.waterMeshes.push(water);
    // banks
    for (const side of [-1, 1]) {
      this._addInstance('bank', 0, 0.1, 48 + side * 8, 336, 1.2, 3, 0, 0x8a8578);
      this._boxCollider(0, 0.1, 48 + side * 8, 336, 1.2, 3);
    }
    // bridges at street crossings
    for (const bx of [-108, -36, 36, 108]) {
      const y = 0.6;
      this._addInstance('bridge', bx, y, 48, 8, 0.8, 22, 0, 0x7a5a40);
      this._boxCollider(bx, y, 48, 8, 0.8, 22);
      for (const side of [-1, 1]) {
        this._addInstance('rail', bx + side * 3.6, y + 0.9, 48, 0.4, 1.0, 22, 0, 0x5a3f2c);
        this._boxCollider(bx + side * 3.6, y + 0.9, 48, 0.4, 1.0, 22);
      }
      // arch supports
      this._addInstance('arch', bx, -0.4, 48, 6, 1.6, 3, 0, 0x6a6a72);
    }
  }

  // ---------------- TEMPLE ----------------
  _genTemple() {
    const x = 0, z = -138, y = terrainHeight(x, z);
    // torii gate
    for (const s of [-1, 1]) {
      this._addInstance('pillar', x + s * 4, y + 3, z + 14, 0.8, 6, 0.8, 0, 0xc94f3c);
      this._boxCollider(x + s * 4, y + 3, z + 14, 0.8, 6, 0.8);
    }
    this._addInstance('beam', x, y + 6.2, z + 14, 11, 0.7, 1, 0, 0xc94f3c);
    this._addInstance('beam', x, y + 5.2, z + 14, 9, 0.5, 0.8, 0, 0xc94f3c);
    // main hall
    this._addInstance('wall', x, y + 2.5, z, 16, 5, 10, 0, 0xd8cbb2);
    this._addInstance('roof', x, y + 5, z, 19, 3.4, 13, 0, 0x2f333d);
    this._boxCollider(x, y + 2.5, z, 16, 5, 10);
    // steps
    this._addInstance('step', x, y + 0.3, z + 6.5, 8, 0.6, 3, 0, 0x9a958a);
    this._boxCollider(x, y + 0.3, z + 6.5, 8, 0.6, 3);
    // sacred tree
    this._addInstance('trunk', x - 12, y + 3, z + 4, 1.4, 6, 1.4, 0, 0x5a4030);
    this._addInstance('foliage', x - 12, y + 7.5, z + 4, 7, 6, 7, 0, 0xe8a0b8);
    this._boxCollider(x - 12, y + 3, z + 4, 1.4, 6, 1.4);
    this.lanterns.push({ x: x - 5, z: z + 8 }, { x: x + 5, z: z + 8 });
    // mountain shrine (boss arena)
    const sx = -40, sz = -300, sy = terrainHeight(sx, sz);
    for (const s of [-1, 1]) {
      this._addInstance('pillar', sx + s * 6, sy + 3, sz + 12, 0.9, 6, 0.9, 0, 0x8f3a3a);
      this._boxCollider(sx + s * 6, sy + 3, sz + 12, 0.9, 6, 0.9);
    }
    this._addInstance('beam', sx, sy + 6.2, sz + 12, 14, 0.8, 1.1, 0, 0x8f3a3a);
    this._addInstance('altar', sx, sy + 0.8, sz - 4, 4, 1.6, 3, 0, 0x6a6a72);
    this._boxCollider(sx, sy + 0.8, sz - 4, 4, 1.6, 3);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.lanterns.push({ x: sx + Math.cos(a) * 14, z: sz + Math.sin(a) * 14 });
    }
  }

  // ---------------- SMITH VILLAGE ----------------
  _genSmith() {
    const cx = -245, cz = -40;
    const rng = this.rng;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = cx + Math.cos(a) * 22, z = cz + Math.sin(a) * 22;
      const y = terrainHeight(x, z);
      const w = 8 + rng() * 3, d = 7 + rng() * 3, h = 3.6;
      this._addInstance('wall', x, y + h / 2, z, w, h, d, a, 0xbfae8e);
      this._addInstance('roof', x, y + h, z, w + 1.5, 2.4, d + 1.5, a, 0x3a3f4a);
      this._boxCollider(x, y + h / 2, z, w, h, d, a);
      this.buildings.push({ x, z, w, d, h });
    }
    // forge
    const fx = cx, fz = cz, fy = terrainHeight(cx, cz);
    this._addInstance('wall', fx, fy + 2.2, fz, 10, 4.4, 9, 0, 0x8f7a5e);
    this._addInstance('roof', fx, fy + 4.4, fz, 12, 2.6, 11, 0, 0x2f333d);
    this._addInstance('chimney', fx + 3.5, fy + 6.5, fz - 2, 1.6, 5, 1.6, 0, 0x5a5a62);
    this._boxCollider(fx, fy + 2.2, fz, 10, 4.4, 9);
    this._addInstance('anvil', fx + 6, fy + 0.6, fz + 5, 1.2, 1.2, 0.8, 0, 0x3a3a42);
    this.forgePos = { x: fx + 6, y: fy, z: fz + 5 };
    this.lanterns.push({ x: fx + 5, z: fz + 6 }, { x: fx - 5, z: fz + 6 });
    // water wheel
    this._addInstance('wheel', fx - 8, fy + 1.5, fz + 6, 0.6, 4, 4, 0, 0x6a4a32);
  }

  // ---------------- STATION ----------------
  _genStation() {
    const x = 250, z = -60, y = terrainHeight(x, z);
    // platform
    this._addInstance('platform', x - 6, y + 0.5, z, 8, 1, 60, 0, 0x9a958a);
    this._boxCollider(x - 6, y + 0.5, z, 8, 1, 60);
    // station building
    this._addInstance('wall', x - 14, y + 2.5, z, 10, 5, 16, 0, 0xd8cbb2);
    this._addInstance('roof', x - 14, y + 5, z, 12, 2.6, 18, 0, 0x3a3f4a);
    this._boxCollider(x - 14, y + 2.5, z, 10, 5, 16);
    // canopy over platform
    this._addInstance('canopy', x - 6, y + 4.6, z, 9, 0.4, 40, 0, 0x464b58);
    for (const pz of [-18, 0, 18]) {
      this._addInstance('pillar', x - 6, y + 2.5, z + pz, 0.5, 4, 0.5, 0, 0x5a5a62);
    }
    // rails along z at x=250
    for (const s of [-0.9, 0.9]) {
      this._addInstance('railbar', x + s, y + 0.12, 0, 0.18, 0.18, 640, 0, 0x6a6a72);
    }
    for (let tz = -320; tz <= 320; tz += 4) {
      this._addInstance('sleeper', x, y + 0.05, tz, 3, 0.12, 0.7, 0, 0x5a4a38);
    }
    this.lanterns.push({ x: x - 8, z: z - 20 }, { x: x - 8, z: z + 20 });
    this.trainStop = { x, y: y + 1.0, z };
  }

  // ---------------- FIELDS ----------------
  _genFields() {
    const rng = this.rng;
    for (let px = 195; px < 325; px += 26) {
      for (let pz = 80; pz < 275; pz += 26) {
        const y = terrainHeight(px + 12, pz + 12);
        const geo = new THREE.PlaneGeometry(22, 22);
        geo.rotateX(-Math.PI / 2);
        const mat = new THREE.MeshToonMaterial({ color: 0x6f9c8f, transparent: true, opacity: 0.85 });
        const m = new THREE.Mesh(geo, mat);
        m.position.set(px + 12, y + 0.06, pz + 12);
        this.scene.add(m);
        this.waterMeshes.push(m);
        // ridges
        this._addInstance('ridge', px + 12, y + 0.2, pz, 24, 0.4, 1, 0, 0x8a7a5a);
        this._addInstance('ridge', px + 12, y + 0.2, pz + 24, 24, 0.4, 1, 0, 0x8a7a5a);
        // rice sprouts
        for (let i = 0; i < 26; i++) {
          const rx = px + 2 + rng() * 20, rz = pz + 2 + rng() * 20;
          this._addInstance('sprout', rx, y + 0.45, rz, 0.5, 0.9, 0.5, rng() * 3, 0x7fbf5f);
        }
      }
    }
    // stable
    const sx = 150, sz = 120, sy = terrainHeight(sx, sz);
    this._addInstance('wall', sx, sy + 2, sz, 12, 4, 8, 0, 0x8f7a5e);
    this._addInstance('roof', sx, sy + 4, sz, 14, 2.2, 10, 0, 0x3a3f4a);
    this._boxCollider(sx, sy + 2, sz, 12, 4, 8);
    this._addInstance('fence', sx + 10, sy + 0.6, sz + 8, 14, 1.2, 0.3, 0, 0x6a4a32);
    this.lanterns.push({ x: sx + 6, z: sz + 5 });
  }

  // ---------------- FOREST ----------------
  _genForest() {
    const rng = this.rng;
    const treeAt = (x, z, kind) => {
      const y = terrainHeight(x, z);
      if (isWater(x, z)) return;
      const h = 4 + rng() * 4;
      this._addInstance('trunk', x, y + h / 2, z, 0.5 + rng() * 0.4, h, 0.5 + rng() * 0.4, 0, 0x5a4030);
      if (kind === 'sakura') {
        this._addInstance('foliage', x, y + h + 1.2, z, 4 + rng() * 2.5, 3 + rng() * 2, 4 + rng() * 2.5, rng() * 3, 0xe8a0b8);
      } else if (kind === 'pine') {
        this._addInstance('pine', x, y + h + 1.5, z, 3 + rng() * 1.5, 5 + rng() * 3, 3 + rng() * 1.5, rng() * 3, 0x2f5a3a);
      } else {
        this._addInstance('foliage', x, y + h + 1, z, 3.5 + rng() * 2, 3 + rng() * 2, 3.5 + rng() * 2, rng() * 3, 0x3f7a3f);
      }
    };
    // mountain forest
    for (let i = 0; i < 420; i++) {
      const x = -HALF + rng() * WORLD_SIZE_LOCAL();
      const z = -195 - rng() * 150;
      if (Math.hypot(x + 40, z + 300) < 20) continue; // arena clearing
      treeAt(x, z, rng() < 0.6 ? 'pine' : 'leaf');
    }
    // west woods
    for (let i = 0; i < 120; i++) {
      const x = -200 - rng() * 140, z = 40 + rng() * 200;
      treeAt(x, z, 'leaf');
    }
    // city sakura along canal + plaza
    for (let i = 0; i < 14; i++) {
      const x = -150 + i * 23;
      treeAt(x, 62, 'sakura');
    }
    treeAt(14, -8, 'sakura'); treeAt(-14, -8, 'sakura');
    // scattered countryside
    for (let i = 0; i < 90; i++) {
      const x = -320 + rng() * 640, z = 170 + rng() * 170;
      if (x > 185 && x < 330 && z > 70 && z < 280) continue;
      treeAt(x, z, 'leaf');
    }
    function WORLD_SIZE_LOCAL() { return 640; }
  }

  // ---------------- PROPS ----------------
  _genProps() {
    // street lanterns
    for (let gx = -4; gx <= 4; gx++) {
      for (let gz = -4; gz <= 4; gz++) {
        if (Math.abs(gz * 36 - 48) < 18) continue;
        this.lanterns.push({ x: gx * 36 + 14, z: gz * 36 + 14 });
      }
    }
    for (const l of this.lanterns) {
      const y = terrainHeight(l.x, l.z);
      this._addInstance('lampPost', l.x, y + 1.6, l.z, 0.22, 3.2, 0.22, 0, 0x3a3a42);
      this._addInstance('lampGlow', l.x, y + 3.3, l.z, 0.7, 0.9, 0.7, 0, 0xffc978);
      l.y = y + 3.3;
    }
    // power poles (Taisho era)
    for (let i = -4; i <= 4; i++) {
      const x = i * 36 + 16, z = -160;
      const y = terrainHeight(x, z);
      this._addInstance('pole', x, y + 4, z, 0.3, 8, 0.3, 0, 0x4a3a2a);
      this._addInstance('crossarm', x, y + 7.4, z, 2.4, 0.2, 0.2, 0, 0x4a3a2a);
    }
    // warehouse district
    for (let i = 0; i < 4; i++) {
      const x = -120 + (i % 2) * 22, z = 110 + Math.floor(i / 2) * 22;
      const y = terrainHeight(x, z);
      this._addInstance('wall', x, y + 3, z, 16, 6, 14, 0, 0x9a8a72);
      this._addInstance('roof', x, y + 6, z, 18, 2.4, 16, 0, 0x2f333d);
      this._boxCollider(x, y + 3, z, 16, 6, 14);
      this.buildings.push({ x, z, w: 16, d: 14, h: 6 });
    }
  }

  // ---------------- CHUNK MESHES ----------------
  _buildChunks() {
    const grad = this.terrain.mesh.material.gradientMap;
    const geos = {
      wall: new THREE.BoxGeometry(1, 1, 1),
      roof: roofGeometry(),
      window: new THREE.BoxGeometry(1, 1, 1),
      door: new THREE.BoxGeometry(1, 1, 1),
      banner: new THREE.BoxGeometry(1, 1, 1),
      bank: new THREE.BoxGeometry(1, 1, 1),
      bridge: new THREE.BoxGeometry(1, 1, 1),
      rail: new THREE.BoxGeometry(1, 1, 1),
      arch: new THREE.BoxGeometry(1, 1, 1),
      pillar: new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
      beam: new THREE.BoxGeometry(1, 1, 1),
      step: new THREE.BoxGeometry(1, 1, 1),
      trunk: new THREE.CylinderGeometry(0.5, 0.6, 1, 6),
      foliage: new THREE.IcosahedronGeometry(0.5, 1),
      pine: new THREE.ConeGeometry(0.5, 1, 7),
      well: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
      stall: new THREE.BoxGeometry(1, 1, 1),
      canopy: new THREE.BoxGeometry(1, 1, 1),
      chimney: new THREE.BoxGeometry(1, 1, 1),
      anvil: new THREE.BoxGeometry(1, 1, 1),
      wheel: new THREE.CylinderGeometry(0.5, 0.5, 1, 12),
      platform: new THREE.BoxGeometry(1, 1, 1),
      railbar: new THREE.BoxGeometry(1, 1, 1),
      sleeper: new THREE.BoxGeometry(1, 1, 1),
      ridge: new THREE.BoxGeometry(1, 1, 1),
      sprout: new THREE.ConeGeometry(0.5, 1, 4),
      lampPost: new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
      lampGlow: new THREE.SphereGeometry(0.5, 8, 6),
      pole: new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
      crossarm: new THREE.BoxGeometry(1, 1, 1),
      altar: new THREE.BoxGeometry(1, 1, 1),
      fence: new THREE.BoxGeometry(1, 1, 1)
    };
    const emissiveTypes = new Set(['window', 'lampGlow']);
    const bannerTex = KANJI.map((k, i) => kanjiTexture(k, i % 2 ? '#f3e9d6' : '#1a1a22', i % 3 === 0 ? '#c94f3c' : i % 3 === 1 ? '#3f6b8f' : '#e2d6c0'));
    this._bannerMats = bannerTex.map(t => new THREE.MeshToonMaterial({ map: t, gradientMap: grad }));
    this.windowMat = new THREE.MeshToonMaterial({ color: 0x3a3a42, emissive: 0xffc978, emissiveIntensity: 0, gradientMap: grad });
    this.lampMat = new THREE.MeshToonMaterial({ color: 0xffc978, emissive: 0xffb050, emissiveIntensity: 0.2, gradientMap: grad });

    for (const [key, ch] of this.chunks) {
      const [cx, cz] = key.split(',').map(Number);
      ch.cx = -HALF + cx * CHUNK + CHUNK / 2;
      ch.cz = -HALF + cz * CHUNK + CHUNK / 2;
      for (const [type, items] of Object.entries(ch.items)) {
        let mat;
        if (type === 'window') mat = this.windowMat;
        else if (type === 'lampGlow') mat = this.lampMat;
        else if (type === 'banner') mat = this._bannerMats[0];
        else mat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: grad });
        const mesh = new THREE.InstancedMesh(geos[type], mat, items.length);
        for (let i = 0; i < items.length; i++) {
          mesh.setMatrixAt(i, items[i].m);
          if (items[i].c !== undefined && type !== 'banner') mesh.setColorAt(i, this._color.setHex(items[i].c));
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.castShadow = !['window', 'lampGlow', 'sprout', 'sleeper', 'railbar', 'banner'].includes(type);
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        // compute bounding sphere for instanced culling
        mesh.computeBoundingSphere();
        this.scene.add(mesh);
        ch.meshes.push(mesh);
      }
      delete ch.items;
    }
  }

  setNight(n) {
    if (this.windowMat) this.windowMat.emissiveIntensity = n * 1.6;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.2 + n * 2.4;
    for (const w of this.waterMeshes) {
      if (w.material.uniforms) w.material.uniforms.uNight.value = n;
    }
  }

  update(dt, time, playerPos) {
    for (const w of this.waterMeshes) {
      if (w.material.uniforms) w.material.uniforms.uTime.value = time;
    }
    // chunk visibility (distance culling on top of frustum culling)
    const maxD = this.quality === 'low' ? 240 : 320;
    for (const ch of this.chunks.values()) {
      const d = Math.hypot(ch.cx - playerPos.x, ch.cz - playerPos.z);
      const vis = d < maxD;
      for (const m of ch.meshes) m.visible = vis;
    }
  }

  groundY(x, z) { return terrainHeight(x, z); }
}
