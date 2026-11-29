// Pure terrain math shared by the valley renderer and the physics heightfield.
// Natural base: domain-warped fBm + derivative erosion + ridged mountains (reference technique),
// with the Taisho game layout grafted on: flat city plateau, east-west canal, smith/shrine
// plateaus, station fields, a relocated lake and a wild north-south river outside the city.

export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const PERM = new Uint8Array(512); { const r = rng(1337), p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]; }
const GX = [1, -1, 1, -1, 1, -1, 0, 0], GY = [1, 1, -1, -1, 0, 0, 1, -1];
const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
export function snoise(x, y) {
  const s = (x + y) * F2, i = Math.floor(x + s), j = Math.floor(y + s), t = (i + j) * G2, x0 = x - i + t, y0 = y - j + t;
  const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1, x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2, ii = i & 255, jj = j & 255;
  let n = 0, a = 0.5 - x0 * x0 - y0 * y0, g;
  if (a > 0) { g = PERM[ii + PERM[jj]] & 7; a *= a; n += a * a * (GX[g] * x0 + GY[g] * y0); }
  a = 0.5 - x1 * x1 - y1 * y1; if (a > 0) { g = PERM[ii + i1 + PERM[jj + j1]] & 7; a *= a; n += a * a * (GX[g] * x1 + GY[g] * y1); }
  a = 0.5 - x2 * x2 - y2 * y2; if (a > 0) { g = PERM[ii + 1 + PERM[jj + 1]] & 7; a *= a; n += a * a * (GX[g] * x2 + GY[g] * y2); }
  return 70 * n;
}
export function fbm(x, y, o) { let s = 0, a = 0.5; for (let i = 0; i < o; i++) { s += a * snoise(x, y); const nx = x * 1.62 + y * 1.18 + 3.1; y = y * 1.62 - x * 1.18 + 1.7; x = nx; a *= 0.5; } return s; }
export function ridged(x, y, o) { let s = 0, a = 0.55, w = 1; for (let i = 0; i < o; i++) { let n = 1 - Math.abs(snoise(x, y)); n *= n; s += a * n * w; w = clamp(n * 1.6, 0, 1); const nx = x * 1.7 + y * 1.1 + 5.2; y = y * 1.7 - x * 1.1 + 9.3; x = nx; a *= 0.5; } return s; }
// fBm with derivatives: slopes get "washed out" into erosion ridges and gullies
export function erosion(x, y, oct) {
  let a = 0, b = 1, dx = 0, dy = 0;
  for (let i = 0; i < oct; i++) {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, X = ix & 255, Y = iy & 255, X1 = (ix + 1) & 255, Y1 = (iy + 1) & 255;
    const va = PERM[PERM[X] + Y] / 255, vb = PERM[PERM[X1] + Y] / 255, vc = PERM[PERM[X] + Y1] / 255, vd = PERM[PERM[X1] + Y1] / 255;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10), du = 30 * fx * fx * (fx * (fx - 2) + 1), dv = 30 * fy * fy * (fy * (fy - 2) + 1);
    const k1 = vb - va, k2 = vc - va, k3 = va - vb - vc + vd;
    dx += du * (k1 + k3 * v); dy += dv * (k2 + k3 * u);
    a += b * (va + k1 * u + k2 * v + k3 * u * v) / (1 + 0.55 * (dx * dx + dy * dy)); b *= 0.5;
    const nx = 1.6 * x - 1.2 * y; y = 1.2 * x + 1.6 * y; x = nx;
  }
  return a;
}

// ---- game layout masks (also used to suppress grass/trees inside the city) ----
export const cityMask = (x, z) => (1 - smooth(150, 185, Math.abs(x))) * (1 - smooth(150, 185, Math.abs(z)));
export const eastMask = (x, z) => smooth(165, 200, x) * (1 - smooth(330, 360, x));
export const paddyMask = (x, z) => smooth(188, 196, x) * (1 - smooth(324, 332, x)) * smooth(72, 80, z) * (1 - smooth(274, 282, z));
export const inCity = (x, z) => Math.abs(x) < 172 && Math.abs(z) < 172;
export const riverX = z => 55 * Math.sin(z * 0.0075 + 0.6) + 25 * Math.sin(z * 0.019) - 20;
// east-west canal: straight through the city, meandering into a natural river outside
export const canalZ = x => 48 + smooth(168, 215, Math.abs(x)) * (18 * snoise(x * 0.008, 3.7) + 10 * snoise(x * 0.02, 9.1));
export const canalW = x => 6.5 + smooth(168, 215, Math.abs(x)) * 2.5 * (0.5 + 0.5 * snoise(x * 0.03, 1.3));
export const WATER_Y = 0;

