import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { makeHumanoid, poseWalk, poseIdle } from './character.js';
import { clamp, dist2, rand, pick, angleLerp } from '../core/utils.js';
import { terrainHeight } from '../world/terrain.js';

const NAMES = ['Хана', 'Юки', 'Рэн', 'Сора', 'Кэн', 'Мэй', 'Тацу', 'Аой', 'Гэн', 'Рику', 'Нобу', 'Тиё', 'Сабуро', 'Фуми', 'Кац', 'Ину'];
const OUTFITS = [0x6a5a8f, 0x8f6a5a, 0x5a7a6a, 0x7a6a5a, 0x5a6a8f, 0x8f5a6a];

class NPC {
  constructor(game, kind, x, z, home) {
    this.game = game;
    this.kind = kind; // merchant | child | guard | villager
    this.name = pick(NAMES);
    this.home = home || { x, z };
    this.facing = rand(0, Math.PI * 2);
    this.state = 'idle';
    this.target = new THREE.Vector3(x, 0, z);
    this.timer = rand(1, 5);
    this.panic = 0;
    this.dead = false;
    this.hp = kind === 'guard' ? 80 : 30;
    this.attackCd = 0;
    this.speed = kind === 'child' ? 3.4 : kind === 'guard' ? 4.4 : 2.2;
    const isGuard = kind === 'guard';
    const scale = kind === 'child' ? 0.7 : 1;
    this.mesh = makeHumanoid({
      outfit: isGuard ? 0x2a3a5a : pick(OUTFITS),
      accent: isGuard ? 0xc9a24a : 0x8f8f8f,
      hair: pick([0x2a2030, 0x3a2a20, 0x1a1a22, 0x4a3a2a]),
      pants: 0x2a2a34, scale,
      haori: isGuard ? 0x1a2a4a : null
    });
    this.rig = this.mesh.userData.rig;
    if (isGuard) {
      // baton
      const baton = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.7, 0.05), new THREE.MeshToonMaterial({ color: 0x4a3a2a }));
      baton.position.set(0, -0.6, 0.05);
      this.rig.armR.add(baton);
    }
    game.scene.add(this.mesh);
    this.body = new CANNON.Body({
      mass: 50, shape: new CANNON.Sphere(0.35 * scale),
      position: new CANNON.Vec3(x, terrainHeight(x, z) + 1.2, z),
      fixedRotation: true, linearDamping: 0.5
    });
    this.body.allowSleep = false;
    game.physics.addBody(this.body);
    this.label = null;
  }
  get pos() { return this.body.position; }

  update(dt, sky) {
    if (this.dead) return;
    const player = this.game.player;
    const px = player.pos.x, pz = player.pos.z;
    const dist = dist2(this.pos.x, this.pos.z, px, pz);
    this.panic = Math.max(0, this.panic - dt);
    this.attackCd -= dt;
    this.timer -= dt;
    const night = sky.night;
    let moveX = 0, moveZ = 0, speed = this.speed;

    // schedule: merchants work day, children play day, guards patrol always, villagers home at night
    const wantHome = night > 0.6 && this.kind !== 'guard';
    const demonNear = this.game.demons.list.some(d => !d.dead && dist2(d.pos.x, d.pos.z, this.pos.x, this.pos.z) < 14);

    if (demonNear || (this.panic > 0 && this.kind !== 'guard')) {
      this.state = 'flee';
      // run away from nearest demon / player
      let tx = this.pos.x, tz = this.pos.z, bd = 999;
      for (const d of this.game.demons.list) {
        if (d.dead) continue;
        const dd = dist2(d.pos.x, d.pos.z, this.pos.x, this.pos.z);
        if (dd < bd) { bd = dd; tx = d.pos.x; tz = d.pos.z; }
      }
      if (this.panic > 0 && dist < bd) { tx = px; tz = pz; }
      const dx = this.pos.x - tx, dz = this.pos.z - tz;
      const len = Math.hypot(dx, dz) || 1;
      moveX = dx / len; moveZ = dz / len; speed *= 1.6;
    } else if (this.kind === 'guard') {
      const wanted = this.game.wanted;
      if (wanted > 0 && dist < 40) {
        this.state = 'chase';
        const dx = px - this.pos.x, dz = pz - this.pos.z;
        const len = Math.hypot(dx, dz) || 1;
        moveX = dx / len; moveZ = dz / len; speed = 5.2;
        if (dist < 1.9 && this.attackCd <= 0) {
          this.attackCd = 1.3;
          player.damage(8 + wanted * 2, this);
          this.game.ui.toast('Стража атакует!', 'red');
        }
      } else {
        this.state = 'patrol';
        if (this.timer <= 0) {
          this.timer = rand(4, 9);
          this.target.set(this.home.x + rand(-24, 24), 0, this.home.z + rand(-24, 24));
        }
        const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z;
        const len = Math.hypot(dx, dz);
        if (len > 1.5) { moveX = dx / len; moveZ = dz / len; speed = 2.4; }
      }
    } else if (wantHome) {
      this.state = 'home';
      const dx = this.home.x - this.pos.x, dz = this.home.z - this.pos.z;
      const len = Math.hypot(dx, dz);
      if (len > 2) { moveX = dx / len; moveZ = dz / len; speed *= 1.2; }
      else { this.mesh.visible = false; this.body.position.y = -50; }
    } else {
      this.mesh.visible = true;
      if (this.body.position.y < -10) this.body.position.y = terrainHeight(this.pos.x, this.pos.z) + 1.2;
      this.state = this.kind === 'merchant' ? 'work' : 'wander';
      if (this.kind === 'merchant') {
        // stay at stall, face player if close
        if (dist < 4) this.facing = angleLerp(this.facing, Math.atan2(px - this.pos.x, pz - this.pos.z), dt * 4);
      } else if (this.timer <= 0) {
        this.timer = rand(3, 8);
        const r = this.kind === 'child' ? 14 : 20;
        this.target.set(this.home.x + rand(-r, r), 0, this.home.z + rand(-r, r));
      }
      if (this.kind !== 'merchant') {
        const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z;
        const len = Math.hypot(dx, dz);
        if (len > 1.2) { moveX = dx / len; moveZ = dz / len; }
      }
      // react to player proximity
      if (dist < 2.2 && this.kind !== 'merchant' && Math.random() < dt * 0.3) {
        this.facing = Math.atan2(px - this.pos.x, pz - this.pos.z);
      }
    }

    this.body.velocity.x = moveX * speed;
    this.body.velocity.z = moveZ * speed;
    const gy = terrainHeight(this.pos.x, this.pos.z);
    if (this.pos.y < gy + 0.3 && this.body.position.y > -10) this.body.position.y = gy + 0.8;
    if (Math.hypot(moveX, moveZ) > 0.1) this.facing = angleLerp(this.facing, Math.atan2(moveX, moveZ), dt * 6);

    this.mesh.position.set(this.pos.x, this.pos.y - 0.42, this.pos.z);
    this.mesh.rotation.y = this.facing;
    const t = performance.now() / 1000 + this.pos.x;
    const moving = Math.hypot(moveX, moveZ) > 0.1;
    const hiddenHome = this.body.position.y < -10;
    this.mesh.visible = !hiddenHome && dist < 80;
    if (this.mesh.visible) {
      if (moving) poseWalk(this.rig, t, speed); else poseIdle(this.rig, t);
    }
  }
}

