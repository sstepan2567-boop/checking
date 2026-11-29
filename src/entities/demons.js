import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { makeHumanoid, poseWalk, poseIdle, poseAttack } from './character.js';
import { clamp, dist2, rand, angleLerp, pick } from '../core/utils.js';
import { terrainHeight } from '../world/terrain.js';

export const DEMON_TYPES = {
  crawler: { name: 'Ползун', hp: 60, speed: 4.2, dmg: 10, scale: 0.9, color: 0x4a3a5a, eyes: 0xff3050, radius: 0.5, attackRange: 1.8, attackCd: 1.4, reward: 25 },
  brute: { name: 'Громила', hp: 160, speed: 2.6, dmg: 22, scale: 1.5, color: 0x3a4a3a, eyes: 0xff6030, radius: 0.8, attackRange: 2.4, attackCd: 2.2, reward: 60 },
  stinger: { name: 'Жало', hp: 80, speed: 5.4, dmg: 14, scale: 1.0, color: 0x5a3a4a, eyes: 0xd050ff, radius: 0.5, attackRange: 2.0, attackCd: 1.1, reward: 40 },
  shade: { name: 'Тень', hp: 100, speed: 3.6, dmg: 18, scale: 1.1, color: 0x2a2a3a, eyes: 0x50d0ff, radius: 0.55, attackRange: 2.2, attackCd: 1.8, reward: 55, regen: 6 },
  boss: { name: 'Нижняя Луна · Кагуцути', hp: 900, speed: 3.4, dmg: 30, scale: 2.1, color: 0x3a2a4a, eyes: 0xff2080, radius: 1.1, attackRange: 3.2, attackCd: 1.6, reward: 500, regen: 4, boss: true }
};

