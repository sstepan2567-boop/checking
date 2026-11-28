import * as THREE from 'three';
import { toon } from '../world/terrain.js';

// Procedural low-poly anime-style humanoid. Returns rig with named parts for animation.
export function makeHumanoid(opts = {}) {
  const {
    skin = 0xf2c9a0, hair = 0x2a2030, outfit = 0x3a4a6a, accent = 0xc94f3c,
    pants = 0x2a2a34, scale = 1, demon = false, eyes = 0x2a2030, haori = null
  } = opts;
  const g = new THREE.Group();
  const mats = {
    skin: toon(skin), hair: toon(hair), outfit: toon(outfit),
    accent: toon(accent), pants: toon(pants),
    eye: new THREE.MeshBasicMaterial({ color: eyes })
  };
  if (demon) {
    mats.eye = new THREE.MeshBasicMaterial({ color: 0xff3050 });
    mats.skin = toon(skin);
  }
  const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  const sph = (r, mat, ws = 8, hs = 6) => new THREE.Mesh(new THREE.SphereGeometry(r, ws, hs), mat);

  // torso
  const torso = box(0.52, 0.62, 0.3, mats.outfit);
  torso.position.y = 1.05;
  g.add(torso);
  // belt / obi
  const obi = box(0.54, 0.14, 0.32, mats.accent);
  obi.position.y = 0.78;
  g.add(obi);
  // haori (coat) — open front flaps
  if (haori !== null) {
    const hm = toon(haori);
    const back = box(0.56, 0.72, 0.1, hm); back.position.set(0, 1.02, -0.18); g.add(back);
    const fl = box(0.16, 0.72, 0.12, hm); fl.position.set(-0.26, 1.02, 0.14); g.add(fl);
    const fr = box(0.16, 0.72, 0.12, hm); fr.position.set(0.26, 1.02, 0.14); g.add(fr);
    g.userData.haoriMats = [hm];
  }
  // head
  const headPivot = new THREE.Group();
  headPivot.position.y = 1.42;
  g.add(headPivot);
  const head = sph(0.2, mats.skin, 10, 8);
  head.position.y = 0.16;
  head.scale.set(1, 1.1, 0.95);
  headPivot.add(head);
  // hair cap + spikes
  const hairCap = sph(0.215, mats.hair, 10, 8);
  hairCap.position.set(0, 0.22, -0.03);
  hairCap.scale.set(1.02, 0.95, 1.02);
  headPivot.add(hairCap);
  for (let i = 0; i < 5; i++) {
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.18, 4), mats.hair);
    const a = -0.8 + i * 0.4;
    spike.position.set(Math.sin(a) * 0.16, 0.34, -0.08 + Math.cos(a) * 0.06);
    spike.rotation.set(-0.4, 0, a * 0.6);
    headPivot.add(spike);
  }
  // eyes (anime style — simple dark slits / demon glow)
  for (const s of [-1, 1]) {
    const eye = box(0.05, demon ? 0.05 : 0.07, 0.02, mats.eye);
    eye.position.set(s * 0.08, 0.16, 0.185);
    headPivot.add(eye);
  }
  if (demon) {
    // horns
    for (const s of [-1, 1]) {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.22, 5), toon(0xe8e0d0));
      horn.position.set(s * 0.12, 0.4, 0);
      horn.rotation.z = -s * 0.4;
      headPivot.add(horn);
    }
    // fangs
    for (const s of [-1, 1]) {
      const fang = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.07, 4), toon(0xffffff));
      fang.position.set(s * 0.05, 0.05, 0.19);
      fang.rotation.x = Math.PI;
      headPivot.add(fang);
    }
  }
  // arms
  const armL = new THREE.Group(), armR = new THREE.Group();
  armL.position.set(-0.32, 1.3, 0); armR.position.set(0.32, 1.3, 0);
  const armGeo = new THREE.BoxGeometry(0.14, 0.56, 0.14);
  const aL = new THREE.Mesh(armGeo, mats.outfit); aL.position.y = -0.26; armL.add(aL);
  const aR = new THREE.Mesh(armGeo, mats.outfit); aR.position.y = -0.26; armR.add(aR);
  const handL = sph(0.07, mats.skin); handL.position.y = -0.56; armL.add(handL);
  const handR = sph(0.07, mats.skin); handR.position.y = -0.56; armR.add(handR);
  g.add(armL); g.add(armR);
  // legs
  const legL = new THREE.Group(), legR = new THREE.Group();
  legL.position.set(-0.14, 0.74, 0); legR.position.set(0.14, 0.74, 0);
  const legGeo = new THREE.BoxGeometry(0.17, 0.72, 0.18);
  const lL = new THREE.Mesh(legGeo, mats.pants); lL.position.y = -0.36; legL.add(lL);
  const lR = new THREE.Mesh(legGeo, mats.pants); lR.position.y = -0.36; legR.add(lR);
  const footL = box(0.18, 0.08, 0.26, toon(0x3a2a20)); footL.position.set(0, -0.72, 0.04); legL.add(footL);
  const footR = box(0.18, 0.08, 0.26, toon(0x3a2a20)); footR.position.set(0, -0.72, 0.04); legR.add(footR);
  g.add(legL); g.add(legR);

  // selective shadow casters keep the shadow pass cheap
  for (const part of [torso, head, lL, lR]) part.castShadow = true;
  g.scale.setScalar(scale);
  g.userData.rig = { torso, headPivot, armL, armR, legL, legR, mats, obi };
  return g;
}

