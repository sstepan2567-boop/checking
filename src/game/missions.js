import * as THREE from 'three';
import { dist2, clamp } from '../core/utils.js';
import { POIS } from '../world/world.js';
import { terrainHeight } from '../world/terrain.js';

// Story missions + side quests. Data-driven step machine.
const STORY = [
  {
    id: 'm1', title: 'I. Путь клинка',
    intro: 'Наставник ждёт у храма. Найди его и докажи, что достоин клинка Ничирин.',
    steps: [
      { type: 'goto', x: 0, z: -128, r: 6, text: 'Дойди до храма Убуяшики' },
      { type: 'talk', who: 'mentor', text: 'Поговори с наставником' },
      { type: 'kill', count: 2, text: 'Истреби 2 демонов у храма (дождись ночи или найди их)', spawn: { type: 'crawler', x: 8, z: -110, n: 2 } },
      { type: 'goto', x: 0, z: -128, r: 6, text: 'Вернись к наставнику' }
    ],
    reward: 150
  },
  {
    id: 'm2', title: 'II. Тени канала',
    intro: 'У канала пропадают люди. Найди улики и истреби гнездо жал.',
    steps: [
      { type: 'clues', points: [[-36, 40], [-100, 56], [30, 56]], text: 'Найди 3 улики у канала (E у светящихся меток)' },
      { type: 'killType', demon: 'stinger', count: 3, text: 'Истреби 3 жал у канала', spawn: { type: 'stinger', x: -36, z: 70, n: 3 } },
      { type: 'goto', x: 72, z: 36, r: 6, text: 'Доложи страже' }
    ],
    reward: 220
  },
  {
    id: 'm3', title: 'III. Деревня кузнецов',
    intro: 'Кузнец Хаганэзука выкует клинок сильнее. Но деревню осаждают громилы.',
    steps: [
      { type: 'goto', x: -239, z: -35, r: 7, text: 'Доберись до деревни кузнецов (лошадь у конюшни)' },
      { type: 'talk', who: 'smith', text: 'Поговори с кузнецом' },
      { type: 'killType', demon: 'brute', count: 3, text: 'Защити деревню: истреби 3 громил', spawn: { type: 'brute', x: -245, z: -20, n: 3 } },
      { type: 'upgrade', text: 'Улучши клинок у кузнеца (или вернись позже)' }
    ],
    reward: 300
  },
  {
    id: 'm4', title: 'IV. Полуночный экспресс',
    intro: 'Демоны атакуют поезд на перегоне. Сядь на поезд и защити пассажиров.',
    steps: [
      { type: 'goto', x: 244, z: -60, r: 8, text: 'Прибыть на станцию Тайсё' },
      { type: 'board', text: 'Сядь на поезд (E, когда поезд у платформы)' },
      { type: 'kill', count: 4, text: 'Истреби 4 демонов, атакующих поезд', spawn: { type: 'crawler', x: 250, z: -40, n: 4, trainAttack: true } },
      { type: 'goto', x: 244, z: -60, r: 8, text: 'Вернись на станцию' }
    ],
    reward: 350
  },
  {
    id: 'm5', title: 'V. Нижняя Луна',
    intro: 'Кагуцути, Нижняя Луна, ждёт у горного алтаря. Рассвет — твоё оружие.',
    steps: [
      { type: 'goto', x: -40, z: -288, r: 8, text: 'Поднимись к горному алтарю' },
      { type: 'boss', text: 'Победи Кагуцути: удар по шее или доведи его до рассвета', spawn: { type: 'boss', x: -40, z: -300 } }
    ],
    reward: 800
  }
];

const SIDE_TEMPLATES = [
  { id: 'hunt', title: 'Охота на демонов', desc: 'Истреби {n} демонов за ночь.', gen: () => ({ type: 'kill', count: 4 + Math.floor(Math.random() * 3), reward: 120 }) },
  { id: 'delivery', title: 'Доставка', desc: 'Доставь посылку: {from} → {to} за {t} с.', gen: () => {
      const targets = [['market', 'station'], ['market', 'smith'], ['market', 'fields'], ['station', 'temple']];
      const [a, b] = targets[Math.floor(Math.random() * targets.length)];
      return { type: 'delivery', from: a, to: b, time: 150, reward: 100 };
    } },
  { id: 'race', title: 'Гонка на лошадях', desc: 'Пройди {n} контрольных точек верхом за {t} с.', gen: () => ({ type: 'race', points: [[150, 140], [200, 180], [255, 200], [255, 140], [180, 110]], time: 90, reward: 160 }) },
  { id: 'investigate', title: 'Расследование', desc: 'Найди {n} улики в городе.', gen: () => ({ type: 'clues', points: [[rand2(-120, 120), rand2(-120, 120)], [rand2(-120, 120), rand2(-120, 120)], [rand2(-120, 120), rand2(-120, 120)]], reward: 90 }) }
];
function rand2(a, b) { return Math.round(a + Math.random() * (b - a)); }