export function terrainH(x, z) {
  const wx = x + 34 * snoise(x * 0.0042 + 11.3, z * 0.0042 - 7.1), wz = z + 34 * snoise(x * 0.0042 - 5.7, z * 0.0042 + 3.9);
  let h = 5.5 + 9 * fbm(wx * 0.0062, wz * 0.0062, 4);
  h = h < 1.5 ? 1.5 * Math.exp((h - 1.5) / 1.5) : h;
  // wild river only outside the city band (north gorge + southern meanders)
  const dR0 = Math.abs(x + (wx - x) * 0.35 - riverX(z));
  const dR = lerp(1e4, dR0, smooth(215, 265, Math.abs(z)));
  const r = Math.hypot(x, z + 100);
  let mm = smooth(190, 640, r) * clamp(0.72 + 0.75 * snoise(x * 0.0012 + 2.2, z * 0.0012), 0, 1) * smooth(20, 230, dR);
  mm *= smooth(55, 120, Math.hypot(x + 40, z + 300)); // keep the shrine arena approachable
  if (mm > 0.001) { const m = ridged(wx * 0.0027, wz * 0.0027, 5), er = erosion(wx * 0.0115, wz * 0.0115, 6); h += mm * (Math.pow(m, 1.35) * 176 + er * 54 - 12 + 12 * mm); }
  // lake relocated to the south-west meadows
  const lx = x + 90, lz = z - 240;
  const dL = Math.sqrt(lx * lx * 0.5 + lz * lz) - 46 + 11 * snoise(x * 0.022, z * 0.022);
  const dW = Math.min(dR - 8 + 3.5 * snoise(x * 0.035, z * 0.035), dL);
  if (dW < 0) h = Math.max(-4.2, dW * 0.2) - 0.04;
  else h = lerp(Math.min(h, 0.02 + dW * 0.085), h, smooth(6, 75, dW));
  h += 0.22 * snoise(x * 0.085, z * 0.085) * smooth(0, 6, dW);
  // ---- Taisho layout ----
  h = lerp(h, 0.8, cityMask(x, z));                       // city plateau
  h = lerp(h, 0.5, eastMask(x, z) * 0.95);                // station / east fields
  const sv = 1 - smooth(30, 70, Math.hypot(x + 245, z + 40));
  h = lerp(h, 1.1, sv);                                   // smith village plateau
  const sh = 1 - smooth(22, 46, Math.hypot(x + 40, z + 300));
  h = lerp(h, 8, sh);                                     // mountain shrine arena
  const dc = Math.abs(z - canalZ(x)), cw = canalW(x);
  const canal = (1 - smooth(cw, cw + 3.5, dc)) * (1 - smooth(330, 352, Math.abs(x)));
  h = lerp(h, -1.7, canal);                               // canal carve
  return h;
}
export function normalAt(x, z, e, out) { const dx = terrainH(x + e, z) - terrainH(x - e, z), dz = terrainH(x, z + e) - terrainH(x, z - e), l = Math.hypot(dx, 2 * e, dz); out[0] = -dx / l; out[1] = 2 * e / l; out[2] = -dz / l; return out; }
export const forestAt = (x, z) => snoise(x * 0.0105 + 40, z * 0.0105 - 13) + 0.45 * snoise(x * 0.031, z * 0.031);
export const meadowAt = (x, z) => snoise(x * 0.028 - 9, z * 0.028 + 21) + 0.5 * snoise(x * 0.09, z * 0.09);
export const isWater = (x, z) => terrainH(x, z) < WATER_Y - 0.05;
