import { fmtTime, clamp } from '../core/utils.js';
import { STYLES } from '../entities/player.js';
import { POIS } from '../world/world.js';
import { HALF } from '../world/terrain.js';

const $ = id => document.getElementById(id);

export class UI {
  constructor(game) {
    this.game = game;
    this.dialogQueue = [];
    this.dialogActive = false;
    this.shopOpen = false;
    this.mapOpen = false;
    this.journalOpen = false;
    this._minimapCtx = $('minimap').getContext('2d');
    this._bigmapCtx = $('bigmap').getContext('2d');
    this._toastTimers = [];
    this.subtitleTimer = 0;
    this._lastQuest = '';
    this.bind();
  }

  bind() {
    const g = this.game;
    $('btn-new').onclick = () => { g.audio.init(); g.audio.resume(); g.audio.sfx('ui'); g.showStylePick(); };
    $('btn-continue').onclick = () => { g.audio.init(); g.audio.resume(); g.audio.sfx('ui'); g.continueGame(); };
    $('btn-settings').onclick = () => { g.audio.sfx('ui'); this.show('settings'); };
    $('btn-help').onclick = () => { g.audio.sfx('ui'); this.show('help'); };
    $('btn-settings-back').onclick = () => { g.audio.sfx('ui'); this.hide('settings'); if (g.state === 'menu') this.show('menu'); else if (g.state === 'paused') this.show('pause'); };
    $('btn-help-back').onclick = () => { g.audio.sfx('ui'); this.hide('help'); if (g.state === 'menu') this.show('menu'); else if (g.state === 'paused') this.show('pause'); };
    $('btn-resume').onclick = () => g.resume();
    $('btn-map').onclick = () => { this.hide('pause'); g.resume(); this.toggleMap(true); };
    $('btn-journal').onclick = () => { this.hide('pause'); g.resume(); this.toggleJournal(true); };
    $('btn-pause-settings').onclick = () => { this.hide('pause'); this.show('settings'); };
    $('btn-pause-help').onclick = () => { this.hide('pause'); this.show('help'); };
    $('btn-savequit').onclick = () => g.saveAndQuit();
    $('btn-map-back').onclick = () => this.toggleMap(false);
    $('btn-journal-back').onclick = () => this.toggleJournal(false);
    $('btn-shop-back').onclick = () => this.closeShop();
    $('btn-respawn').onclick = () => g.respawn();
    $('btn-ending-free').onclick = () => { this.hide('ending'); g.state = 'play'; g.input.enabled = true; g.input.requestLock(); };
    document.querySelectorAll('.style-card').forEach(c => {
      c.onclick = () => { g.audio.sfx('quest'); g.startNewGame(c.dataset.style); };
    });
    // settings
    const s = g.settings;
    $('set-quality').value = s.quality;
    $('set-music').value = s.music;
    $('set-sfx').value = s.sfx;
    $('set-sens').value = s.sens;
    $('set-invy').checked = s.invy;
    $('set-fps').checked = s.fps;
    $('set-quality').onchange = e => { s.quality = e.target.value; g.applySettings(); };
    $('set-music').oninput = e => { s.music = +e.target.value; g.applySettings(); };
    $('set-sfx').oninput = e => { s.sfx = +e.target.value; g.applySettings(); };
    $('set-sens').oninput = e => { s.sens = +e.target.value; g.applySettings(); };
    $('set-invy').onchange = e => { s.invy = e.target.checked; g.applySettings(); };
    $('set-fps').onchange = e => { s.fps = e.target.checked; g.applySettings(); };
    // dialog advance
    $('dialog').onclick = (e) => { if (e.target.tagName !== 'BUTTON') this.advanceDialog(); };
  }

  show(id) { $(id).classList.remove('hidden'); }
  hide(id) { $(id).classList.add('hidden'); }

  setLoading(p, label) {
    $('load-fill').style.width = `${Math.round(p * 100)}%`;
    if (label) $('load-label').textContent = label;
  }
  setTip(t) { $('load-tip').textContent = t; }

  toast(text, kind = '') {
    const wrap = $('toast-wrap');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    wrap.appendChild(el);
    while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.4s'; setTimeout(() => el.remove(), 450); }, 3200);
  }

  subtitle(text, dur = 4) {
    $('subtitle').textContent = text;
    this.show('subtitle');
    this.subtitleTimer = dur;
  }

  showBossBar(name) { $('boss-name').textContent = name; this.show('boss-bar'); }
  hideBossBar() { this.hide('boss-bar'); }

