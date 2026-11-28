// Keyboard + mouse + touch input aggregator.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set(); // consumed per-frame
    this.mouseDX = 0; this.mouseDY = 0;
    this.attack = false; this.attackPressed = false;
    this.parry = false;
    this.stick = { x: 0, y: 0, active: false };
    this.touchLook = { dx: 0, dy: 0 };
    this.isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
    this.enabled = false;
    this.sensitivity = 1;
    this.invertY = false;
    this._lockWanted = false;
    this._bind();
  }

  _bind() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const k = e.code;
      this.keys.add(k);
      this.pressed.add(k);
      if (['Space', 'Tab', 'KeyM', 'KeyJ'].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.attack = false; this.parry = false; });

    const c = this.canvas;
    c.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.isTouch && document.pointerLockElement !== c) { this.requestLock(); return; }
      if (e.button === 0) { this.attack = true; this.attackPressed = true; }
      if (e.button === 2) this.parry = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.attack = false;
      if (e.button === 2) this.parry = false;
    });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === c) {
        this.mouseDX += e.movementX; this.mouseDY += e.movementY;
      }
    });
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement !== c) { this.attack = false; this.parry = false; }
    });

    // ---- touch ----
    const zone = document.getElementById('stick-zone');
    const knob = document.getElementById('stick-knob');
    const base = document.getElementById('stick-base');
    let stickId = null, cx = 0, cy = 0;
    const setKnob = (dx, dy) => { knob.style.transform = `translate(${dx}px, ${dy}px)`; };
    zone.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      stickId = t.identifier;
      const r = base.getBoundingClientRect();
      cx = r.left + r.width / 2; cy = r.top + r.height / 2;
      this.stick.active = true;
      e.preventDefault();
    }, { passive: false });
    zone.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== stickId) continue;
        let dx = t.clientX - cx, dy = t.clientY - cy;
        const len = Math.hypot(dx, dy), max = 44;
        if (len > max) { dx = dx / len * max; dy = dy / len * max; }
        setKnob(dx, dy);
        this.stick.x = dx / max; this.stick.y = dy / max;
      }
      e.preventDefault();
    }, { passive: false });
    const endStick = (e) => {
      for (const t of e.changedTouches) if (t.identifier === stickId) {
        stickId = null; this.stick.x = 0; this.stick.y = 0; this.stick.active = false; setKnob(0, 0);
      }
    };
    zone.addEventListener('touchend', endStick);
    zone.addEventListener('touchcancel', endStick);

    // look area = right 55% of screen, excluding buttons
    let lookId = null, lx = 0, ly = 0;
    window.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        if (t.clientX > window.innerWidth * 0.45 && !t.target.closest('.tbtn') && lookId === null && this.enabled) {
          lookId = t.identifier; lx = t.clientX; ly = t.clientY;
        }
      }
    }, { passive: true });
    window.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === lookId) {
          this.touchLook.dx += (t.clientX - lx) * 2.2;
          this.touchLook.dy += (t.clientY - ly) * 2.2;
          lx = t.clientX; ly = t.clientY;
        }
      }
    }, { passive: true });
    const endLook = (e) => { for (const t of e.changedTouches) if (t.identifier === lookId) lookId = null; };
    window.addEventListener('touchend', endLook);
    window.addEventListener('touchcancel', endLook);

    const bindBtn = (id, down, up) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); down(); }, { passive: false });
      el.addEventListener('touchend', (e) => { e.preventDefault(); if (up) up(); }, { passive: false });
      el.addEventListener('mousedown', (e) => { e.stopPropagation(); down(); });
      el.addEventListener('mouseup', () => { if (up) up(); });
    };
    bindBtn('t-attack', () => { this.attack = true; this.attackPressed = true; }, () => { this.attack = false; });
    bindBtn('t-parry', () => { this.parry = true; }, () => { this.parry = false; });
    bindBtn('t-jump', () => this.pressed.add('Space'));
    bindBtn('t-dodge', () => this.pressed.add('KeyC'));
    bindBtn('t-interact', () => this.pressed.add('KeyE'));
    bindBtn('t-skill1', () => this.pressed.add('Digit1'));
    bindBtn('t-skill2', () => this.pressed.add('Digit2'));
    bindBtn('t-skill3', () => this.pressed.add('Digit3'));
    bindBtn('t-style', () => this.pressed.add('KeyQ'));
    bindBtn('t-pause', () => this.pressed.add('Escape'));
  }

  requestLock() {
    if (this.isTouch) return;
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { this.canvas.requestPointerLock(); } catch { /* noop */ } });
    } catch { try { this.canvas.requestPointerLock(); } catch { /* noop */ } }
  }
  releaseLock() { try { if (document.pointerLockElement) document.exitPointerLock(); } catch { /* noop */ } }

  down(code) { return this.keys.has(code); }
  justPressed(code) { return this.pressed.has(code); }

  moveVector() {
    let x = 0, z = 0;
    if (this.down('KeyW') || this.down('ArrowUp')) z -= 1;
    if (this.down('KeyS') || this.down('ArrowDown')) z += 1;
    if (this.down('KeyA') || this.down('ArrowLeft')) x -= 1;
    if (this.down('KeyD') || this.down('ArrowRight')) x += 1;
    if (this.stick.active) { x += this.stick.x; z += this.stick.y; }
    const len = Math.hypot(x, z);
    if (len > 1) { x /= len; z /= len; }
    return { x, z, len: Math.min(len, 1) };
  }

  lookDelta() {
    const s = 0.0022 * this.sensitivity;
    const dx = (this.mouseDX + this.touchLook.dx) * s;
    const dy = (this.mouseDY + this.touchLook.dy) * s * (this.invertY ? -1 : 1);
    this.mouseDX = 0; this.mouseDY = 0; this.touchLook.dx = 0; this.touchLook.dy = 0;
    return { dx, dy };
  }

  endFrame() { this.pressed.clear(); this.attackPressed = false; }
}
