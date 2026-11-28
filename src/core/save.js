const KEY = 'taisho-nights-save-v1';
const SKEY = 'taisho-nights-settings-v1';

export function hasSave() {
  try { return !!localStorage.getItem(KEY); } catch { return false; }
}
export function loadSave() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || d.v !== 1) return null;
    return d;
  } catch { return null; }
}
export function writeSave(data) {
  try { localStorage.setItem(KEY, JSON.stringify(data)); return true; } catch { return false; }
}
export function clearSave() {
  try { localStorage.removeItem(KEY); } catch { /* noop */ }
}
export function loadSettings() {
  try {
    const raw = localStorage.getItem(SKEY);
    if (raw) return JSON.parse(raw);
  } catch { /* noop */ }
  return { quality: 'medium', music: 55, sfx: 80, sens: 100, invy: false, fps: false };
}
export function saveSettings(s) {
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch { /* noop */ }
}
