import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Input } from './core/input.js';
import { AudioEngine } from './core/audio.js';
import { loadSettings, saveSettings, loadSave, writeSave, hasSave, clearSave } from './core/save.js';
import { clamp, dist2, lerp } from './core/utils.js';
import { World, POIS } from './world/world.js';
import { Sky } from './world/sky.js';
import { terrainHeight, HALF } from './world/terrain.js';
import { Player, STYLES } from './entities/player.js';
import { DemonManager } from './entities/demons.js';
import { NPCManager } from './entities/npcs.js';
import { VehicleManager } from './entities/vehicles.js';
import { Combat } from './combat/combat.js';
import { Effects } from './fx/effects.js';
import { PostFX } from './fx/post.js';
import { createValley } from './valley/engine.js';
import { MissionManager } from './game/missions.js';
import { UI } from './ui/ui.js';

const TIPS = [
  'Демонов убивает удар по шее — прыгни и ударь, или бей со спины.',
  'Парирование (ПКМ) оглушает демона — затем добей ударом по шее.',
  'Рассвет сжигает демонов. Замани их на открытое место к утру.',
  'Дыхание восстанавливается быстрее, если стоять неподвижно (F — фокус).',
  'Лошадь у конюшни на востоке. Нажми E рядом, чтобы сесть верхом.',
  'Поезд останавливается на станции Тайсё каждые несколько минут.',
  'Стража не любит драк в городе. Уходи из города, чтобы снизить розыск.',
  'Кузнец в западной деревне улучшает клинок за монеты.',
  'Стиль дыхания меняет цвет клинка и приёмы. Q — сменить стиль.',
  'На крышах можно бегать и прыгать — пробел у стены даёт рывок вверх.'
];

