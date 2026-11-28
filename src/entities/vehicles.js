import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { toon } from '../world/terrain.js';
import { clamp, dist2, angleLerp, lerp } from '../core/utils.js';
import { terrainHeight } from '../world/terrain.js';

function makeHorseMesh(color = 0x6a4a32) {
  const g = new THREE.Group();
  const m = toon(color);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 1.7), m);
  body.position.y = 1.0; g.add(body);
  const neck = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.8, 0.4), m);
  neck.position.set(0, 1.5, 0.85); neck.rotation.x = 0.5; g.add(neck);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.35, 0.6), m);
  head.position.set(0, 1.85, 1.15); g.add(head);
  const mane = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.7, 0.5), toon(0x2a2020));
  mane.position.set(0, 1.6, 0.75); mane.rotation.x = 0.5; g.add(mane);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.6, 0.1), toon(0x2a2020));
  tail.position.set(0, 1.2, -0.9); tail.rotation.x = -0.6; g.add(tail);
  const legs = [];
  for (const [lx, lz] of [[-0.25, 0.6], [0.25, 0.6], [-0.25, -0.6], [0.25, -0.6]]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.9, 0.16), m);
    leg.position.set(lx, 0.45, lz);
    g.add(leg); legs.push(leg);
  }
  const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.15, 0.7), toon(0x8f2a3a));
  saddle.position.set(0, 1.4, -0.1); g.add(saddle);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.userData.legs = legs;
  return g;
}

function makeRickshawMesh() {
  const g = new THREE.Group();
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 1.2), toon(0x2a2a34));
  cab.position.set(0, 1.0, -0.3); g.add(cab);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.15, 0.8), toon(0x8f2a3a));
  seat.position.set(0, 1.2, -0.3); g.add(seat);
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.1, 1.3), toon(0x1a1a22));
  hood.position.set(0, 1.9, -0.4); hood.rotation.x = -0.15; g.add(hood);
  for (const s of [-1, 1]) {
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.1, 14), toon(0x3a2a20));
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(s * 0.7, 0.6, -0.3);
    g.add(wheel);
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.8), toon(0x5a4a32));
    shaft.position.set(s * 0.4, 0.8, 0.9); shaft.rotation.x = 0.25;
    g.add(shaft);
  }
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.userData.wheels = g.children.filter(c => c.geometry?.type === 'CylinderGeometry');
  return g;
}

function makeCartMesh() {
  const g = new THREE.Group();
  const bed = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.3, 2.2), toon(0x6a4a32));
  bed.position.y = 0.8; g.add(bed);
  for (const s of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 2.2), toon(0x5a3f2c));
    side.position.set(s * 0.7, 1.1, 0); g.add(side);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.12, 12), toon(0x3a2a20));
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(s * 0.8, 0.55, 0);
    g.add(wheel);
  }
  const cargo = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.6, 1.4), toon(0x9a8464));
  cargo.position.set(0, 1.2, -0.2); g.add(cargo);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

function makeTrainMesh() {
  const g = new THREE.Group();
  // locomotive
  const loco = new THREE.Group();
  const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 4.5, 12), toon(0x1a1a22));
  boiler.rotation.x = Math.PI / 2; boiler.position.set(0, 1.6, 1); loco.add(boiler);
  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 2), toon(0x2a2a34));
  cab.position.set(0, 2.0, -2.2); loco.add(cab);
  const chimney = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 1.2, 8), toon(0x1a1a22));
  chimney.position.set(0, 3.0, 2.6); loco.add(chimney);
  const front = new THREE.Mesh(new THREE.ConeGeometry(0.9, 1.2, 12), toon(0x3a3a42));
  front.rotation.x = Math.PI / 2; front.position.set(0, 1.6, 3.6); loco.add(front);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.2, 12), toon(0x4a4a52));
      w.rotation.z = Math.PI / 2;
      w.position.set(s * 1.0, 0.5, 2 - i * 1.6);
      loco.add(w);
    }
  }
  g.add(loco);
  // carriages
  for (let c = 0; c < 2; c++) {
    const car = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.3, 2.2, 5), toon(c === 0 ? 0x3a4a5a : 0x4a3a5a));
    body.position.y = 1.7; car.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.3, 5.2), toon(0x2a2a34));
    roof.position.y = 2.95; car.add(roof);
    for (let w = 0; w < 4; w++) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.7, 0.8), new THREE.MeshToonMaterial({ color: 0x3a3a42, emissive: 0xffc978, emissiveIntensity: 0.8 }));
      win.position.set(1.16, 1.9, 1.6 - w * 1.1); car.add(win);
      const win2 = win.clone(); win2.position.x = -1.16; car.add(win2);
    }
    for (const s of [-1, 1]) for (let i = 0; i < 2; i++) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.2, 10), toon(0x4a4a52));
      w.rotation.z = Math.PI / 2;
      w.position.set(s * 1.0, 0.4, 1.5 - i * 3);
      car.add(w);
    }
    car.position.z = -6 - c * 6;
    g.add(car);
  }
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