  // ---------- dialog ----------
  say(name, lines, choices = null, onDone = null) {
    this.dialogQueue.push({ name, lines: Array.isArray(lines) ? lines : [lines], choices, onDone });
    if (!this.dialogActive) this._nextDialog();
  }
  _nextDialog() {
    const d = this.dialogQueue.shift();
    if (!d) {
      this.dialogActive = false;
      this.hide('dialog');
      this.game.onDialogEnd();
      return;
    }
    this.dialogActive = true;
    this._currentDialog = d;
    this._lineIdx = 0;
    $('dialog-name').textContent = d.name;
    $('dialog-text').textContent = d.lines[0];
    $('dialog-choices').innerHTML = '';
    this.show('dialog');
    this.game.onDialogStart();
  }
  advanceDialog() {
    const d = this._currentDialog;
    if (!d) return;
    this._lineIdx++;
    if (this._lineIdx < d.lines.length) {
      $('dialog-text').textContent = d.lines[this._lineIdx];
      this.game.audio.sfx('ui');
    } else if (d.choices && $('dialog-choices').children.length === 0) {
      // show choices
      for (const c of d.choices) {
        const b = document.createElement('button');
        b.textContent = c.label;
        b.onclick = (e) => { e.stopPropagation(); this.game.audio.sfx('ui'); this._finishDialog(); c.action && c.action(); };
        $('dialog-choices').appendChild(b);
      }
    } else if (!d.choices) {
      this._finishDialog();
    }
  }
  _finishDialog() {
    const d = this._currentDialog;
    this._currentDialog = null;
    if (d && d.onDone) d.onDone();
    this._nextDialog();
  }

  // ---------- shop ----------
  openShop(title, items) {
    this.shopOpen = true;
    $('shop-title').textContent = title;
    this._shopItems = items;
    this._renderShop();
    this.show('shop');
    this.game.onDialogStart();
  }
  _renderShop() {
    const money = this.game.player.money;
    $('shop-money').textContent = `Ваши монеты: ◉ ${money}`;
    const wrap = $('shop-items');
    wrap.innerHTML = '';
    for (const it of this._shopItems) {
      const row = document.createElement('div');
      row.className = 'sitem';
      const info = document.createElement('div');
      info.className = 'si-info';
      info.innerHTML = `<h4>${it.name}</h4><p>${it.desc}</p>`;
      const btn = document.createElement('button');
      const owned = it.owned && it.owned();
      btn.textContent = owned ? 'Куплено' : `◉ ${it.price}`;
      btn.disabled = owned || money < it.price;
      btn.onclick = () => {
        if (this.game.player.money >= it.price) {
          this.game.player.money -= it.price;
          it.buy();
          this.game.audio.sfx('coin');
          this._renderShop();
        }
      };
      row.appendChild(info); row.appendChild(btn);
      wrap.appendChild(row);
    }
  }
  closeShop() {
    this.shopOpen = false;
    this.hide('shop');
    this.game.onDialogEnd();
  }

  // ---------- map ----------
  toggleMap(on) {
    this.mapOpen = on === undefined ? !this.mapOpen : on;
    if (this.mapOpen) { this.show('map'); this.drawBigMap(); this.game.onDialogStart(); }
    else { this.hide('map'); this.game.onDialogEnd(); }
  }
  toggleJournal(on) {
    this.journalOpen = on === undefined ? !this.journalOpen : on;
    if (this.journalOpen) { this.show('journal'); this.renderJournal(); this.game.onDialogStart(); }
    else { this.hide('journal'); this.game.onDialogEnd(); }
  }
  renderJournal() {
    const list = $('journal-list');
    list.innerHTML = '';
    const data = this.game.missions.journalData();
    for (const q of data) {
      const el = document.createElement('div');
      el.className = `jitem ${q.status === 'done' ? 'done' : q.status === 'active' ? 'active' : ''}`;
      let html = `<h4>${q.title}</h4><div class="st">${q.status === 'done' ? 'выполнено' : q.status === 'active' ? 'в процессе' : 'доступно'}</div><p class="dim">${q.desc}</p>`;
      if (q.step) html += `<p class="dim">→ ${q.step}</p>`;
      el.innerHTML = html;
      if (q.status === 'offer') {
        const b = document.createElement('button');
        b.className = 'mbtn';
        b.textContent = `Принять (награда ◉ ${q.reward})`;
        b.style.marginTop = '8px';
        b.onclick = () => { this.game.missions.acceptSide(q.uid); this.renderJournal(); };
        el.appendChild(b);
      }
      list.appendChild(el);
    }
  }