class Game {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.settings = loadSettings();
    // optional quality override: ?q=low|medium|high (or 0|1|2) for low-end devices
    const qp = new URLSearchParams(location.search);
    const qq = qp.get('q');
    const qmap = { 0: 'low', 1: 'medium', 2: 'high', low: 'low', medium: 'medium', high: 'high' };
    if (qq !== null && qmap[qq]) this.settings.quality = qmap[qq];
    const th = parseFloat(qp.get('t'));
    this._queryHour = Number.isFinite(th) ? ((th % 24) + 24) % 24 : null;
    this.state = 'loading';
    this.time = 0;
    this.wanted = 0;
    this.timeScale = 1;
    this._saveTimer = 0;
    this._fpsFrames = 0; this._fpsTime = 0; this._fps = 60;
    this._interactTarget = null;
    this._dialogPause = false;
    this.audio = new AudioEngine();
    this.input = new Input(this.canvas);
    this.ui = new UI(this);
    this._fatal = false;
  }

  async init() {
    try {
      this.ui.setTip(TIPS[Math.floor(Math.random() * TIPS.length)]);
      this.ui.setLoading(0.02, 'Инициализация рендера…');
      // valley renderer owns the WebGL context, HDR pipeline and physical sky
      this.valley = createValley({ canvas: this.canvas, quality: this._qualityIndex(), autoQuality: true, hour: 17.6 });
      this.renderer = this.valley.renderer;
      this.scene = this.valley.scene;
      this.scene.background = null;

      // physics
      this.physics = new CANNON.World({ gravity: new CANNON.Vec3(0, -22, 0) });
      this.physics.broadphase = new CANNON.SAPBroadphase(this.physics);
      this.physics.allowSleep = true;
      this.physics.defaultContactMaterial.friction = 0.3;
      this.physics.defaultContactMaterial.restitution = 0.05;

      this.ui.setLoading(0.05, 'Небо и погода…');
      this.sky = new Sky(this.scene, this.renderer, this.valley);
      await this._tick();

      this.world = new World(this.scene, this.physics, this.settings.quality);
      await this.world.build((p, label) => this.ui.setLoading(0.06 + p * 0.3, label));

      this.ui.setLoading(0.38, 'Жители города…');
      this.player = new Player(this.scene, this.physics, this.input, this.audio);
      this.camera = this.player.camera;
      this.camera.aspect = innerWidth / innerHeight;
      this.valley.setCamera(this.camera);
      await this._tick();

      this.npcs = new NPCManager(this);
      this.npcs.populate();
      this.demons = new DemonManager(this);
      this.vehicles = new VehicleManager(this);
      this.vehicles.populate();
      this.ui.setLoading(0.42, 'Клинок Ничирин…');
      this.combat = new Combat(this);
      this.fx = new Effects(this.scene, this.settings.quality);
      this.missions = new MissionManager(this);
      this.post = new PostFX(this.valley);
      // register game meshes for cascade shadows + water reflections
      this.valley.register(this.scene);
      await this._tick();

      // staged valley generation (terrain, grass, forest, clouds, stars) without frame stalls
      this.valley.setFocus(new THREE.Vector3(0, 3, -120));
      this.camera.position.set(0, 24, -70);
      this.camera.lookAt(0, 2, 40);
      let lr;
      do {
        lr = this.valley.loadStep(14);
        this.ui.setLoading(0.44 + lr.progress * 0.52, lr.label);
        await this._tick();
      } while (!lr.done);

      this.ui.setLoading(0.98, 'Последние штрихи…');
      this._bindEvents();
      this.applySettings();
      if (hasSave()) this.ui.show('btn-continue');
      // menu background camera
      this._menuCamAngle = 0;
      this.ui.setLoading(1, 'Готово');
      await this._tick();
      this.ui.hide('loading');
      this.ui.show('menu');
      this.state = 'menu';
      this._last = performance.now();
      window.__taisho = this; // debug/verification hook
      this._loop();
    } catch (err) {
      console.error(err);
      this._showFatal(err);
    }
  }

  _tick() { return new Promise(r => requestAnimationFrame(() => r())); }

  _showFatal(err) {
    this._fatal = true;
    document.getElementById('fatal-msg').textContent = (err && err.message ? err.message : String(err)) + ' — попробуйте перезагрузить или снизить качество.';
    document.getElementById('fatal').classList.remove('hidden');
    document.getElementById('loading').classList.add('hidden');
  }

  _qualityIndex() {
    const q = this.settings.quality;
    return q === 'low' ? 0 : q === 'high' ? 2 : 1;
  }

  applySettings() {
    saveSettings(this.settings);
    this.audio.setVolumes(this.settings.music / 100, this.settings.sfx / 100);
    this.input.sensitivity = this.settings.sens / 100;
    this.input.invertY = this.settings.invy;
    if (this.valley) this.valley.setQuality(this._qualityIndex());
    if (this.world) this.world.quality = this.settings.quality;
    document.getElementById('fps').classList.toggle('hidden', !this.settings.fps);
  }

  _bindEvents() {
    window.addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.valley.resize();
      this._checkOrientation();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.ui.shopOpen) { this.ui.closeShop(); return; }
        if (this.ui.dialogActive) return;
        if (this.ui.mapOpen) { this.ui.toggleMap(false); return; }
        if (this.ui.journalOpen) { this.ui.toggleJournal(false); return; }
        if (this.state === 'play') this.pause();
        else if (this.state === 'paused') this.resume();
      }
      if (this.ui.dialogActive && (e.code === 'KeyE' || e.code === 'Enter' || e.code === 'Space')) {
        e.preventDefault();
        this.ui.advanceDialog();
        return;
      }
      if (this.ui.shopOpen && e.code === 'KeyE') { this.ui.closeShop(); return; }
      if (this.state !== 'play') return;
      if (e.code === 'KeyM') this.ui.toggleMap();
      if (e.code === 'KeyJ') this.ui.toggleJournal();
    });
    // pointer lock loss -> pause (desktop)
    document.addEventListener('pointerlockchange', () => {
      if (!this.input.isTouch && this.state === 'play' && document.pointerLockElement !== this.canvas && !this._dialogPause && !this.ui.mapOpen && !this.ui.journalOpen && !this.ui.shopOpen) {
        // give a grace moment; only pause if still unlocked
        setTimeout(() => {
          if (this.state === 'play' && document.pointerLockElement !== this.canvas && !this._dialogPause) this.pause();
        }, 400);
      }
    });
    this.canvas.addEventListener('click', () => {
      if (this.state === 'play' && !this.input.isTouch && !this._dialogPause) this.input.requestLock();
    });
    // first interaction unlocks audio
    const unlock = () => { this.audio.init(); this.audio.resume(); this.audio.start(); window.removeEventListener('pointerdown', unlock); };
    window.addEventListener('pointerdown', unlock);
    this._checkOrientation();
  }

  _checkOrientation() {
    const hint = document.getElementById('rotate-hint');
    if (this.input.isTouch && innerHeight > innerWidth && this.state === 'play') hint.classList.remove('hidden');
    else hint.classList.add('hidden');
  }

  // ---------- state transitions ----------
  showStylePick() {
    this.ui.hide('menu');
    this.ui.show('stylepick');
  }

  startNewGame(style) {
    clearSave();
    this.ui.hide('stylepick');
    this.player.deserialize({ x: 0, y: 3, z: -120, style, money: 300 });
    this.missions.deserialize({ storyIndex: 0, stepIndex: 0, storyDone: false, completedStory: [] });
    this.sky.hour = this._queryHour ?? 17.4;
    this.wanted = 0;
    this.demons.clear();
    this._beginPlay();
    this.missions.start();
    this.ui.subtitle('Тайсё, 1915 год. Ночь опускается на город. Демоны выходят из тени…', 6);
    this.audio.setMode('night');
    this.saveGame();
  }

  continueGame() {
    const d = loadSave();
    if (!d) { this.startNewGame('water'); return; }
    this.ui.hide('menu');
    this.player.deserialize(d.player);
    this.sky.hour = d.hour ?? 17.4;
    this.sky.weather = d.weather ?? 'clear';
    this.wanted = d.wanted ?? 0;
    this.missions.deserialize(d.missions);
    this.demons.clear();
    this._beginPlay();
    if (!this.missions.storyDone) this.ui.toast(this.missions.current.intro, 'gold');
    else this.ui.toast('Мир открыт. Охота продолжается.', 'gold');
    this.audio.setMode(this.sky.night > 0.5 ? 'night' : 'day');
  }

  _beginPlay() {
    this.ui.hide('menu');
    this.ui.show('hud');
    if (this.input.isTouch) this.ui.show('touch');
    this.state = 'play';
    this.input.enabled = true;
    if (!this.input.isTouch) this.input.requestLock();
    this._checkOrientation();
  }

  pause() {
    if (this.state !== 'play') return;
    this.state = 'paused';
    this.input.enabled = false;
    this.input.releaseLock();
    this.ui.show('pause');
    document.getElementById('save-status').textContent = 'Автосохранение включено';
  }
  resume() {
    this.ui.hide('pause');
    this.state = 'play';
    this.input.enabled = true;
    if (!this.input.isTouch) this.input.requestLock();
  }
  saveAndQuit() {
    this.saveGame();
    this.ui.hide('pause');
    this.ui.hide('hud');
    this.ui.hide('touch');
    this.state = 'menu';
    this.input.enabled = false;
    this.input.releaseLock();
    this.ui.show('menu');
    if (hasSave()) this.ui.show('btn-continue');
    this.audio.setMode('menu');
  }

  onDialogStart() { this._dialogPause = true; this.input.enabled = false; this.input.releaseLock(); }
  onDialogEnd() {
    if (this.ui.dialogActive || this.ui.shopOpen || this.ui.mapOpen || this.ui.journalOpen) return;
    this._dialogPause = false;
    if (this.state === 'play') {
      this.input.enabled = true;
      if (!this.input.isTouch) this.input.requestLock();
    }
  }

  respawn() {
    this.ui.hide('death');
    const p = this.player;
    p.dead = false;
    p.hp = p.maxHp * 0.7;
    p.breath = p.maxBreath;
    p.money = Math.floor(p.money * 0.8);
    this.wanted = 0;
    p.body.position.set(0, 3, -128);
    p.body.velocity.setZero();
    this.demons.clear();
    if (!this.missions.storyDone) this.missions._enterStep();
    this.sky.hour = 6.5;
    this.state = 'play';
    this.input.enabled = true;
    if (!this.input.isTouch) this.input.requestLock();
    this.ui.toast('Рассвет. Корпус вылечил тебя. −20% монет', 'gold');
  }

  showEnding() {
    this.state = 'ending';
    this.input.releaseLock();
    document.getElementById('ending-stats').textContent =
      `Истреблено демонов: ${this.player.kills} · Сожжено рассветом: ${this.demons.sunKills} · Монет: ${this.player.money}`;
    this.ui.show('ending');
    this.audio.sfx('quest');
  }

  addWanted(v) {
    const before = Math.ceil(this.wanted);
    this.wanted = clamp(this.wanted + v, 0, 5);
    if (Math.ceil(this.wanted) > before) this.ui.toast(`Розыск: ${'★'.repeat(Math.ceil(this.wanted))}`, 'red');
  }

  saveGame() {
    const ok = writeSave({
      v: 1,
      player: this.player.serialize(),
      hour: this.sky.hour,
      weather: this.sky.weather,
      wanted: this.wanted,
      missions: this.missions.serialize()
    });
    const el = document.getElementById('save-status');
    if (el) el.textContent = ok ? 'Сохранено ✓' : 'Хранилище недоступно — прогресс не сохраняется';
  }

  // ---------- interactions ----------
  _updateInteract() {
    const p = this.player;
    if (p.mounted) {
      this.ui.setInteractHint('<b>E</b> — спешиться');
      if (this.input.justPressed('KeyE')) this.vehicles.dismount();
      return;
    }
    let hint = null;
    this._interactTarget = null;
    // clues
    const clue = this.missions.nearestClue(p.pos.x, p.pos.z);
    if (clue) { hint = '<b>E</b> — осмотреть улику'; this._interactTarget = { type: 'clue', clue }; }
    // vehicles
    if (!hint) {
      const v = this.vehicles.nearest(p.pos.x, p.pos.z);
      if (v) { hint = `<b>E</b> — ${v.kind === 'horse' ? 'сесть верхом' : v.kind === 'train' ? 'сесть на поезд' : 'сесть в ' + (v.kind === 'rickshaw' ? 'рикшу' : 'повозку')}`; this._interactTarget = { type: 'vehicle', v }; }
    }
    // NPCs
    if (!hint) {
      const n = this.npcs.nearestInteractable(p.pos.x, p.pos.z);
      if (n) {
        if (n.kind === 'merchant') { hint = '<b>E</b> — торговать'; this._interactTarget = { type: 'merchant', n }; }
        else if (n.kind === 'guard') { hint = this.wanted > 0 ? '<b>E</b> — заплатить штраф (◉ 50)' : '<b>E</b> — поговорить со стражей'; this._interactTarget = { type: 'guard', n }; }
      }
    }
    // temple mentor
    if (!hint && dist2(p.pos.x, p.pos.z, 0, -132) < 5) { hint = '<b>E</b> — наставник'; this._interactTarget = { type: 'mentor' }; }
    // smith forge
    if (!hint && this.world.forgePos && dist2(p.pos.x, p.pos.z, this.world.forgePos.x, this.world.forgePos.z) < 4.5) { hint = '<b>E</b> — кузница'; this._interactTarget = { type: 'smith' }; }
    this.ui.setInteractHint(hint);
    if (hint && this.input.justPressed('KeyE')) this._doInteract();
  }

  _doInteract() {
    const t = this._interactTarget;
    if (!t) return;
    const p = this.player;
    if (t.type === 'clue') { this.missions.takeClue(t.clue); return; }
    if (t.type === 'vehicle') {
      this.vehicles.mount(t.v);
      if (t.v.kind === 'train') this.missions.onBoard();
      return;
    }
    if (t.type === 'merchant') {
      this.ui.openShop(`Лавка · ${t.n.name}`, [
        { name: 'Онигири', desc: 'Восстанавливает 35 здоровья', price: 20, buy: () => { p.heal(35); this.ui.toast('Здоровье +35', 'gold'); } },
        { name: 'Зелёный чай', desc: 'Полностью восстанавливает дыхание', price: 15, buy: () => { p.breath = p.maxBreath; this.ui.toast('Дыхание восстановлено', 'gold'); } },
        { name: 'Обед корпуса', desc: 'Восстанавливает 70 здоровья', price: 45, buy: () => { p.heal(70); this.ui.toast('Здоровье +70', 'gold'); } },
        { name: 'Амулет глицинии', desc: 'Снимает розыск и отпугивает демонов на время', price: 60, buy: () => { this.wanted = 0; this.ui.toast('Розыск снят', 'gold'); } }
      ]);
      return;
    }
    if (t.type === 'guard') {
      if (this.wanted > 0) {
        if (p.money >= 50) { p.money -= 50; this.wanted = 0; this.audio.sfx('coin'); this.ui.toast('Штраф уплачен. Розыск снят', 'gold'); }
        else this.ui.toast('Не хватает монет на штраф', 'red');
      } else {
        this.ui.say('Стражник', ['Ночью по городу бродят демоны. Будь осторожен.', 'Если увидишь драку — мы вмешаемся. Не нарушай порядок.']);
      }
      return;
    }
    if (t.type === 'mentor') {
      const choices = [
        { label: 'Сменить стиль дыхания', action: () => this._mentorStyleMenu() },
        { label: 'Восстановить силы', action: () => { p.heal(100); p.breath = p.maxBreath; this.ui.toast('Силы восстановлены', 'gold'); } },
        { label: 'Уйти', action: () => {} }
      ];
      this.ui.say('Наставник Урокодаки', [
        'Клинок Ничирин меняет цвет от дыхания владельца.',
        'Вода — плавность. Пламя — мощь. Гром — скорость.',
        'Помни: демона убивает лишь удар по шее или солнечный свет.'
      ], choices, () => this.missions.onTalk('mentor'));
      return;
    }
    if (t.type === 'smith') {
      const lvl = p.swordLevel;
      const price = 120 + lvl * 100;
      this.ui.openShop('Кузница Хаганэзуки', [
        { name: `Закалка клинка · ур. ${lvl + 1}`, desc: `+урон и радиус удара (текущий ур. ${lvl})`, price, buy: () => { p.swordLevel++; this.missions.onUpgrade(); this.ui.toast(`Клинок улучшен до ур. ${p.swordLevel}!`, 'gold'); this.ui.closeShop(); setTimeout(() => this._doSmith(), 50); } },
        { name: 'Полировка Ничирин', desc: 'Клинок сияет ярче (косметика)', price: 40, buy: () => { p.sword.userData.bladeMat.emissiveIntensity = 1.2; this.ui.toast('Клинок отполирован', 'gold'); } },
        { name: 'Новый хаори', desc: 'Сменить наряд', price: 50, buy: () => { p.setOutfit((p.outfit + 1) % p.outfits.length); this.ui.toast(`Наряд: ${p.outfits[p.outfit].name}`, 'gold'); } }
      ]);
      this.missions.onTalk('smith');
      return;
    }
  }
  _doSmith() { /* reopen handled by shop flow */ }

  _mentorStyleMenu() {
    this.ui.say('Наставник', ['Какое дыхание ты избираешь?'], [
      { label: '水 Вода — плавные серии', action: () => { this.player.setStyle('water'); this.ui.toast('Дыхание Воды', 'gold'); } },
      { label: '炎 Пламя — сокрушительная мощь', action: () => { this.player.setStyle('flame'); this.ui.toast('Дыхание Пламени', 'gold'); } },
      { label: '雷 Гром — молниеносная скорость', action: () => { this.player.setStyle('thunder'); this.ui.toast('Дыхание Грома', 'gold'); } }
    ]);
  }

  // ---------- main loop ----------
  _loop() {
    if (this._fatal) return;
    requestAnimationFrame(() => this._loop());
    const now = performance.now();
    let dt = Math.min((now - this._last) / 1000, 0.05);
    this._last = now;
    // fps
    this._fpsFrames++; this._fpsTime += dt;
    if (this._fpsTime >= 0.5) { this._fps = Math.round(this._fpsFrames / this._fpsTime); this._fpsFrames = 0; this._fpsTime = 0; if (this.settings.fps) document.getElementById('fps').textContent = `${this._fps} FPS`; }

    this.valley.tickStats(dt);
    if (this.state === 'menu' || this.state === 'loading') {
      this._menuBackground(dt);
      return;
    }
    if (this.state === 'paused' || this.state === 'ending' || this.state === 'death') {
      this.input.endFrame();
      this.valley.setFocus(this.player.pos);
      this.valley.update(dt);
      this.post.render(dt, this.time, this.sky.night, 0, 0, this.sky.lightning * 0.5);
      return;
    }
    if (this.state !== 'play') return;

    const paused = this._dialogPause || this.ui.mapOpen || this.ui.journalOpen || this.ui.shopOpen;
    // time scale (slow-mo / hit-stop)
    this.combat.update(dt);
    const ts = this.combat.timeScale;
    this.timeScale = lerp(this.timeScale, ts, dt * 10);
    const simDt = paused ? 0 : dt * this.timeScale;
    this.time += simDt;

    if (!paused) {
      // input actions
      this._handleActions();
      // physics
      this.physics.step(1 / 60, simDt, 3);
      // entities
      this.player.update(simDt, this.world, this.combat);
      this.npcs.update(simDt, this.sky);
      this.demons.update(simDt, this.sky);
      this.vehicles.update(simDt);
      this.missions.update(simDt);
      this._updateInteract();
      // world / sky
      const night = this.sky.update(simDt, this.player.pos, this.audio);
      this.world.setNight(night);
      this.world.update(simDt, this.time, this.player.pos);
      this.fx.update(simDt, this.player.pos, night);
      // music mode
      const inCombat = this.demons.list.some(d => !d.dead && d.aggro && dist2(d.pos.x, d.pos.z, this.player.pos.x, this.player.pos.z) < 25);
      this.audio.setMode(inCombat ? 'combat' : night > 0.5 ? 'night' : 'day');
      // death
      if (this.player.dead) {
        this.state = 'death';
        this.input.releaseLock();
        this.ui.show('death');
      }
      // autosave
      this._saveTimer += dt;
      if (this._saveTimer > 25) { this._saveTimer = 0; this.saveGame(); }
      this.ui.updateHUD(dt);
    } else {
      // still animate sky subtly while in menus? keep static; update HUD minimap
      this.ui.updateHUD(dt);
    }
    // render
    const dmg = this.player.hp < 30 ? 0.3 : this.player.iframes > 0.3 ? 0.4 : 0;
    this.valley.setFocus(this.player.pos);
    this.valley.update(dt);
    this.post.render(dt, this.time, this.sky.night, dmg, this.combat.slowmoT > 0 ? 1 : 0, this.sky.lightning * 0.5);
    this.input.endFrame();
  }

  _handleActions() {
    const p = this.player;
    const inp = this.input;
    if (inp.justPressed('Escape')) { this.pause(); return; }
    if (inp.attackPressed) p.tryAttack();
    if (inp.justPressed('KeyC') || inp.justPressed('ControlLeft')) p.tryDodge();
    if (inp.justPressed('Digit1')) this.combat.useSkill(p, 0);
    if (inp.justPressed('Digit2')) this.combat.useSkill(p, 1);
    if (inp.justPressed('Digit3')) this.combat.useSkill(p, 2);
    if (inp.justPressed('KeyQ')) {
      const order = ['water', 'flame', 'thunder'];
      const next = order[(order.indexOf(p.style) + 1) % 3];
      p.setStyle(next);
      this.ui.toast(`Дыхание: ${STYLES[next].name}`, 'gold');
      this.audio.sfx('ui');
    }
    if (inp.justPressed('KeyR')) { p.breath = clamp(p.breath + 30, 0, p.maxBreath); this.ui.toast('Концентрация дыхания +30', 'gold'); }
  }

  _menuBackground(dt) {
    this.input.endFrame();
    this._menuCamAngle += dt * 0.05;
    const a = this._menuCamAngle;
    const cx = Math.sin(a) * 90, cz = Math.cos(a) * 90 - 40;
    this.camera.position.set(cx, 40 + Math.sin(a * 0.7) * 8, cz);
    this.camera.lookAt(0, 8, -40);
    this.sky.hour = this._queryHour ?? 17.0;
    const night = this.sky.update(dt, this.camera.position, null);
    this.world.setNight(night);
    this.world.update(dt, this.time, this.camera.position);
    this.fx.update(dt, this.camera.position, night);
    this.time += dt;
    this.valley.setFocus(this.camera.position);
    this.valley.update(dt);
    this.post.render(dt, this.time, night, 0, 0, this.sky.lightning * 0.5);
  }
}

const game = new Game();
game.init();
window.addEventListener('error', (e) => {
  if (!game._fatal && game.state === 'loading') game._showFatal(e.error || e.message);
});
