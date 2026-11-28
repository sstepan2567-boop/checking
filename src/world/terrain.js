import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { smoothstep, clamp } from '../core/utils.js';

export const WORLD_SIZE = 720;
export const HALF = WORLD_SIZE / 2;

// Deterministic height function — shared by visual mesh + physics heightfield.
export function terrainHeight(x, z) {
  // base rolling countryside
  let h = Math.sin(x * 0.021) * Math.cos(z * 0.017) * 1.1 + Math.sin(x * 0.043 + 2.1) * Math.cos(z * 0.038) * 0.5;
  // northern mountains
  const m = smoothstep(-185, -300, z);
  const ridge = 13 + 9 * Math.sin(x * 0.012 + 1.3) + 6 * Math.sin(x * 0.031 + z * 0.02) + 4 * Math.cos(z * 0.05);
  h += m * Math.max(4, ridge);
  // western hills toward smith village
  h += smoothstep(-190, -330, x) * (5 + 3 * Math.sin(z * 0.03));
  // flatten city
  const city = (1 - smoothstep(150, 185, Math.abs(x))) * (1 - smoothstep(150, 185, Math.abs(z)));
  h *= (1 - city);
  // flatten station / east fields
  const east = smoothstep(165, 200, x) * (1 - smoothstep(330, 360, x));
  h *= (1 - east * 0.95);
  // smith village plateau
  const sv = 1 - smoothstep(30, 70, Math.hypot(x + 245, z + 40));
  h = h * (1 - sv) + 0.4 * sv;
  // shrine plateau (boss arena)
  const sh = 1 - smoothstep(22, 46, Math.hypot(x + 40, z + 300));
  h = h * (1 - sh) + 8 * sh;
  // canal carve through city
  if (Math.abs(x) < 168) {
    const c = 1 - smoothstep(5, 9, Math.abs(z - 48));
    h = h * (1 - c) + (-1.6) * c;
  }
  return h;
}

export function isWater(x, z) {
  return Math.abs(x) < 168 && Math.abs(z - 48) < 6.5;
}

export function buildTerrain(scene, physics) {
  const seg = 144;
  const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cGrass = new THREE.Color(0x5d8a4a), cGrass2 = new THREE.Color(0x6f9c55);
  const cDirt = new THREE.Color(0x9a8464), cCity = new THREE.Color(0x8a7a63);
  const cForest = new THREE.Color(0x3f6b3a), cRock = new THREE.Color(0x7d7f86);
  const cPaddy = new THREE.Color(0x7ba35c), cSand = new THREE.Color(0xb0a080);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = terrainHeight(x, z);
    pos.setY(i, h);
    // zone coloring
    const inCity = Math.abs(x) < 168 && Math.abs(z) < 168;
    const forest = z < -195 || (x < -200 && z < 40);
    const paddy = x > 185 && x < 330 && z > 70 && z < 280;
    if (isWater(x, z)) tmp.copy(cSand);
    else if (inCity) tmp.copy(cCity).lerp(cDirt, 0.3 + 0.3 * Math.sin(x * 0.5) * Math.cos(z * 0.5));
    else if (paddy) tmp.copy(cPaddy);
    else if (forest) tmp.copy(cForest).lerp(cRock, clamp((h - 12) / 18, 0, 1));
    else tmp.copy(cGrass).lerp(cGrass2, 0.5 + 0.5 * Math.sin(x * 0.11 + z * 0.07));
    if (h > 16) tmp.lerp(cRock, clamp((h - 16) / 10, 0, 1));
    colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: makeGradient() });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  scene.add(mesh);

  // physics heightfield
  const n = 73, es = WORLD_SIZE / (n - 1);
  const data = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let j = 0; j < n; j++) {
      row.push(terrainHeight(-HALF + i * es, HALF - j * es));
    }
    data.push(row);
  }
  const hf = new CANNON.Heightfield(data, { elementSize: es });
  const hfBody = new CANNON.Body({ mass: 0, material: new CANNON.Material('ground') });
  hfBody.addShape(hf);
  hfBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  hfBody.position.set(-HALF, 0, HALF);
  physics.addBody(hfBody);
  return { mesh, hfBody };
}

let _grad = null;
export function makeGradient() {
  if (_grad) return _grad;
  const data = new Uint8Array([90, 150, 210, 255]);
  _grad = new THREE.DataTexture(data, 4, 1, THREE.RedFormat);
  _grad.minFilter = THREE.NearestFilter;
  _grad.magFilter = THREE.NearestFilter;
  _grad.needsUpdate = true;
  return _grad;
}

export function toon(color, opts = {}) {
  return new THREE.MeshToonMaterial({ color, gradientMap: makeGradient(), ...opts });
}