export class MissionManager {
  constructor(game) {
    this.game = game;
    this.storyIndex = 0;
    this.stepIndex = 0;
    this.stepProgress = 0;
    this.storyDone = false;
    this.side = [];
    this.sideId = 0;
    this.clueMeshes = [];
    this.marker = null;
    this.deliveryTimer = 0;
    this.raceIndex = 0;
    this.raceTimer = 0;
    this.spawnedForStep = false;
    this.talked = {};
    this.completedStory = [];
    this._makeMarker();
  }

  _makeMarker() {
    const geo = new THREE.CylinderGeometry(0.3, 0.6, 8, 8, 1, true);
    const mat = new THREE.MeshBasicMaterial({ color: 0xf5d78e, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    this.marker = new THREE.Mesh(geo, mat);
    this.marker.visible = false;
    this.game.scene.add(this.marker);
    const ring = new THREE.Mesh(new THREE.RingGeometry(1, 1.4, 24), new THREE.MeshBasicMaterial({ color: 0xf5d78e, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    this.marker.add(ring);
    this.markerRing = ring;
  }

  get current() { return this.storyDone ? null : STORY[this.storyIndex]; }
  get step() { return this.current ? this.current.steps[this.stepIndex] : null; }

  start() {
    this._enterStep();
    this.game.ui.toast(this.current.intro, 'gold');
    // offer a side quest
    this.offerSide();
  }

  offerSide() {
    if (this.side.length >= 3) return;
    const t = SIDE_TEMPLATES[Math.floor(Math.random() * SIDE_TEMPLATES.length)];
    const data = t.gen();
    const q = { uid: ++this.sideId, tid: t.id, title: t.title, desc: t.desc, data, progress: 0, done: false, active: false };
    this.side.push(q);
  }

  acceptSide(uid) {
    const q = this.side.find(s => s.uid === uid);
    if (!q || q.done) return;
    // only one active side at a time
    for (const s of this.side) s.active = false;
    q.active = true;
    q.progress = 0;
    if (q.data.type === 'delivery') { this.deliveryTimer = q.data.time; q.stage = 0; }
    if (q.data.type === 'race') { this.raceIndex = 0; this.raceTimer = q.data.time; }
    if (q.data.type === 'clues') this._spawnClues(q.data.points);
    this.game.ui.toast(`Принято: ${q.title}`, 'gold');
    this.game.audio.sfx('quest');
  }

  _enterStep() {
    this.stepProgress = 0;
    this.spawnedForStep = false;
    this.talked = {};
    this._clearClues();
    const s = this.step;
    if (!s) return;
    if (s.spawn && !this.spawnedForStep) {
      this.spawnedForStep = true;
      const sp = s.spawn;
      if (sp.type === 'boss') {
        this.game.demons.spawn('boss', sp.x, sp.z);
        this.game.ui.showBossBar('Нижняя Луна · Кагуцути');
        this.game.audio.setMode('combat');
      } else {
        for (let i = 0; i < (sp.n || 1); i++) {
          this.game.demons.spawn(sp.type, sp.x + (i - (sp.n - 1) / 2) * 4, sp.z + (i % 2) * 3);
        }
      }
    }
    if (s.type === 'clues') this._spawnClues(s.points);
  }

  _spawnClues(points) {
    this._clearClues();
    for (const [x, z] of points) {
      const y = terrainHeight(x, z);
      const g = new THREE.Group();
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), new THREE.MeshBasicMaterial({ color: 0xf5d78e }));
      orb.position.y = 1.2;
      g.add(orb);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.3, 4, 6, 1, true), new THREE.MeshBasicMaterial({ color: 0xf5d78e, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
      beam.position.y = 2;
      g.add(beam);
      g.position.set(x, y, z);
      this.game.scene.add(g);
      this.clueMeshes.push({ mesh: g, x, z, taken: false });
    }
  }
  _clearClues() {
    for (const c of this.clueMeshes) this.game.scene.remove(c.mesh);
    this.clueMeshes = [];
  }

  onKill(d, cause) {
    const s = this.step;
    if (s) {
      if (s.type === 'kill') { this.stepProgress++; this._checkStep(); }
      if (s.type === 'killType' && d.type === s.demon) { this.stepProgress++; this._checkStep(); }
    }
    for (const q of this.side) {
      if (q.active && !q.done && q.data.type === 'kill') {
        q.progress++;
        if (q.progress >= q.data.count) this._completeSide(q);
      }
    }
  }

  onBossKilled(cause) {
    this.game.ui.hideBossBar();
    const s = this.step;
    if (s && s.type === 'boss') {
      this._advance();
    }
  }

  onTalk(who) {
    this.talked[who] = true;
    const s = this.step;
    if (s && s.type === 'talk' && s.who === who) this._advance();
  }

  onUpgrade() {
    const s = this.step;
    if (s && s.type === 'upgrade') this._advance();
  }

  onBoard() {
    const s = this.step;
    if (s && s.type === 'board') this._advance();
  }

  onClue(x, z) {
    const s = this.step;
    if (s && s.type === 'clues') {
      this.stepProgress++;
      this.game.audio.sfx('coin');
      this.game.ui.toast(`Улика найдена (${this.stepProgress}/${s.points.length})`, 'gold');
      this._checkStep();
    }
    for (const q of this.side) {
      if (q.active && !q.done && q.data.type === 'clues') {
        q.progress++;
        if (q.progress >= q.data.points.length) this._completeSide(q);
      }
    }
  }

  _checkStep() {
    const s = this.step;
    if (!s) return;
    if ((s.type === 'kill' || s.type === 'killType') && this.stepProgress >= s.count) this._advance();
    if (s.type === 'clues' && this.stepProgress >= s.points.length) this._advance();
  }

  _advance() {
    this.stepIndex++;
    this.game.audio.sfx('quest');
    if (this.stepIndex >= this.current.steps.length) {
      // mission complete
      const m = this.current;
      this.game.player.money += m.reward;
      this.game.ui.toast(`Задание выполнено: ${m.title} · +${m.reward} мон`, 'gold');
      this.completedStory.push(m.id);
      this.storyIndex++;
      this.stepIndex = 0;
      if (this.storyIndex >= STORY.length) {
        this.storyDone = true;
        this.marker.visible = false;
        this.game.showEnding();
      } else {
        this.game.ui.toast(this.current.intro, 'gold');
        this._enterStep();
      }
      this.game.saveGame();
      this.offerSide();
    } else {
      this.game.ui.toast(`Новая цель: ${this.step.text}`, 'gold');
      this._enterStep();
    }
  }

  _completeSide(q) {
    q.done = true; q.active = false;
    this.game.player.money += q.data.reward;
    this.game.ui.toast(`Побочное задание выполнено: +${q.data.reward} мон`, 'gold');
    this.game.audio.sfx('quest');
    this._clearClues();
    this.offerSide();
    this.game.saveGame();
  }

  update(dt) {
    const p = this.game.player;
    const s = this.step;
    // marker position
    let mx = null, mz = null;
    if (s) {
      if (s.type === 'goto' || s.type === 'board') { mx = s.x; mz = s.z; }
      else if (s.type === 'talk') {
        const poi = s.who === 'mentor' ? POIS.temple : POIS.smith;
        mx = poi.x; mz = poi.z;
      } else if (s.type === 'clues') {
        const c = this.clueMeshes.find(c => !c.taken);
        if (c) { mx = c.x; mz = c.z; }
      } else if (s.type === 'boss' && this.game.demons.boss) {
        mx = this.game.demons.boss.pos.x; mz = this.game.demons.boss.pos.z;
      } else if (s.type === 'upgrade') { mx = POIS.smith.x; mz = POIS.smith.z; }
    }
    // active side markers override when no story marker
    const activeSide = this.side.find(q => q.active && !q.done);
    if (mx === null && activeSide) {
      const d = activeSide.data;
      if (d.type === 'delivery') {
        const poi = activeSide.stage === 0 ? POIS[d.from] : POIS[d.to];
        mx = poi.x; mz = poi.z;
        this.deliveryTimer -= dt;
        if (this.deliveryTimer <= 0) {
          activeSide.done = true; activeSide.active = false;
          this.game.ui.toast('Доставка провалена: время вышло', 'red');
        }
        // stage progression by proximity
        const poiNow = activeSide.stage === 0 ? POIS[d.from] : POIS[d.to];
        if (dist2(p.pos.x, p.pos.z, poiNow.x, poiNow.z) < 6) {
          if (activeSide.stage === 0) { activeSide.stage = 1; this.game.ui.toast('Посылка получена! Доставь её', 'gold'); this.game.audio.sfx('coin'); }
          else this._completeSide(activeSide);
        }
      } else if (d.type === 'race') {
        const pt = d.points[this.raceIndex];
        mx = pt[0]; mz = pt[1];
        this.raceTimer -= dt;
        if (this.raceTimer <= 0) {
          activeSide.done = true; activeSide.active = false;
          this.game.ui.toast('Гонка провалена: время вышло', 'red');
        }
        if (dist2(p.pos.x, p.pos.z, pt[0], pt[1]) < 7 && p.mounted && p.mounted.kind === 'horse') {
          this.raceIndex++;
          this.game.audio.sfx('coin');
          if (this.raceIndex >= d.points.length) this._completeSide(activeSide);
          else this.game.ui.toast(`Точка ${this.raceIndex}/${d.points.length}`, 'gold');
        }
      } else if (d.type === 'clues') {
        const c = this.clueMeshes.find(c => !c.taken);
        if (c) { mx = c.x; mz = c.z; }
      }
    }
    if (mx !== null) {
      this.marker.visible = true;
      const y = terrainHeight(mx, mz);
      this.marker.position.set(mx, y + 4, mz);
      this.marker.rotation.y += dt * 0.5;
      this.markerRing.scale.setScalar(1 + Math.sin(this.game.time * 3) * 0.15);
    } else {
      this.marker.visible = false;
    }
    // goto check
    if (s && s.type === 'goto' && dist2(p.pos.x, p.pos.z, s.x, s.z) < s.r) this._advance();
    // animate clues
    for (const c of this.clueMeshes) {
      if (!c.taken) {
        c.mesh.children[0].position.y = 1.2 + Math.sin(this.game.time * 2 + c.x) * 0.2;
        c.mesh.rotation.y += dt;
      }
    }
  }

  nearestClue(px, pz) {
    let best = null, bd = 2.5;
    for (const c of this.clueMeshes) {
      if (c.taken) continue;
      const d = dist2(c.x, c.z, px, pz);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  takeClue(c) {
    c.taken = true;
    this.game.scene.remove(c.mesh);
    this.onClue(c.x, c.z);
  }

  questText() {
    if (this.storyDone) return { title: 'Мир открыт', step: 'Охоться на демонов, выполняй поручения, улучшай клинок', dist: '' };
    const s = this.step;
    let prog = '';
    if (s && (s.type === 'kill' || s.type === 'killType')) prog = ` (${this.stepProgress}/${s.count})`;
    if (s && s.type === 'clues') prog = ` (${this.stepProgress}/${s.points.length})`;
    let dist = '';
    if (this.marker.visible) {
      const p = this.game.player;
      dist = `${Math.round(dist2(p.pos.x, p.pos.z, this.marker.position.x, this.marker.position.z))} м`;
    }
    return { title: this.current.title, step: (s ? s.text : '') + prog, dist };
  }

  journalData() {
    const out = [];
    if (!this.storyDone) {
      out.push({ title: this.current.title, desc: this.current.intro, status: 'active', step: this.step?.text });
    }
    for (const id of this.completedStory) {
      const m = STORY.find(s => s.id === id);
      out.push({ title: m.title, desc: 'Выполнено', status: 'done' });
    }
    for (const q of this.side) {
      let desc = q.desc
        .replace('{n}', q.data.count || q.data.points?.length || '')
        .replace('{from}', POIS[q.data.from]?.label || '')
        .replace('{to}', POIS[q.data.to]?.label || '')
        .replace('{t}', q.data.time || '');
      out.push({ title: q.title + (q.active ? ' · активно' : ''), desc, status: q.done ? 'done' : q.active ? 'active' : 'offer', uid: q.uid, reward: q.data.reward });
    }
    return out;
  }

  serialize() {
    return { storyIndex: this.storyIndex, stepIndex: this.stepIndex, storyDone: this.storyDone, completedStory: this.completedStory };
  }
  deserialize(d) {
    if (!d) return;
    this.storyIndex = clamp(d.storyIndex ?? 0, 0, STORY.length);
    this.stepIndex = d.stepIndex ?? 0;
    this.storyDone = !!d.storyDone;
    this.completedStory = d.completedStory ?? [];
    if (!this.storyDone) this._enterStep();
  }
}