class Vehicle {
  constructor(game, kind, x, z) {
    this.game = game;
    this.kind = kind;
    this.facing = 0;
    this.speed = 0;
    this.riderHeight = kind === 'horse' ? 1.35 : kind === 'rickshaw' ? 1.1 : 1.0;
    this.maxSpeed = kind === 'horse' ? 14 : kind === 'rickshaw' ? 9 : 6;
    this.accel = kind === 'horse' ? 8 : 5;
    this.turnSpeed = kind === 'horse' ? 2.4 : 1.6;
    this.occupied = false;
    this.stepT = 0;
    const mesh = kind === 'horse' ? makeHorseMesh() : kind === 'rickshaw' ? makeRickshawMesh() : makeCartMesh();
    this.mesh = mesh;
    game.scene.add(mesh);
    this.body = new CANNON.Body({
      mass: kind === 'horse' ? 120 : 80,
      shape: new CANNON.Box(new CANNON.Vec3(0.6, 0.7, 1.1)),
      position: new CANNON.Vec3(x, terrainHeight(x, z) + 1.2, z),
      fixedRotation: true, linearDamping: 0.3
    });
    this.body.allowSleep = false;
    game.physics.addBody(this.body);
    this.home = { x, z };
    this.wanderT = 0;
    this.wanderDir = Math.random() * Math.PI * 2;
  }
  get pos() { return this.body.position; }

  update(dt, player) {
    if (this.occupied) {
      const inp = this.game.input;
      const mv = inp.moveVector();
      const throttle = -mv.z;
      const steer = mv.x;
      this.speed = lerp(this.speed, throttle * this.maxSpeed, dt * this.accel / 3);
      if (Math.abs(this.speed) > 0.5) this.facing -= steer * this.turnSpeed * dt * Math.sign(this.speed);
      if (inp.justPressed('Space') && this.kind === 'horse') {
        this.body.velocity.y = 7.5;
        this.game.audio.sfx('jump');
      }
      this.body.velocity.x = Math.sin(this.facing) * this.speed;
      this.body.velocity.z = Math.cos(this.facing) * this.speed;
      player.body.position.set(this.pos.x, this.pos.y + 1, this.pos.z);
      player.body.velocity.set(0, 0, 0);
      if (Math.abs(this.speed) > 3) {
        this.stepT -= dt * Math.abs(this.speed);
        if (this.stepT <= 0) {
          this.game.audio.sfx(this.kind === 'horse' ? 'horse' : 'step', { vol: 0.7 });
          this.stepT = 3;
        }
      }
    } else {
      // idle wander for horse
      if (this.kind === 'horse') {
        this.wanderT -= dt;
        if (this.wanderT <= 0) { this.wanderT = 3 + Math.random() * 5; this.wanderDir = Math.random() * Math.PI * 2; }
        const dx = this.home.x - this.pos.x, dz = this.home.z - this.pos.z;
        if (Math.hypot(dx, dz) > 10) this.wanderDir = Math.atan2(dx, dz);
        this.speed = lerp(this.speed, 1.2, dt);
        this.facing = angleLerp(this.facing, this.wanderDir, dt);
        this.body.velocity.x = Math.sin(this.facing) * this.speed;
        this.body.velocity.z = Math.cos(this.facing) * this.speed;
      } else {
        this.body.velocity.x = 0; this.body.velocity.z = 0;
      }
    }
    const gy = terrainHeight(this.pos.x, this.pos.z);
    if (this.pos.y < gy + 0.5) this.body.position.y = gy + 1.0;
    this.mesh.position.set(this.pos.x, this.pos.y - 0.7, this.pos.z);
    this.mesh.rotation.y = this.facing;
    // leg/wheel animation
    const t = performance.now() / 1000;
    if (this.mesh.userData.legs) {
      const sw = Math.sin(t * 8 * Math.max(Math.abs(this.speed) / 6, 0.2)) * 0.5 * Math.min(Math.abs(this.speed) / 4, 1);
      this.mesh.userData.legs[0].rotation.x = sw;
      this.mesh.userData.legs[3].rotation.x = sw;
      this.mesh.userData.legs[1].rotation.x = -sw;
      this.mesh.userData.legs[2].rotation.x = -sw;
    }
  }
}

