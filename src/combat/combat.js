import * as THREE from 'three';
import { STYLES } from '../entities/player.js';
import { clamp, dist2 } from '../core/utils.js';

export class Combat {
  constructor(game) {
    this.game = game;
    this.slowmoT = 0;
    this.hitStop = 0;
  }

  get player() { return this.game.player; }
  get demons() { return this.game.demons; }
  get fx() { return this.game.fx; }

  meleeHit(player) {
    const st = STYLES[player.style];
    const px = player.pos.x, pz = player.pos.z, py = player.pos.y;
    const fx = Math.sin(player.facing), fz = Math.cos(player.facing);
    const reach = 2.6 + player.swordLevel * 0.15;
    const baseDmg = (14 + player.swordLevel * 5) * st.dmg;
    let hitAny = false;
    // sword tip world position for trail
    const tip = new THREE.Vector3();
    player.sword.userData.tip.getWorldPosition(tip);
    const base = new THREE.Vector3(px + fx * 0.5, py + 1.1, pz + fz * 0.5);
    const end = new THREE.Vector3(px + fx * reach, py + 1.0, pz + fz * reach);
    this.fx.slashTrail(base, end, st.trail, 0.55, 0.25);

    for (const d of this.demons.list) {
      if (d.dead) continue;
      const dx = d.pos.x - px, dz = d.pos.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > reach + d.radius) continue;
      const dot = (dx * fx + dz * fz) / (dist || 1);
      if (dot < 0.25) continue; // must be in front
      // neck crit: airborne attack, from behind (demon faces away), or during stagger
      const behind = (Math.sin(d.facing) * -dx + Math.cos(d.facing) * -dz) / (dist || 1) < -0.35;
      const airborne = !player.grounded;
      const crit = airborne || behind || d.stagger > 0 || player.style === 'thunder' && Math.random() < 0.25;
      const dmg = baseDmg * (crit ? 2.6 : 1) * (0.9 + Math.random() * 0.2);
      const neckKill = crit && (d.hp - dmg <= 0 || d.stagger > 0);
      this._applyHit(d, dmg, crit, neckKill, player);
      hitAny = true;
    }
    // NPC guards / civilians react
    this.game.npcs.onPlayerAttack(px, pz, hitAny);
    if (hitAny) {
      player.combo++;
      player.comboT = 2.2;
      this.hitStop = 0.045;
      this.game.audio.sfx('hit');
    }
  }

  _applyHit(d, dmg, crit, neckKill, player) {
    d.hp -= dmg;
    d.stagger = Math.max(d.stagger, crit ? 0.8 : 0.25);
    d.aggro = true;
    d.lastHit = this.game.time;
    const st = STYLES[player.style];
    this.fx.burst(d.pos.x, d.pos.y + 1.2, d.pos.z, crit ? 0xffe080 : st.trail, crit ? 22 : 10, crit ? 7 : 4, 0.5);
    this.fx.damageText(d.pos.x, d.pos.y + 2.2, d.pos.z, String(Math.round(dmg)), crit ? '#ffe080' : '#ffffff');
    if (crit) {
      this.game.audio.sfx('crit');
      this.slowmoT = 0.35;
      player.fovKick = 8;
      player.camShake = 0.3;
    }
    if (neckKill || d.hp <= 0) {
      this.demons.kill(d, neckKill ? 'neck' : 'blade');
    }
  }

  useSkill(player, idx) {
    if (player.skillCd[idx] > 0 || player.mounted || player.dead) return false;
    const st = STYLES[player.style];
    const costs = [22, 34, 55];
    const cds = [3.5, 6, 11];
    if (player.breath < costs[idx]) { this.game.ui.toast('Не хватает дыхания', 'red'); return false; }
    player.breath -= costs[idx];
    player.skillCd[idx] = cds[idx];
    player.attackT = 0; player.attackDur = 0.5; player.attackHitDone = true;
    const px = player.pos.x, py = player.pos.y, pz = player.pos.z;
    const fx = Math.sin(player.facing), fz = Math.cos(player.facing);
    this.game.audio.sfx('skill', { kind: player.style });
    player.fovKick = 10;
    player.camShake = 0.35;

    const hitInRadius = (radius, dmgMul, critChance = 0.3) => {
      let hits = 0;
      for (const d of this.demons.list) {
        if (d.dead) continue;
        const dist = dist2(px, pz, d.pos.x, d.pos.z);
        if (dist > radius + d.radius) continue;
        const crit = Math.random() < critChance || d.stagger > 0;
        const dmg = (18 + player.swordLevel * 6) * st.dmg * dmgMul * (crit ? 2.2 : 1);
        this._applyHit(d, dmg, crit, crit && d.hp - dmg <= 0, player);
        hits++;
      }
      return hits;
    };
    const hitInCone = (range, angle, dmgMul) => {
      let hits = 0;
      for (const d of this.demons.list) {
        if (d.dead) continue;
        const dx = d.pos.x - px, dz = d.pos.z - pz;
        const dist = Math.hypot(dx, dz);
        if (dist > range + d.radius) continue;
        const dot = (dx * fx + dz * fz) / (dist || 1);
        if (dot < Math.cos(angle)) continue;
        const crit = d.stagger > 0 || Math.random() < 0.35;
        const dmg = (18 + player.swordLevel * 6) * st.dmg * dmgMul * (crit ? 2.2 : 1);
        this._applyHit(d, dmg, crit, crit && d.hp - dmg <= 0, player);
        hits++;
      }
      return hits;
    };

    const s = player.style;
    if (s === 'water') {
      if (idx === 0) { // Water Surface Slash — dash forward
        player.body.velocity.x = fx * 16; player.body.velocity.z = fz * 16;
        this.fx.slashTrail(new THREE.Vector3(px, py + 1, pz), new THREE.Vector3(px + fx * 6, py + 1, pz + fz * 6), st.trail, 1.1, 0.4);
        hitInCone(6, 0.7, 1.5);
        this.fx.burst(px + fx * 3, py + 1, pz + fz * 3, st.trail, 26, 6, 0.6);
      } else if (idx === 1) { // Water Wheel — spinning AoE
        this.fx.ring(px, py, pz, st.trail, 5, 0.55);
        this.fx.burst(px, py + 1, pz, st.trail, 40, 7, 0.7, 4);
        hitInRadius(4.5, 1.8);
        player.body.velocity.y = 6;
      } else { // Whirlpool — big AoE + pull
        this.fx.ring(px, py, pz, st.trail, 8, 0.8);
        this.fx.ring(px, py + 0.5, pz, 0xffffff, 6, 0.6);
        this.fx.burst(px, py + 1, pz, st.trail, 60, 9, 0.9, 5);
        for (const d of this.demons.list) {
          if (d.dead) continue;
          const dist = dist2(px, pz, d.pos.x, d.pos.z);
          if (dist < 9) {
            const dx = px - d.pos.x, dz = pz - d.pos.z;
            d.body.velocity.x += dx / dist * 8; d.body.velocity.z += dz / dist * 8;
            d.stagger = 1.2;
          }
        }
        hitInRadius(7, 2.4, 0.5);
        this.slowmoT = 0.3;
      }
    } else if (s === 'flame') {
      if (idx === 0) { // Unknowing Fire — charging dash
        player.body.velocity.x = fx * 20; player.body.velocity.z = fz * 20;
        this.fx.slashTrail(new THREE.Vector3(px, py + 1, pz), new THREE.Vector3(px + fx * 8, py + 1.2, pz + fz * 8), st.trail, 1.3, 0.45);
        this.fx.burst(px + fx * 4, py + 1, pz + fz * 4, 0xff6030, 34, 8, 0.7, 3);
        hitInCone(8, 0.6, 2.0);
      } else if (idx === 1) { // Rising Scorching Sun — uppercut ring
        this.fx.ring(px, py, pz, 0xff8040, 5.5, 0.6);
        this.fx.burst(px, py + 1.5, pz, 0xffa050, 44, 8, 0.8, 7);
        hitInRadius(4.5, 2.1);
        player.body.velocity.y = 9;
      } else { // Rengoku — massive flame burst
        this.fx.ring(px, py, pz, 0xff5020, 10, 0.9);
        this.fx.ring(px, py + 1, pz, 0xffd080, 7, 0.7);
        this.fx.burst(px, py + 1, pz, 0xff6030, 80, 12, 1.0, 8);
        hitInRadius(8, 3.2, 0.55);
        this.slowmoT = 0.4;
        player.camShake = 0.6;
      }
    } else { // thunder
      if (idx === 0) { // Thunderclap — teleport dash to nearest demon
        let best = null, bd = 18;
        for (const d of this.demons.list) {
          if (d.dead) continue;
          const dist = dist2(px, pz, d.pos.x, d.pos.z);
          if (dist < bd) { bd = dist; best = d; }
        }
        if (best) {
          this.fx.slashTrail(new THREE.Vector3(px, py + 1, pz), new THREE.Vector3(best.pos.x, best.pos.y + 1, best.pos.z), st.trail, 0.8, 0.4);
          const dx = best.pos.x - px, dz = best.pos.z - pz;
          const len = Math.hypot(dx, dz) || 1;
          player.body.position.x = best.pos.x - dx / len * 1.6;
          player.body.position.z = best.pos.z - dz / len * 1.6;
          player.body.velocity.x = 0; player.body.velocity.z = 0;
          this.fx.burst(best.pos.x, best.pos.y + 1, best.pos.z, 0xfff080, 30, 9, 0.5);
          const dmg = (22 + player.swordLevel * 7) * st.dmg * 2.2;
          this._applyHit(best, dmg, true, best.hp - dmg <= 0, player);
          this.slowmoT = 0.3;
        } else {
          player.body.velocity.x = fx * 24; player.body.velocity.z = fz * 24;
          this.fx.slashTrail(new THREE.Vector3(px, py + 1, pz), new THREE.Vector3(px + fx * 10, py + 1, pz + fz * 10), st.trail, 0.7, 0.35);
          hitInCone(10, 0.4, 1.8);
        }
      } else if (idx === 1) { // Six-fold — multi hit cone
        for (let i = 0; i < 6; i++) {
          const a = player.facing + (i - 2.5) * 0.18;
          this.fx.slashTrail(
            new THREE.Vector3(px, py + 1, pz),
            new THREE.Vector3(px + Math.sin(a) * 5, py + 1 + (i % 2) * 0.4, pz + Math.cos(a) * 5),
            st.trail, 0.4, 0.3 + i * 0.03
          );
        }
        this.fx.burst(px + fx * 3, py + 1, pz + fz * 3, 0xfff080, 36, 8, 0.6);
        hitInCone(5.5, 0.8, 2.2);
      } else { // Thunder God — lightning AoE
        this.fx.ring(px, py, pz, 0xfff080, 9, 0.8);
        this.fx.burst(px, py + 2, pz, 0xffffc0, 70, 11, 0.9, 10);
        for (const d of this.demons.list) {
          if (!d.dead && dist2(px, pz, d.pos.x, d.pos.z) < 9) d.stagger = 1.6;
        }
        hitInRadius(8, 2.8, 0.6);
        this.slowmoT = 0.45;
        player.camShake = 0.55;
        this.game.sky.lightning = 0.8;
      }
    }
    this.game.npcs.onPlayerAttack(px, pz, true);
    return true;
  }

  update(dt) {
    this.slowmoT = Math.max(0, this.slowmoT - dt);
    this.hitStop = Math.max(0, this.hitStop - dt);
  }

  get timeScale() {
    if (this.hitStop > 0) return 0.08;
    if (this.slowmoT > 0) return 0.3;
    return 1;
  }
}