let _id = 0;
export class Demon {
  constructor(game, type, x, z) {
    this.game = game;
    this.id = _id++;
    this.type = type;
    const def = DEMON_TYPES[type];
    this.def = def;
    this.hp = def.hp; this.maxHp = def.hp;
    this.radius = def.radius;
    this.boss = !!def.boss;
    this.dead = false;
    this.aggro = false;
    this.stagger = 0;
    this.attackT = -1;
    this.attackCd = rand(0.5, def.attackCd);
    this.state = 'patrol';
    this.patrolTarget = new THREE.Vector3(x + rand(-12, 12), 0, z + rand(-12, 12));
    this.home = new THREE.Vector3(x, 0, z);
    this.facing = rand(0, Math.PI * 2);
    this.lastHit = -99;
    this.burnT = 0;
    this.regenDelay = 0;
    this.skillCd = 5;
    this.teleportCd = 0;
    this.deathAnim = 0;
    this.spitCd = 3;

    this.body = new CANNON.Body({
      mass: this.boss ? 200 : 60,
      shape: new CANNON.Sphere(def.radius * 0.8),
      position: new CANNON.Vec3(x, terrainHeight(x, z) + 1.5, z),
      fixedRotation: true,
      linearDamping: 0.4
    });
    this.body.allowSleep = false;
    game.physics.addBody(this.body);

    this.mesh = makeHumanoid({
      skin: def.color, hair: 0x1a1420, outfit: 0x2a2230, accent: 0x6a2a3a,
      pants: 0x221a26, scale: def.scale, demon: true, eyes: def.eyes
    });
    this.rig = this.mesh.userData.rig;
    game.scene.add(this.mesh);
    if (game.valley) game.valley.register(this.mesh);
    // boss aura light
    if (this.boss) {
      this.aura = new THREE.PointLight(0xff2080, 2, 14);
      this.mesh.add(this.aura);
      this.aura.position.y = 1.5;
    }
    // health bar sprite
    this.barCanvas = document.createElement('canvas');
    this.barCanvas.width = 64; this.barCanvas.height = 8;
    this.barTex = new THREE.CanvasTexture(this.barCanvas);
    this.barSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.barTex, depthWrite: false, transparent: true }));
    this.barSprite.scale.set(1.4, 0.18, 1);
    this.barSprite.position.y = 2.1 * def.scale;
    this.mesh.add(this.barSprite);
    this._drawBar();
  }

  get pos() { return this.body.position; }

  _drawBar() {
    const g = this.barCanvas.getContext('2d');
    g.clearRect(0, 0, 64, 8);
    g.fillStyle = 'rgba(10,6,18,0.8)'; g.fillRect(0, 0, 64, 8);
    const p = clamp(this.hp / this.maxHp, 0, 1);
    g.fillStyle = this.boss ? '#ff2080' : '#e8434a';
    g.fillRect(1, 1, 62 * p, 6);
    this.barTex.needsUpdate = true;
  }

  update(dt, player, sky) {
    if (this.dead) {
      this.deathAnim += dt;
      const p = clamp(this.deathAnim / 1.2, 0, 1);
      this.mesh.scale.setScalar(this.def.scale * (1 - p));
      this.mesh.position.y -= dt * 0.5;
      this.mesh.rotation.y += dt * 3;
      this.mesh.traverse(o => { if (o.isMesh && o.material) o.material.transparent = true, o.material.opacity = 1 - p; });
      if (p >= 1) this._remove();
      return;
    }
    const px = player.pos.x, pz = player.pos.z;
    const dist = dist2(this.pos.x, this.pos.z, px, pz);
    this.stagger = Math.max(0, this.stagger - dt);
    this.attackCd -= dt;
    this.skillCd -= dt;
    this.teleportCd -= dt;
    this.spitCd -= dt;

    // sunlight burn
    if (sky.sunUp && sky.isDay && !player.mounted) {
      const shade = this._inShade();
      if (!shade) {
        this.burnT += dt;
        if (this.burnT > 0.4) {
          this.hp -= dt * 40;
          if (Math.random() < dt * 8) this.game.fx.burst(this.pos.x, this.pos.y + 1, this.pos.z, 0xffa040, 4, 3, 0.5, 3);
          if (this.hp <= 0) { this.game.demons.kill(this, 'sun'); return; }
        }
      } else this.burnT = Math.max(0, this.burnT - dt);
    } else this.burnT = 0;

    // regen (demons regenerate unless recently hit by blade)
    if (this.game.time - this.lastHit > 4 && this.hp < this.maxHp) {
      this.hp = clamp(this.hp + (this.def.regen || 2.5) * dt, 0, this.maxHp);
    }

    // AI state machine
    const aggroRange = this.boss ? 60 : (sky.night > 0.5 ? 30 : 16);
    if (!this.aggro && dist < aggroRange && !player.dead) this.aggro = true;
    if (this.aggro && player.dead) this.aggro = false;
    if (this.aggro && dist > 70 && !this.boss) this.aggro = false;

    let moveX = 0, moveZ = 0, speed = this.def.speed;
    if (this.stagger > 0) {
      this.state = 'stagger';
    } else if (this.attackT >= 0) {
      this.attackT += dt;
      const p = this.attackT / 0.6;
      if (p > 0.45 && !this.attackHitDone) {
        this.attackHitDone = true;
        if (dist < this.def.attackRange + 0.6) {
          const res = player.damage(this.def.dmg, this);
          if (res === 'parry') {
            this.stagger = 1.4;
            this.game.fx.burst(this.pos.x, this.pos.y + 1.4, this.pos.z, 0xffe080, 18, 6, 0.5);
            this.game.ui.toast('Парирование! Ударь по шее!', 'gold');
          }
        }
      }
      if (p >= 1) { this.attackT = -1; this.attackCd = this.def.attackCd; }
      this.state = 'attack';
    } else if (this.aggro) {
      // retreat if low hp (non-boss)
      if (!this.boss && this.hp < this.maxHp * 0.22 && dist < 8) {
        this.state = 'retreat';
        const dx = this.pos.x - px, dz = this.pos.z - pz;
        const len = Math.hypot(dx, dz) || 1;
        moveX = dx / len; moveZ = dz / len; speed *= 1.3;
      } else if (dist < this.def.attackRange && this.attackCd <= 0) {
        this.attackT = 0; this.attackHitDone = false;
        this.state = 'attack';
        this.game.audio.sfx('growl', { vol: 0.6 });
      } else {
        this.state = 'chase';
        const dx = px - this.pos.x, dz = pz - this.pos.z;
        const len = Math.hypot(dx, dz) || 1;
        moveX = dx / len; moveZ = dz / len;
        // shade teleport
        if (this.type === 'shade' && this.teleportCd <= 0 && dist > 6 && dist < 24) {
          this.teleportCd = 7;
          const a = rand(0, Math.PI * 2);
          const nx = px + Math.cos(a) * 3, nz = pz + Math.sin(a) * 3;
          this.game.fx.burst(this.pos.x, this.pos.y + 1, this.pos.z, 0x50d0ff, 20, 5, 0.5);
          this.body.position.set(nx, terrainHeight(nx, nz) + 1.2, nz);
          this.game.fx.burst(nx, terrainHeight(nx, nz) + 2, nz, 0x50d0ff, 20, 5, 0.5);
        }
        // stinger spit projectile
        if (this.type === 'stinger' && this.spitCd <= 0 && dist > 5 && dist < 18) {
          this.spitCd = 4;
          this.game.demons.spit(this, player);
        }
        // boss skills
        if (this.boss && this.skillCd <= 0) {
          this.skillCd = 6;
          this._bossSkill(player);
        }
      }
      this.facing = angleLerp(this.facing, Math.atan2(px - this.pos.x, pz - this.pos.z), dt * 6);
    } else {
      // patrol
      this.state = 'patrol';
      const dx = this.patrolTarget.x - this.pos.x, dz = this.patrolTarget.z - this.pos.z;
      const len = Math.hypot(dx, dz);
      if (len < 2) {
        this.patrolTarget.set(this.home.x + rand(-16, 16), 0, this.home.z + rand(-16, 16));
      } else {
        moveX = dx / len; moveZ = dz / len; speed *= 0.4;
        this.facing = angleLerp(this.facing, Math.atan2(moveX, moveZ), dt * 4);
      }
    }

    if (this.stagger > 0) { moveX = 0; moveZ = 0; }
    this.body.velocity.x = moveX * speed;
    this.body.velocity.z = moveZ * speed;
    // keep on ground
    const gy = terrainHeight(this.pos.x, this.pos.z);
    if (this.pos.y < gy + 0.4) this.body.position.y = gy + 0.9;

    // visual
    this.mesh.position.set(this.pos.x, this.pos.y - 0.42 * this.def.scale, this.pos.z);
    this.mesh.rotation.y = this.facing;
    const t = performance.now() / 1000 + this.id;
    const moving = Math.hypot(moveX, moveZ) > 0.1;
    if (this.attackT >= 0) poseAttack(this.rig, this.attackT / 0.6);
    else if (this.stagger > 0) { this.rig.torso.rotation.x = 0.4; this.rig.armL.rotation.x = 0.5; this.rig.armR.rotation.x = 0.5; }
    else if (moving) poseWalk(this.rig, t, speed);
    else poseIdle(this.rig, t);
    if (this.stagger <= 0) this.rig.torso.rotation.x = 0;
    this.barSprite.visible = dist < 40;
    if (this.hp !== this._lastHp) { this._drawBar(); this._lastHp = this.hp; }
    if (this.boss && this.aura) this.aura.intensity = 1.5 + Math.sin(t * 4) * 0.6;
  }

  _inShade() {
    // under forest canopy or inside building footprint counts as shade
    const x = this.pos.x, z = this.pos.z;
    if (z < -195) return true; // forest
    for (const b of this.game.world.buildings) {
      if (Math.abs(x - b.x) < b.w / 2 + 1 && Math.abs(z - b.z) < b.d / 2 + 1) return true;
    }
    return false;
  }

  _bossSkill(player) {
    const px = player.pos.x, pz = player.pos.z;
    const r = Math.random();
    if (r < 0.4) {
      // shockwave ring
      this.game.fx.ring(this.pos.x, this.pos.y, this.pos.z, 0xff2080, 10, 0.8);
      this.game.audio.sfx('skill', { kind: 'flame' });
      const dist = dist2(this.pos.x, this.pos.z, px, pz);
      if (dist < 9) {
        setTimeout(() => {
          if (!this.dead && dist2(this.pos.x, this.pos.z, player.pos.x, player.pos.z) < 9) {
            player.damage(24, this);
          }
        }, 600);
      }
    } else if (r < 0.7) {
      // summon crawlers
      this.game.ui.toast('Кагуцути призывает прислужников!', 'red');
      for (let i = 0; i < 2; i++) {
        const a = rand(0, Math.PI * 2);
        this.game.demons.spawn('crawler', this.pos.x + Math.cos(a) * 6, this.pos.z + Math.sin(a) * 6, true);
      }
    } else {
      // dash
      const dx = px - this.pos.x, dz = pz - this.pos.z;
      const len = Math.hypot(dx, dz) || 1;
      this.body.velocity.x = dx / len * 16;
      this.body.velocity.z = dz / len * 16;
      this.game.fx.burst(this.pos.x, this.pos.y + 1, this.pos.z, 0xff2080, 24, 7, 0.6);
    }
  }

  _remove() {
    if (this._removed) return;
    this._removed = true;
    this.game.physics.removeBody(this.body);
    this.game.scene.remove(this.mesh);
    this.mesh.traverse(o => {
      if (o.isMesh) { o.geometry.dispose(); }
    });
    this.barTex.dispose();
    this.game.demons._cleanup(this);
  }
}