  drawMinimap() {
    const ctx = this._minimapCtx;
    const c = $('minimap');
    const W = c.width, H = c.height;
    const p = this.game.player;
    const scale = 0.55; // world units per pixel
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#171026'; ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(p.yaw);
    const toMap = (x, z) => [(x - p.pos.x) * scale, (z - p.pos.z) * scale];
    // terrain zones
    ctx.fillStyle = '#241a36';
    ctx.fillRect(-W, -H, W * 2, H * 2);
    // city grid
    ctx.strokeStyle = 'rgba(245,215,142,0.16)'; ctx.lineWidth = 3;
    for (let i = -4; i <= 4; i++) {
      const [x1, y1] = toMap(i * 36, -160); const [x2, y2] = toMap(i * 36, 160);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      const [x3, y3] = toMap(-160, i * 36); const [x4, y4] = toMap(160, i * 36);
      ctx.beginPath(); ctx.moveTo(x3, y3); ctx.lineTo(x4, y4); ctx.stroke();
    }
    // canal
    ctx.strokeStyle = 'rgba(80,160,200,0.5)'; ctx.lineWidth = 7;
    const [cx1, cy1] = toMap(-168, 48); const [cx2, cy2] = toMap(168, 48);
    ctx.beginPath(); ctx.moveTo(cx1, cy1); ctx.lineTo(cx2, cy2); ctx.stroke();
    // buildings
    ctx.fillStyle = 'rgba(200,180,150,0.3)';
    for (const b of this.game.world.buildings) {
      const [bx, by] = toMap(b.x, b.z);
      if (Math.abs(bx) > W || Math.abs(by) > H) continue;
      ctx.fillRect(bx - b.w * scale / 2, by - b.d * scale / 2, b.w * scale, b.d * scale);
    }
    // POIs
    for (const key of Object.keys(POIS)) {
      const poi = POIS[key];
      const [x, y] = toMap(poi.x, poi.z);
      if (Math.abs(x) > W / 2 || Math.abs(y) > H / 2) continue;
      ctx.fillStyle = key === 'temple' ? '#f5d78e' : key === 'station' ? '#c9b8ff' : key === 'smith' ? '#ff9a5e' : '#9fe89f';
      ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    }
    // demons
    ctx.fillStyle = '#ff5a8a';
    for (const d of this.game.demons.list) {
      if (d.dead) continue;
      const [x, y] = toMap(d.pos.x, d.pos.z);
      if (Math.abs(x) > W / 2 || Math.abs(y) > H / 2) continue;
      ctx.beginPath(); ctx.arc(x, y, d.boss ? 5 : 2.5, 0, Math.PI * 2); ctx.fill();
    }
    // quest marker
    if (this.game.missions.marker.visible) {
      const [x, y] = toMap(this.game.missions.marker.position.x, this.game.missions.marker.position.z);
      ctx.fillStyle = '#f5d78e';
      ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4);
      ctx.fillRect(-4, -4, 8, 8); ctx.restore();
    }
    ctx.restore();
    // player arrow (center, pointing up = facing)
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-p.yaw + p.facing);
    ctx.fillStyle = '#7fd5ff';
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(-5, 6); ctx.closePath(); ctx.fill();
    ctx.restore();
    // border
    ctx.strokeStyle = 'rgba(245,215,142,0.4)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(W / 2, H / 2, W / 2 - 1, 0, Math.PI * 2); ctx.stroke();
  }

  drawBigMap() {
    const ctx = this._bigmapCtx;
    const c = $('bigmap');
    const W = c.width, H = c.height;
    const scale = W / (HALF * 2);
    const toMap = (x, z) => [(x + HALF) * scale, (z + HALF) * scale];
    ctx.fillStyle = '#171026'; ctx.fillRect(0, 0, W, H);
    // zones
    ctx.fillStyle = '#241a36';
    const [cx0, cy0] = toMap(-168, -168); const [cx1, cy1] = toMap(168, 168);
    ctx.fillRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
    ctx.fillStyle = '#1a2a1a';
    const [fx0, fy0] = toMap(-HALF, -HALF); const [fx1, fy1] = toMap(HALF, -195);
    ctx.fillRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
    ctx.fillStyle = '#2a3a2a';
    const [px0, py0] = toMap(185, 70); const [px1, py1] = toMap(330, 280);
    ctx.fillRect(px0, py0, px1 - px0, py1 - py0);
    // streets
    ctx.strokeStyle = 'rgba(245,215,142,0.2)'; ctx.lineWidth = 2;
    for (let i = -4; i <= 4; i++) {
      let [x1, y1] = toMap(i * 36, -160); let [x2, y2] = toMap(i * 36, 160);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      [x1, y1] = toMap(-160, i * 36); [x2, y2] = toMap(160, i * 36);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    // canal
    ctx.strokeStyle = 'rgba(80,160,200,0.6)'; ctx.lineWidth = 6;
    let [x1, y1] = toMap(-168, 48); let [x2, y2] = toMap(168, 48);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    // rail
    ctx.strokeStyle = 'rgba(200,200,220,0.4)'; ctx.lineWidth = 3;
    [x1, y1] = toMap(250, -320); [x2, y2] = toMap(250, 320);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    // buildings
    ctx.fillStyle = 'rgba(200,180,150,0.35)';
    for (const b of this.game.world.buildings) {
      const [bx, by] = toMap(b.x, b.z);
      ctx.fillRect(bx - b.w * scale / 2, by - b.d * scale / 2, Math.max(2, b.w * scale), Math.max(2, b.d * scale));
    }
    // POIs
    ctx.font = '11px sans-serif';
    for (const key of Object.keys(POIS)) {
      const poi = POIS[key];
      const [x, y] = toMap(poi.x, poi.z);
      ctx.fillStyle = key === 'temple' ? '#f5d78e' : key === 'station' ? '#c9b8ff' : key === 'smith' ? '#ff9a5e' : '#9fe89f';
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(243,233,214,0.8)';
      ctx.fillText(poi.label, x + 7, y + 4);
    }
    // demons
    ctx.fillStyle = '#ff5a8a';
    for (const d of this.game.demons.list) {
      if (d.dead) continue;
      const [x, y] = toMap(d.pos.x, d.pos.z);
      ctx.beginPath(); ctx.arc(x, y, d.boss ? 6 : 3, 0, Math.PI * 2); ctx.fill();
    }
    // quest
    if (this.game.missions.marker.visible) {
      const [x, y] = toMap(this.game.missions.marker.position.x, this.game.missions.marker.position.z);
      ctx.fillStyle = '#f5d78e';
      ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4); ctx.fillRect(-6, -6, 12, 12); ctx.restore();
    }
    // player
    const p = this.game.player;
    const [px, py] = toMap(p.pos.x, p.pos.z);
    ctx.save(); ctx.translate(px, py); ctx.rotate(-p.facing + Math.PI);
    ctx.fillStyle = '#7fd5ff';
    ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(6, 7); ctx.lineTo(-6, 7); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // ---------- HUD ----------
  updateHUD(dt) {
    const g = this.game, p = g.player;
    $('hp-fill').style.width = `${clamp(p.hp / p.maxHp * 100, 0, 100)}%`;
    $('hp-text').textContent = `${Math.ceil(p.hp)} / ${p.maxHp}`;
    $('breath-fill').style.width = `${clamp(p.breath / p.maxBreath * 100, 0, 100)}%`;
    const st = STYLES[p.style];
    $('style-glyph').textContent = st.glyph;
    $('style-glyph').style.color = `#${st.color.toString(16).padStart(6, '0')}`;
    $('style-name').textContent = st.name;
    const combo = $('combo');
    if (p.combo > 1) { combo.textContent = `×${p.combo}`; combo.classList.remove('hidden'); }
    else combo.classList.add('hidden');
    $('hud-clock').textContent = fmtTime(g.sky.hour);
    $('hud-weather').textContent = g.sky.weather === 'rain' ? '🌧' : g.sky.weather === 'fog' ? '🌫' : (g.sky.night > 0.5 ? '🌙' : '☀');
    $('hud-money').textContent = `◉ ${p.money}`;
    const wanted = $('hud-wanted');
    if (g.wanted > 0.2) {
      wanted.classList.remove('hidden');
      wanted.textContent = '★'.repeat(Math.min(5, Math.ceil(g.wanted)));
    } else wanted.classList.add('hidden');
    // quest tracker
    const q = g.missions.questText();
    const qkey = q.title + q.step;
    if (qkey !== this._lastQuest) {
      $('quest-title').textContent = q.title;
      $('quest-step').textContent = q.step;
      this._lastQuest = qkey;
    }
    $('quest-dist').textContent = q.dist;
    // boss bar
    if (g.demons.boss && !g.demons.boss.dead) {
      $('boss-fill').style.width = `${clamp(g.demons.boss.hp / g.demons.boss.maxHp * 100, 0, 100)}%`;
    }
    // damage vignette
    $('damage-vignette').style.opacity = p.hp < 30 ? String(0.4 + Math.sin(g.time * 4) * 0.15) : (p.iframes > 0.3 ? '0.5' : '0');
    // subtitle timer
    if (this.subtitleTimer > 0) {
      this.subtitleTimer -= dt;
      if (this.subtitleTimer <= 0) this.hide('subtitle');
    }
    // sun warning
    const burning = g.demons.list.some(d => !d.dead && d.burnT > 0.3);
    if (burning) this.show('sun-warning'); else this.hide('sun-warning');
    this.drawMinimap();
    if (this.mapOpen) this.drawBigMap();
  }

  setInteractHint(text) {
    const el = $('interact-hint');
    if (text) { el.innerHTML = text; el.classList.remove('hidden'); }
    else el.classList.add('hidden');
  }
}
