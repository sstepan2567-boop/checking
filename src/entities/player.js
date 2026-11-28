import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { clamp, lerp, angleLerp } from '../core/utils.js';
import { makeHumanoid, makeSword, poseWalk, poseIdle, poseAttack, poseReset } from './character.js';
import { terrainHeight } from '../world/terrain.js';

export const STYLES = {
  water: { name: 'Вода', glyph: '水', color: 0x4fc3f7, trail: 0x6fd8ff, regen: 14, dmg: 1.0, speed: 1.15,
    skills: ['Водяная гладь', 'Колесо воды', 'Водоворот'] },
  flame: { name: 'Пламя', glyph: '炎', color: 0xff7a3c, trail: 0xffa050, regen: 10, dmg: 1.45, speed: 0.9,
    skills: ['Неведомый огонь', 'Восходящее солнце', 'Рэнгоку'] },
  thunder: { name: 'Гром', glyph: '雷', color: 0xffd93c, trail: 0xfff080, regen: 12, dmg: 1.15, speed: 1.3,
    skills: ['Громовой рывок', 'Шесть молний', 'Гнев бога грома'] }
};

export class Player {
  constructor(scene, physics, input, audio) {
    this.scene = scene;
    this.physics = physics;
    this.input = input;
    this.audio = audio;
    this.style = 'water';
    this.hp = 100; this.maxHp = 100;
    this.breath = 100; this.maxBreath = 100;
    this.money = 300;
    this.swordLevel = 1;
    this.outfit = 0;
    this.kills = 0;
    this.combo = 0; this.comboT = 0;
    this.attackT = -1; this.attackDur = 0.34; this.attackHitDone = false;
    this.parryT = -1; this.parryWindow = 0.28;
    this.dodgeT = -1; this.dodgeDir = new THREE.Vector3();
    this.iframes = 0;
    this.dead = false;
    this.mounted = null;
    this.grounded = false;
    this.coyote = 0;
    this.jumpBuffer = 0;
    this.wallRun = 0;
    this.stepT = 0;
    this.yaw = 0; this.pitch = 0.32;
    this.camDist = 5.2;
    this.vel = new THREE.Vector3();
    this.facing = 0;
    this.skillCd = [0, 0, 0];
    this.focus = false;
    this.slowmo = 0;
    this._tmp = new THREE.Vector3();
    this._ray = new CANNON.RaycastResult();

    // physics body — capsule approximated by sphere
    this.body = new CANNON.Body({
      mass: 70,
      shape: new CANNON.Sphere(0.42),
      position: new CANNON.Vec3(0, 3, -120),
      fixedRotation: true,
      linearDamping: 0.02,
      material: new CANNON.Material('player')
    });
    this.body.allowSleep = false;
    this.body.collisionFilterGroup = 2;
    physics.addBody(this.body);

    // visual
    this.mesh = makeHumanoid({ outfit: 0x2a3a52, accent: 0xc94f3c, hair: 0x3a2030, haori: 0x1a4a3a, pants: 0x22222e });
    this.sword = makeSword(STYLES.water.color);
    this.sword.position.set(0, -0.56, 0.06);
    this.sword.rotation.x = Math.PI * 0.5;
    this.mesh.userData.rig.armR.add(this.sword);
    scene.add(this.mesh);
    this.rig = this.mesh.userData.rig;
    this.outfits = [
      { haori: 0x1a4a3a, outfit: 0x2a3a52, name: 'Форма корпуса' },
      { haori: 0x8f2a3a, outfit: 0x3a2230, name: 'Алый хаори' },
      { haori: 0x2a4a8f, outfit: 0x22304a, name: 'Индиго' },
      { haori: 0xc9a24a, outfit: 0x3a3226, name: 'Золотой закат' },
      { haori: 0x3a3a42, outfit: 0x1a1a22, name: 'Тень ночи' }
    ];

    // camera
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 900);
    this.camPos = new THREE.Vector3(0, 4, -128);
    this.camTarget = new THREE.Vector3();
    this.camShake = 0;
    this.fovKick = 0;
  }

  get pos() { return this.body.position; }
  get threePos() { return this._tmp.set(this.body.position.x, this.body.position.y, this.body.position.z); }

  setStyle(s) {
    this.style = s;
    const st = STYLES[s];
    this.sword.userData.bladeMat.emissive.setHex(st.color);
    this.sword.userData.bladeMat.color.setHex(0xd8dde6);
  }
  setOutfit(i) {
    this.outfit = i;
    const o = this.outfits[i];
    if (this.mesh.userData.haoriMats) this.mesh.userData.haoriMats.forEach(m => m.color.setHex(o.haori));
    this.rig.mats.outfit.color.setHex(o.outfit);
  }

  damage(amount, from) {
    if (this.iframes > 0 || this.dead || this.dodgeT >= 0) return false;
    // parry?
    if (this.parryT >= 0 && this.parryT < this.parryWindow) {
      this.audio.sfx('parry');
      this.breath = clamp(this.breath + 12, 0, this.maxBreath);
      this.camShake = 0.25;
      return 'parry';
    }
    const blocking = this.input.parry;
    const dmg = blocking ? amount * 0.3 : amount;
    this.hp -= dmg;
    this.iframes = 0.5;
    this.combo = 0;
    this.audio.sfx('hurt');
    this.camShake = blocking ? 0.15 : 0.4;
    if (this.hp <= 0) { this.hp = 0; this.dead = true; }
    return true;
  }

  heal(v) { this.hp = clamp(this.hp + v, 0, this.maxHp); }

  tryAttack() {
    if (this.attackT >= 0 || this.dodgeT >= 0 || this.mounted) return false;
    this.attackT = 0;
    this.attackHitDone = false;
    this.attackDur = 0.34 / STYLES[this.style].speed;
    this.audio.sfx('swing');
    return true;
  }

  tryDodge() {
    if (this.dodgeT >= 0 || this.breath < 12 || this.mounted) return false;
    this.breath -= 12;
    this.dodgeT = 0;
    const mv = this.input.moveVector();
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    let dx = mv.x * cos - mv.z * sin, dz = mv.x * sin + mv.z * cos;
    if (Math.hypot(dx, dz) < 0.1) { dx = -Math.sin(this.facing); dz = -Math.cos(this.facing); }
    const len = Math.hypot(dx, dz) || 1;
    this.dodgeDir.set(dx / len, 0, dz / len);
    this.audio.sfx('dodge');
    return true;
  }

  update(dt, world, combat) {
    const inp = this.input;
    this.iframes = Math.max(0, this.iframes - dt);
    this.comboT -= dt;
    if (this.comboT <= 0) this.combo = 0;
    for (let i = 0; i < 3; i++) this.skillCd[i] = Math.max(0, this.skillCd[i] - dt);
    this.camShake = Math.max(0, this.camShake - dt * 2);
    this.fovKick = lerp(this.fovKick, 0, dt * 4);
    this.slowmo = Math.max(0, this.slowmo - dt);

    // breath regen
    const st = STYLES[this.style];
    const regenMul = this.focus ? 2.6 : (this.attackT >= 0 ? 0.2 : 1);
    this.breath = clamp(this.breath + st.regen * regenMul * dt, 0, this.maxBreath);

    // look
    const look = inp.lookDelta();
    this.yaw -= look.dx;
    this.pitch = clamp(this.pitch + look.dy, -0.5, 1.15);

    if (this.mounted) { this._updateMounted(dt); return; }

    // movement
    const mv = inp.moveVector();
    const sprint = inp.down('ShiftLeft') || inp.down('ShiftRight');
    const speed = (sprint ? 9.5 : 5.6) * (this.focus ? 0.4 : 1);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const wx = mv.x * cos - mv.z * sin;
    const wz = mv.x * sin + mv.z * cos;
    const accel = this.grounded ? 40 : 12;
    const targetVx = wx * speed, targetVz = wz * speed;
    this.body.velocity.x = lerp(this.body.velocity.x, targetVx, clamp(accel * dt / 4, 0, 1));
    this.body.velocity.z = lerp(this.body.velocity.z, targetVz, clamp(accel * dt / 4, 0, 1));

    // ground check
    this._ray.reset();
    const from = new CANNON.Vec3(this.pos.x, this.pos.y, this.pos.z);
    const to = new CANNON.Vec3(this.pos.x, this.pos.y - 0.62, this.pos.z);
    this.physics.raycastClosest(from, to, { skipBackfaces: true, collisionFilterMask: 1 }, this._ray);
    this.grounded = this._ray.hasHit && this._ray.hitNormalWorld.y > 0.4;
    if (this.grounded) this.coyote = 0.12; else this.coyote = Math.max(0, this.coyote - dt);

    // jump / parkour
    if (inp.justPressed('Space')) this.jumpBuffer = 0.14;
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    if (this.jumpBuffer > 0 && this.coyote > 0) {
      this.body.velocity.y = 8.4;
      this.jumpBuffer = 0; this.coyote = 0;
      this.audio.sfx('jump');
      // wall-run boost if near wall
      const wall = this._wallCheck();
      if (wall) {
        this.body.velocity.y = 10.5;
        this.body.velocity.x += wall.x * 4;
        this.body.velocity.z += wall.z * 4;
        this.wallRun = 0.3;
      }
    }
    // auto step-up over low obstacles (parkour feel)
    if (this.grounded && mv.len > 0.3) {
      const ahead = new CANNON.Vec3(this.pos.x + wx * 0.7, this.pos.y + 0.1, this.pos.z + wz * 0.7);
      const aheadTo = new CANNON.Vec3(ahead.x, ahead.y - 0.5, ahead.z);
      const r2 = new CANNON.RaycastResult();
      this.physics.raycastClosest(ahead, aheadTo, {}, r2);
      const up = new CANNON.Vec3(this.pos.x + wx * 0.7, this.pos.y + 1.4, this.pos.z + wz * 0.7);
      const upTo = new CANNON.Vec3(up.x, up.y - 0.6, up.z);
      const r3 = new CANNON.RaycastResult();
      this.physics.raycastClosest(up, upTo, {}, r3);
      if (r2.hasHit && !r3.hasHit && this.body.velocity.y < 1) {
        this.body.velocity.y = 6.2; // vault
      }
    }

    // dodge
    if (this.dodgeT >= 0) {
      this.dodgeT += dt;
      const p = this.dodgeT / 0.42;
      if (p >= 1) this.dodgeT = -1;
      else {
        const sp = 13 * (1 - p * 0.5);
        this.body.velocity.x = this.dodgeDir.x * sp;
        this.body.velocity.z = this.dodgeDir.z * sp;
      }
    }

    // attack
    if (this.attackT >= 0) {
      this.attackT += dt;
      const p = this.attackT / this.attackDur;
      if (!this.attackHitDone && p > 0.35) {
        this.attackHitDone = true;
        combat.meleeHit(this);
      }
      if (p >= 1) { this.attackT = -1; poseReset(this.rig); }
    }
    // parry
    if (inp.parry && this.parryT < 0) { this.parryT = 0; }
    if (!inp.parry && this.parryT >= 0) this.parryT = -1;
    if (this.parryT >= 0) this.parryT += dt;

    this.focus = inp.down('KeyF') && this.grounded && this.attackT < 0;

    // facing
    const hSpeed = Math.hypot(this.body.velocity.x, this.body.velocity.z);
    if (this.attackT >= 0 || this.focus) {
      this.facing = angleLerp(this.facing, this.yaw + Math.PI, dt * 14);
    } else if (hSpeed > 0.5) {
      const target = Math.atan2(this.body.velocity.x, this.body.velocity.z);
      this.facing = angleLerp(this.facing, target, dt * 10);
    }

    // footsteps
    if (this.grounded && hSpeed > 1.5) {
      this.stepT -= dt * hSpeed;
      if (this.stepT <= 0) { this.audio.sfx('step', { vol: sprint ? 1 : 0.6 }); this.stepT = 2.6; }
    }

    // fell out of world safety
    if (this.pos.y < -12) { this.body.position.set(0, 4, -120); this.body.velocity.setZero(); }

    this._updateVisual(dt, hSpeed);
    this._updateCamera(dt);
  }

  _wallCheck() {
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dz] of dirs) {
      const from = new CANNON.Vec3(this.pos.x, this.pos.y + 0.4, this.pos.z);
      const to = new CANNON.Vec3(this.pos.x + dx * 0.8, this.pos.y + 0.4, this.pos.z + dz * 0.8);
      const r = new CANNON.RaycastResult();
      this.physics.raycastClosest(from, to, {}, r);
      if (r.hasHit && Math.abs(r.hitNormalWorld.y) < 0.3) return { x: -dx, z: -dz };
    }
    return null;
  }

  _updateVisual(dt, hSpeed) {
    this.mesh.position.set(this.pos.x, this.pos.y - 0.42, this.pos.z);
    this.mesh.rotation.y = this.facing;
    const t = performance.now() / 1000;
    if (this.dodgeT >= 0) {
      const p = this.dodgeT / 0.42;
      this.mesh.rotation.x = p * Math.PI * 2;
      this.mesh.position.y += Math.sin(p * Math.PI) * 0.3;
    } else {
      this.mesh.rotation.x = 0;
      if (this.attackT >= 0) poseAttack(this.rig, this.attackT / this.attackDur);
      else if (this.parryT >= 0 || this.input.parry) {
        this.rig.armR.rotation.x = -1.4; this.rig.armR.rotation.z = -0.9;
        this.rig.armL.rotation.x = -1.1;
        this.rig.legL.rotation.x = 0.15; this.rig.legR.rotation.x = -0.15;
      } else if (!this.grounded) {
        this.rig.legL.rotation.x = 0.5; this.rig.legR.rotation.x = -0.4;
        this.rig.armL.rotation.x = -0.8; this.rig.armR.rotation.x = -0.5;
      } else if (hSpeed > 0.6) poseWalk(this.rig, t, hSpeed);
      else poseIdle(this.rig, t);
    }
    // sword glow pulse
    const st = STYLES[this.style];
    this.sword.userData.bladeMat.emissiveIntensity = 0.45 + (this.attackT >= 0 ? 0.8 : 0) + Math.sin(t * 3) * 0.1;
  }

  _updateMounted(dt) {
    const v = this.mounted;
    this.mesh.position.set(v.pos.x, v.pos.y + v.riderHeight, v.pos.z);
    this.mesh.rotation.y = v.facing;
    poseIdle(this.rig, performance.now() / 1000);
    this.rig.legL.rotation.x = 0.9; this.rig.legR.rotation.x = 0.9;
    this.rig.armL.rotation.x = -0.7; this.rig.armR.rotation.x = -0.7;
    this._updateCamera(dt);
  }

  _updateCamera(dt) {
    const target = this._tmp.set(this.pos.x, this.pos.y + 1.3, this.pos.z);
    if (this.mounted) target.y += this.mounted.riderHeight;
    const dist = this.camDist + (this.mounted ? 2.5 : 0);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const desired = new THREE.Vector3(
      target.x + Math.sin(this.yaw) * cp * dist,
      target.y + sp * dist,
      target.z + Math.cos(this.yaw) * cp * dist
    );
    // camera collision
    const from = new CANNON.Vec3(target.x, target.y, target.z);
    const to = new CANNON.Vec3(desired.x, desired.y, desired.z);
    const r = new CANNON.RaycastResult();
    this.physics.raycastClosest(from, to, { skipBackfaces: true, collisionFilterMask: 1 }, r);
    if (r.hasHit) {
      const hit = r.hitPointWorld;
      desired.set(hit.x, hit.y, hit.z);
      desired.lerp(target, 0.15);
    }
    const gy = terrainHeight(desired.x, desired.z) + 0.5;
    if (desired.y < gy) desired.y = gy;
    this.camPos.lerp(desired, clamp(dt * 12, 0, 1));
    this.camera.position.copy(this.camPos);
    if (this.camShake > 0) {
      this.camera.position.x += (Math.random() - 0.5) * this.camShake * 0.4;
      this.camera.position.y += (Math.random() - 0.5) * this.camShake * 0.4;
    }
    this.camTarget.lerp(target, clamp(dt * 16, 0, 1));
    this.camera.lookAt(this.camTarget);
    const targetFov = 62 + this.fovKick + (this.input.down('ShiftLeft') ? 6 : 0);
    this.camera.fov = lerp(this.camera.fov, targetFov, dt * 5);
    this.camera.updateProjectionMatrix();
  }

  serialize() {
    return {
      x: this.pos.x, y: this.pos.y, z: this.pos.z,
      hp: this.hp, breath: this.breath, money: this.money,
      style: this.style, swordLevel: this.swordLevel, outfit: this.outfit, kills: this.kills
    };
  }
  deserialize(d) {
    if (!d) return;
    this.body.position.set(d.x ?? 0, d.y ?? 3, d.z ?? -120);
    this.hp = d.hp ?? 100; this.breath = d.breath ?? 100;
    this.money = d.money ?? 300;
    this.swordLevel = d.swordLevel ?? 1;
    this.kills = d.kills ?? 0;
    this.setStyle(d.style ?? 'water');
    this.setOutfit(d.outfit ?? 0);
  }
}