export class NPCManager {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.wantedDecay = 0;
  }
  populate() {
    const g = this.game;
    // merchants at market stalls
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      this.list.push(new NPC(g, 'merchant', i * 10, 11.5, { x: i * 10, z: 11.5 }));
    }
    // children in plaza
    for (let i = 0; i < 4; i++) this.list.push(new NPC(g, 'child', rand(-12, 12), rand(-12, 6), { x: 0, z: -4 }));
    // guards
    const guardPosts = [[72, 36], [0, -120], [-108, 48], [250, -60]];
    for (const [x, z] of guardPosts) {
      this.list.push(new NPC(g, 'guard', x, z, { x, z }));
      this.list.push(new NPC(g, 'guard', x + 4, z + 4, { x, z }));
    }
    // villagers
    for (let i = 0; i < 8; i++) {
      const x = rand(-140, 140), z = rand(-140, 140);
      this.list.push(new NPC(g, 'villager', x, z, { x, z }));
    }
    // smith villagers
    for (let i = 0; i < 3; i++) this.list.push(new NPC(g, 'villager', -245 + rand(-18, 18), -40 + rand(-18, 18), { x: -245, z: -40 }));
  }
  onPlayerAttack(x, z, hitDemon) {
    // attacking in city raises wanted; hitting demons near civilians panics them
    for (const n of this.list) {
      const d = dist2(n.pos.x, n.pos.z, x, z);
      if (d < 18 && n.kind !== 'guard') n.panic = 4;
    }
    if (!hitDemon) {
      // swung at nothing / civilians nearby -> small wanted bump in city
      const inCity = Math.abs(x) < 165 && Math.abs(z) < 165;
      const nearCiv = this.list.some(n => n.kind !== 'guard' && dist2(n.pos.x, n.pos.z, x, z) < 5);
      const nearGuard = this.list.some(n => n.kind === 'guard' && dist2(n.pos.x, n.pos.z, x, z) < 8);
      if (inCity && nearCiv) this.game.addWanted(0.35);
      if (inCity && nearGuard) this.game.addWanted(0.5);
    }
  }
  update(dt, sky) {
    for (const n of this.list) n.update(dt, sky);
    // wanted decay when no guard sees player
    const g = this.game;
    if (g.wanted > 0) {
      const seen = this.list.some(n => n.kind === 'guard' && !n.dead && dist2(n.pos.x, n.pos.z, g.player.pos.x, g.player.pos.z) < 30);
      if (!seen) {
        this.wantedDecay += dt;
        if (this.wantedDecay > 3) { g.wanted = Math.max(0, g.wanted - dt * 0.12); }
      } else this.wantedDecay = 0;
    }
  }
  nearestInteractable(px, pz) {
    let best = null, bd = 3.2;
    for (const n of this.list) {
      if (n.dead || !n.mesh.visible) continue;
      if (n.kind === 'merchant' || n.kind === 'guard') {
        const d = dist2(n.pos.x, n.pos.z, px, pz);
        if (d < bd) { bd = d; best = n; }
      }
    }
    return best;
  }
}