// Nichirin sword
export function makeSword(color = 0x9fd8ff) {
  const g = new THREE.Group();
  const bladeMat = new THREE.MeshToonMaterial({ color: 0xd8dde6, emissive: color, emissiveIntensity: 0.55 });
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.045, 1.05, 0.012), bladeMat);
  blade.position.y = 0.62;
  g.add(blade);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.12, 4), bladeMat);
  tip.position.y = 1.2;
  g.add(tip);
  const guard = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.025, 8), toon(0xc9a24a));
  guard.position.y = 0.08;
  g.add(guard);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.26, 0.04), toon(0x2a2030));
  handle.position.y = -0.06;
  g.add(handle);
  g.userData.bladeMat = bladeMat;
  g.userData.blade = blade;
  g.userData.tip = tip;
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

// Pose helpers — procedural animation
export function poseWalk(rig, t, speed) {
  const s = Math.min(speed / 6, 1.4);
  const sw = Math.sin(t * 9 * Math.max(s, 0.2)) * 0.6 * s;
  rig.legL.rotation.x = sw;
  rig.legR.rotation.x = -sw;
  rig.armL.rotation.x = -sw * 0.7;
  rig.armR.rotation.x = sw * 0.7;
  rig.torso.position.y = 1.05 + Math.abs(Math.sin(t * 9 * Math.max(s, 0.2))) * 0.03 * s;
}
export function poseIdle(rig, t) {
  const b = Math.sin(t * 1.8) * 0.02;
  rig.legL.rotation.x = 0; rig.legR.rotation.x = 0;
  rig.armL.rotation.x = b; rig.armR.rotation.x = -b;
  rig.armL.rotation.z = 0.06; rig.armR.rotation.z = -0.06;
  rig.torso.position.y = 1.05 + b * 0.5;
}
export function poseAttack(rig, phase) {
  // phase 0..1 swing
  const p = phase;
  rig.armR.rotation.x = -2.2 + p * 3.4;
  rig.armR.rotation.z = -0.5 + p * 0.9;
  rig.armL.rotation.x = -0.6 + p * 0.8;
  rig.torso.rotation.y = -0.4 + p * 0.9;
  rig.legL.rotation.x = 0.3; rig.legR.rotation.x = -0.3;
}
export function poseReset(rig) {
  rig.torso.rotation.y = 0;
  rig.armL.rotation.z = 0.06; rig.armR.rotation.z = -0.06;
}