class Train {
  constructor(game) {
    this.game = game;
    this.mesh = makeTrainMesh();
    game.scene.add(this.mesh);
    this.z = -280;
    this.dir = 1;
    this.speed = 0;
    this.maxSpeed = 16;
    this.state = 'moving'; // moving | stopping | waiting
    this.waitT = 0;
    this.x = 250;
    this.facing = 0;
    this.riderHeight = 1.2;
    this.kind = 'train';
    this.occupied = false;
    this.whistleT = 8;
    this.body = new CANNON.Body({
      mass: 0, type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Box(new CANNON.Vec3(1.3, 1.6, 9)),
      position: new CANNON.Vec3(this.x, terrainHeight(this.x, this.z) + 1.6, this.z)
    });
    game.physics.addBody(this.body);
    this.smokeT = 0;
  }
  get pos() { return this.body.position; }
  update(dt, player) {
    const stopZ = -60;
    if (this.state === 'moving') {
      this.speed = lerp(this.speed, this.maxSpeed * this.dir, dt * 0.4);
      this.z += this.speed * dt;
      // approach station -> stop
      if (this.dir > 0 && this.z > stopZ - 30 && this.z < stopZ && !this._stoppedThisRun) {
        this.state = 'stopping';
      }
      if (this.z > 300) { this.dir = -1; this._stoppedThisRun = false; }
      if (this.z < -300) { this.dir = 1; this._stoppedThisRun = false; }
    } else if (this.state === 'stopping') {
      this.speed = lerp(this.speed, 0, dt * 1.5);
      this.z += this.speed * dt;
      if (Math.abs(this.speed) < 0.3) {
        this.state = 'waiting'; this.waitT = 18; this.speed = 0;
        this.z = stopZ; this._stoppedThisRun = true;
        this.game.audio.sfx('train');
        this.game.ui.toast('Поезд прибыл на станцию Тайсё', 'gold');
      }
    } else if (this.state === 'waiting') {
      this.waitT -= dt;
      if (this.waitT <= 0) { this.state = 'moving'; this.game.audio.sfx('train'); }
    }
    this.facing = this.dir > 0 ? 0 : Math.PI;
    const y = terrainHeight(this.x, this.z);
    this.body.position.set(this.x, y + 1.6, this.z);
    this.body.velocity.set(0, 0, this.speed);
    this.mesh.position.set(this.x, y + 0.1, this.z);
    this.mesh.rotation.y = this.facing;
    // smoke
    this.smokeT -= dt;
    if (this.smokeT <= 0 && Math.abs(this.speed) > 1) {
      this.smokeT = 0.25;
      this.game.fx.burst(this.x, y + 4.2, this.z + 2.6 * this.dir, 0x8a8a92, 3, 1.5, 1.2, 3);
    }
    this.whistleT -= dt;
    if (this.whistleT <= 0) { this.whistleT = 25 + Math.random() * 20; this.game.audio.sfx('train'); }
    if (this.occupied) {
      player.body.position.set(this.x, y + 3.2, this.z - 2);
      player.body.velocity.set(0, 0, 0);
    }
  }
}

export class VehicleManager {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.train = null;
  }
  populate() {
    this.list.push(new Vehicle(this.game, 'horse', 150, 126));
    this.list.push(new Vehicle(this.game, 'horse', 146, 118));
    this.list.push(new Vehicle(this.game, 'horse', -20, -100));
    this.list.push(new Vehicle(this.game, 'rickshaw', 20, 14));
    this.list.push(new Vehicle(this.game, 'rickshaw', -40, 14));
    this.list.push(new Vehicle(this.game, 'cart', -230, -30));
    this.list.push(new Vehicle(this.game, 'cart', 240, -40));
    this.train = new Train(this.game);
  }
  nearest(px, pz) {
    let best = null, bd = 3.5;
    for (const v of this.list) {
      const d = dist2(v.pos.x, v.pos.z, px, pz);
      if (d < bd) { bd = d; best = v; }
    }
    // train boarding when waiting at station
    if (this.train && this.train.state === 'waiting') {
      const d = dist2(this.train.pos.x, this.train.pos.z, px, pz);
      if (d < 6) { best = this.train; }
    }
    return best;
  }
  mount(v) {
    const p = this.game.player;
    v.occupied = true;
    p.mounted = v;
    this.game.ui.toast(v.kind === 'horse' ? 'Верхом! Пробел — прыжок, E — спешиться' : v.kind === 'train' ? 'На борту поезда. E — сойти' : 'За рулём. E — выйти', 'gold');
  }
  dismount() {
    const p = this.game.player;
    if (!p.mounted) return;
    const v = p.mounted;
    v.occupied = false;
    p.mounted = null;
    p.body.position.set(v.pos.x + 1.5, v.pos.y + 1, v.pos.z);
    p.body.velocity.set(0, 0, 0);
  }
  update(dt) {
    const p = this.game.player;
    for (const v of this.list) v.update(dt, p);
    if (this.train) this.train.update(dt, p);
  }
}
