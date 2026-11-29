import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { terrainH } from '../valley/terrain-math.js';

export const WORLD_SIZE = 720;
export const HALF = WORLD_SIZE / 2;

// The valley renderer draws the ground; physics samples the same height function.
export function terrainHeight(x, z) { return terrainH(x, z); }
export function isWater(x, z) { return terrainH(x, z) < -0.05; }

export function buildTerrain(scene, physics) {
  const n = 145, es = WORLD_SIZE / (n - 1);
  const data = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let j = 0; j < n; j++) row.push(terrainHeight(-HALF + i * es, HALF - j * es));
    data.push(row);
  }
  const hf = new CANNON.Heightfield(data, { elementSize: es });
  const hfBody = new CANNON.Body({ mass: 0, material: new CANNON.Material('ground') });
  hfBody.addShape(hf);
  hfBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  hfBody.position.set(-HALF, 0, HALF);
  physics.addBody(hfBody);
  return { mesh: null, hfBody };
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