export class DemonManager {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.projectiles = [];
    this.spawnTimer = 4;
    this.maxDemons = 14;
    this.boss = null;
    this.nightSpawned = false;
    this.totalKills = 0;
    this.sunKills = 0;
  }

  spawn(type, x, z, minion = false) {
    if (this.list.length >= this.maxDemons + (minion ? 4 : 0)) return null;
    const d = new Demon(this.game, type, x, z);
    this.list.push(d);
    if (d.boss) this.boss = d;
    return d;
  }

  kill(d, cause) {
    if (d.dead) return;
    d.dead = true;
    d.deathAnim = 0;
    this.totalKills++;
    if (cause === 'sun') this.sunKills++;
    this.game.audio.sfx('demonDie');
    const col = cause === 'sun' ? 0xffa040 : cause === 'neck' ? 0xffe080 : 0xd050ff;
    this.game.fx.burst(d.pos.x, d.pos.y + 1, d.pos.z, col, d.boss ? 80 : 30, d.boss ? 10 : 6, 0.9, 4);
    this.game.fx.ring(d.pos.x, d.pos.y, d.pos.z, col, d.boss ? 8 : 3, 0.6);
    if (cause === 'neck') this.game.ui.toast('Обезглавлен!', 'gold');
    if (cause === 'sun') this.game.ui.toast('Демон сгорел на рассвете', 'gold');
    this.game.physics.removeBody(d.body);
    // reward
    const player = this.game.player;
    player.kills++;
    const reward = d.def.reward + Math.floor(Math.random() * 15);
    player.money += reward;
    this.game.audio.sfx('coin');
    this.game.ui.toast(`+${reward} мон`, 'gold');
    if (d.boss) {
      this.boss = null;
      this.game.missions.onBossKilled(cause);
    }
    this.game.missions.onKill(d, cause);
  }

  spit(d, player) {
    const geo = new THREE.SphereGeometry(0.18, 6, 5);
    const mat = new THREE.MeshBasicMaterial({ color: 0xd050ff });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(d.pos.x, d.pos.y + 1.2, d.pos.z);
    this.game.scene.add(m);
    const dx = player.pos.x - d.pos.x, dz = player.pos.z - d.pos.z;
    const len = Math.hypot(dx, dz) || 1;
    this.projectiles.push({ mesh: m, vx: dx / len * 14, vy: 3, vz: dz / len * 14, life: 3, dmg: 12, from: d });
    this.game.audio.sfx('swing', { vol: 0.5 });
  }

  _cleanup(d) {
    const i = this.list.indexOf(d);
    if (i >= 0) this.list.splice(i, 1);
  }

  update(dt, sky) {
    const player = this.game.player;
    // night spawning around player / city
    this.spawnTimer -= dt;
    if (sky.night > 0.6 && this.spawnTimer <= 0 && !player.dead) {
      this.spawnTimer = rand(6, 12);
      const active = this.list.filter(d => !d.dead && !d.boss).length;
      if (active < this.maxDemons) {
        const a = rand(0, Math.PI * 2);
        const r = rand(28, 55);
        let x = player.pos.x + Math.cos(a) * r;
        let z = player.pos.z + Math.sin(a) * r;
        x = clamp(x, -330, 330); z = clamp(z, -330, 330);
        const types = ['crawler', 'crawler', 'stinger', 'brute', 'shade'];
        this.spawn(pick(types), x, z);
      }
    }
    // day: demons flee to forest / burn
    for (const d of this.list) d.update(dt, player, sky);
    // projectiles
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.vy -= 6 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const dist = dist2(p.mesh.position.x, p.mesh.position.z, player.pos.x, player.pos.z);
      if (dist < 0.9 && Math.abs(p.mesh.position.y - player.pos.y - 1) < 1.6) {
        player.damage(p.dmg, p.from);
        p.life = 0;
      }
      if (p.life <= 0 || p.mesh.position.y < terrainHeight(p.mesh.position.x, p.mesh.position.z)) {
        this.game.fx.burst(p.mesh.position.x, p.mesh.position.y, p.mesh.position.z, 0xd050ff, 8, 3, 0.4);
        this.game.scene.remove(p.mesh);
        p.mesh.geometry.dispose(); p.mesh.material.dispose();
        this.projectiles.splice(i, 1);
      }
    }
  }

  clear() {
    for (const d of [...this.list]) { d._remove(); }
    this.list = [];
    this.boss = null;
    for (const p of this.projectiles) { this.game.scene.remove(p.mesh); }
    this.projectiles = [];
  }
}
