import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, lerp, smoothstep, mulberry32, fmtTime, dist2, hexLerp } from '../src/core/utils.js';
import { terrainHeight, isWater } from '../src/world/terrain.js';
import { loadSave, writeSave, hasSave } from '../src/core/save.js';

test('clamp / lerp / smoothstep', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(lerp(0, 10, 0.5), 5);
  assert.equal(smoothstep(0, 1, 0), 0);
  assert.equal(smoothstep(0, 1, 1), 1);
});

test('deterministic rng', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 100; i++) assert.equal(a(), b());
});

test('time format', () => {
  assert.equal(fmtTime(18.5), '18:30');
  assert.equal(fmtTime(0), '00:00');
});

test('terrain is deterministic and city is flat', () => {
  assert.equal(terrainHeight(10, 10), terrainHeight(10, 10));
  assert.ok(Math.abs(terrainHeight(0, 0) - 0.8) < 0.01); // city plateau above water level
  assert.ok(Math.abs(terrainHeight(40, -40) - 0.8) < 0.01);
  assert.ok(terrainHeight(-40, -300) > 4); // mountain shrine plateau
  assert.ok(terrainHeight(-245, -40) > 0.5); // smith village plateau
  assert.ok(isWater(0, 48)); // canal
  assert.ok(!isWater(0, 0));
  assert.ok(!isWater(250, -60)); // station
});

test('save falls back gracefully without localStorage', () => {
  assert.equal(hasSave(), false);
  assert.equal(loadSave(), null);
  assert.equal(writeSave({ v: 1 }), false);
});

test('hexLerp', () => {
  assert.equal(hexLerp(0x000000, 0xffffff, 0.5), 0x808080);
});

test('dist2', () => {
  assert.equal(dist2(0, 0, 3, 4), 5);
});
