// Headless test: runs the generation pipeline on a synthetic image for every
// art mode and writes fabrication files to an output folder for inspection.
// Usage: node tests/engine.test.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate } from '../src/engine/pipeline.js';
import { DEFAULTS, clone } from '../src/engine/defaults.js';
import { fabricationFiles } from '../src/export/gerber.js';
import { compositeSVG } from '../src/export/svg.js';
import { localContrast } from '../src/engine/field.js';

function assert(ok, msg) { if (!ok) throw new Error(msg); }

const outDir = process.argv[2] || 'test-output';

function synthImage(gw, gh) {
  const rgba = new Uint8ClampedArray(gw * gh * 4);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const u = x / gw, v = y / gh;
      const dx = u - 0.5, dy = v - 0.5;
      const r = Math.hypot(dx * (gw / gh), dy);
      let g = 0.15 + 0.85 * v; // vertical gradient
      if (r < 0.3) g = 0.2 + 0.6 * (r / 0.3); // dark disc fading outwards
      if (r > 0.12 && r < 0.16) g = 0.95; // light ring (creates a hole + island)
      if (r < 0.05) g = 0.05;
      const k = (y * gw + x) * 4;
      rgba[k] = rgba[k + 1] = rgba[k + 2] = Math.round(g * 255);
      rgba[k + 3] = 255;
    }
  }
  return rgba;
}

function run(name, mutate) {
  const s = clone(DEFAULTS);
  mutate(s);
  const W = 80, H = 60, res = 8;
  const gw = Math.round(W * res), gh = Math.round(H * res);
  const scene = generate({ s, rgba: synthImage(gw, gh), gw, gh, res, W, H, hasAlpha: false });
  const files = fabricationFiles(scene, name, '2026-12-13T12:00:00+00:00');
  const dir = join(outDir, name);
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f.name), f.content);
  writeFileSync(join(dir, `${name}-preview.svg`), compositeSVG(scene, s.finish));
  const fails = scene.checks.filter((c) => !c.ok).map((c) => c.label);
  console.log(
    `${name.padEnd(18)} ${String(scene.stats.ms).padStart(5)} ms  loops=${scene.stats.loops} verts=${scene.stats.verts} flashes=${scene.stats.flashes} tracks=${scene.stats.tracks} drills=${scene.stats.drills}` +
      (fails.length ? `  checks failing: ${fails.join(', ')}` : '') +
      (scene.warnings.length ? `  warnings: ${scene.warnings.join(' | ')}` : ''),
  );
  if (!scene.top.copper.length && !scene.top.mask.length && !scene.top.silk.length) throw new Error(`${name}: empty artwork`);
  return scene;
}

// local contrast (CLAHE) unit checks
{
  const w = 200, h = 100, n = w * h;
  const rnd = ((a) => () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296))(1);
  // left half: dim, low-contrast texture; right half: bright, low-contrast texture
  const base = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) base[y * w + x] = (x < w / 2 ? 0.25 : 0.7) + 0.06 * rnd();
  const spread = (G, x0, x1) => {
    let s = 0, s2 = 0, c = 0;
    for (let y = 0; y < h; y++) for (let x = x0; x < x1; x++) { const v = G[y * w + x]; s += v; s2 += v * v; c++; }
    return Math.sqrt(s2 / c - (s / c) ** 2);
  };
  const near0 = new Float32Array(base); localContrast(near0, w, h, 0.02, 50);
  let maxd = 0; for (let i = 0; i < n; i++) maxd = Math.max(maxd, Math.abs(near0[i] - base[i]));
  assert(maxd < 0.01, `local contrast near 0 should be ~identity (max change ${maxd.toFixed(4)})`);
  const full = new Float32Array(base); localContrast(full, w, h, 1, 50);
  for (let i = 0; i < n; i++) assert(full[i] >= 0 && full[i] <= 1, 'local contrast output out of range');
  const gain = spread(full, 10, 90) / spread(base, 10, 90);
  assert(gain > 3, `local contrast should widen low-contrast texture (gain ${gain.toFixed(2)})`);
  // where every area has the same histogram, neighbouring pixels keep their tone order
  const noise = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = 0.3 + 0.4 * rnd();
  const nOut = new Float32Array(noise); localContrast(nOut, w, h, 1, 30);
  let flips = 0;
  for (let i = 0; i < n - 1; i++) {
    if ((i + 1) % w === 0 || Math.abs(noise[i + 1] - noise[i]) < 0.02) continue;
    if (Math.sign(nOut[i + 1] - nOut[i]) !== Math.sign(noise[i + 1] - noise[i])) flips++;
  }
  assert(flips === 0, `local contrast reversed tone order in ${flips} neighbouring pairs`);
  console.log(`local contrast       ok  near-0 max change ${maxd.toFixed(4)}, texture gain ${gain.toFixed(1)}x`);
}

run('tonal', () => {});
run('tonal-local', (s) => { s.image.localContrast = 0.6; s.image.localSize = 12; });
run('tonal-pixel', (s) => { s.art.tonal.edge = 'pixel'; s.board.shape = 'rect'; });
run('tonal-frame', (s) => { s.overlay.frame = 'silk'; s.board.shape = 'circle'; });
run('halftone', (s) => { s.art.mode = 'halftone'; });
run('halftone-pour', (s) => { s.art.mode = 'halftone'; s.art.halftone.bgFinish = 'mask_cu'; s.art.halftone.dotFinish = 'mask_fr4'; s.art.halftone.shape = 'square'; });
run('lines', (s) => { s.art.mode = 'lines'; });
run('lines-spiral', (s) => { s.art.mode = 'lines'; s.art.lines.path = 'spiral'; s.board.shape = 'ellipse'; });
run('lines-wave', (s) => { s.art.mode = 'lines'; s.art.lines.path = 'wave'; });
// Circuit geometry: trace centrelines from different traces at least the grid's
// diagonal spacing apart, and vias/pads clear of other traces and each other.
function checkCircuit(name, scene, s) {
  const o = s.art.circuit, gap = s.output.minGap;
  const pathSet = new Set();
  for (const L of [scene.top.copper, scene.top.mask, scene.top.silk]) {
    for (const op of L) if (op.kind === 'tracks') for (const p of op.paths) pathSet.add(p);
  }
  const paths = [...pathSet];
  const w = Math.min(+o.traceWidth, o.pitch / Math.SQRT2 - gap);
  const terms = [];
  for (const op of scene.top.copper) {
    if (op.kind !== 'flashes' || op.pol !== 'D') continue;
    for (let i = 0; i < op.pts.length; i += 2) terms.push({ x: op.pts[i], y: op.pts[i + 1], d: op.d });
  }
  const segs = [];
  paths.forEach((p, id) => { for (let i = 0; i + 3 < p.length; i += 2) segs.push({ id, ax: p[i], ay: p[i + 1], bx: p[i + 2], by: p[i + 3] }); });
  const cell = 2;
  const grid = new Map();
  const key = (i, j) => `${i},${j}`;
  for (const sg of segs) {
    const i0 = Math.floor(Math.min(sg.ax, sg.bx) / cell), i1 = Math.floor(Math.max(sg.ax, sg.bx) / cell);
    const j0 = Math.floor(Math.min(sg.ay, sg.by) / cell), j1 = Math.floor(Math.max(sg.ay, sg.by) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      if (!grid.has(key(i, j))) grid.set(key(i, j), []);
      grid.get(key(i, j)).push(sg);
    }
  }
  const near = (x0, y0, x1, y1, r) => {
    const out = new Set();
    for (let i = Math.floor((Math.min(x0, x1) - r) / cell); i <= Math.floor((Math.max(x0, x1) + r) / cell); i++)
      for (let j = Math.floor((Math.min(y0, y1) - r) / cell); j <= Math.floor((Math.max(y0, y1) + r) / cell); j++)
        for (const sg of grid.get(key(i, j)) || []) out.add(sg);
    return out;
  };
  const pd = (px, py, sg) => {
    const dx = sg.bx - sg.ax, dy = sg.by - sg.ay, L = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, L ? ((px - sg.ax) * dx + (py - sg.ay) * dy) / L : 0));
    return Math.hypot(sg.ax + t * dx - px, sg.ay + t * dy - py);
  };
  // segment-segment distance for non-crossing segments = min endpoint-to-segment distance
  const ss = (a, b) => Math.min(pd(a.ax, a.ay, b), pd(a.bx, a.by, b), pd(b.ax, b.ay, a), pd(b.bx, b.by, a));
  const minC = o.pitch / Math.SQRT2 - 1e-4;
  let worst = Infinity;
  for (const a of segs) for (const b of near(a.ax, a.ay, a.bx, a.by, minC)) {
    if (b.id === a.id) continue;
    // traces that join meet at a shared grid node
    const touch = [[a.ax, a.ay], [a.bx, a.by]].some(([x, y]) => pd(x, y, b) < 1e-4) || [[b.ax, b.ay], [b.bx, b.by]].some(([x, y]) => pd(x, y, a) < 1e-4);
    if (touch) continue;
    worst = Math.min(worst, ss(a, b));
  }
  assert(worst >= minC, `${name}: traces ${worst.toFixed(3)} mm apart, need ${minC.toFixed(3)}`);
  const ends = (x, y) => paths.map((p, id) => (Math.hypot(p[0] - x, p[1] - y) < 1e-3 || Math.hypot(p[p.length - 2] - x, p[p.length - 1] - y) < 1e-3 ? id : -1)).filter((id) => id >= 0);
  for (const t of terms) {
    const own = new Set(ends(t.x, t.y));
    const clr = t.d / 2 + w / 2 + gap - 1e-4;
    for (const sg of near(t.x, t.y, t.x, t.y, clr)) {
      if (own.has(sg.id)) continue;
      assert(pd(t.x, t.y, sg) >= clr, `${name}: ${t.d} mm terminal at ${t.x.toFixed(2)},${t.y.toFixed(2)} is ${pd(t.x, t.y, sg).toFixed(3)} mm from a trace`);
    }
  }
  for (let i = 0; i < terms.length; i++) for (let j = i + 1; j < terms.length; j++) {
    const a = terms[i], b = terms[j];
    const dd = Math.hypot(a.x - b.x, a.y - b.y);
    if (dd < 1e-6 && a.d !== b.d) continue; // same via drawn at two sizes is impossible; guard anyway
    assert(dd >= a.d / 2 + b.d / 2 + gap - 1e-4 || dd < 1e-6, `${name}: terminals ${dd.toFixed(3)} mm apart`);
  }
  // every trace end lands on a via, a pad or another trace
  let loose = 0;
  paths.forEach((p, id) => {
    for (const [x, y] of [[p[0], p[1]], [p[p.length - 2], p[p.length - 1]]]) {
      if (terms.some((t) => Math.hypot(t.x - x, t.y - y) < 1e-3)) continue;
      if ([...near(x, y, x, y, 0.01)].some((sg) => sg.id !== id && pd(x, y, sg) < 1e-3)) continue;
      loose++;
    }
  });
  assert(loose === 0, `${name}: ${loose} trace ends connect to nothing`);
  console.log(`  ${name.padEnd(17)} geometry ok: ${paths.length} traces, ${terms.length} vias/pads, closest traces ${worst.toFixed(3)} mm, ${scene.stats.joins} joins, no loose ends`);
}

const cs = run('circuit', (s) => { s.art.mode = 'circuit'; s.finish.back = 'pour'; });
{ const s = clone(DEFAULTS); s.art.mode = 'circuit'; s.finish.back = 'pour'; checkCircuit('circuit', cs, s); }
const csf = run('circuit-fixed', (s) => { s.art.mode = 'circuit'; s.art.circuit.flow = 'fixed'; s.art.circuit.angle = 45; s.art.circuit.tentVias = true; s.art.circuit.traces = ['none', 'auto', 'exposed', 'auto', 'auto']; s.overlay.text = 'CIRCUIT'; s.overlay.frame = 'silk'; });
{ const s = clone(DEFAULTS); s.art.mode = 'circuit'; s.art.circuit.flow = 'fixed'; s.art.circuit.angle = 45; s.art.circuit.tentVias = true; checkCircuit('circuit-fixed', csf, s); }
run('silhouette', (s) => { s.board.shape = 'silhouette'; s.board.silThreshold = 0.45; });
console.log(`\nWrote files to ${outDir}`);

// board shapes, keyring holes and metal outlines
function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return o(ax, ay, bx, by, cx, cy) * o(ax, ay, bx, by, dx, dy) < 0 && o(cx, cy, dx, dy, ax, ay) * o(cx, cy, dx, dy, bx, by) < 0;
}
function edgeDist(px, py, p) {
  let best = Infinity;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    const ax = p[i], ay = p[i + 1], bx = p[j], by = p[j + 1];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return best;
}
function inPoly(px, py, p) {
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if ((p[i + 1] > py) !== (p[j + 1] > py) && px < ((p[j] - p[i]) * (py - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  }
  return c;
}
function checkBoard(name, scene, s, { keyring = false, outlines = false } = {}) {
  const p = scene.outline.poly, n = p.length / 2;
  for (let i = 0; i < p.length; i++) assert(Number.isFinite(p[i]), `${name}: outline has a bad coordinate`);
  for (let i = 0; i < p.length; i += 2) assert(p[i] > -0.01 && p[i] < scene.W + 0.01 && p[i + 1] > -0.01 && p[i + 1] < scene.H + 0.01, `${name}: outline leaves the board area`);
  let crossings = 0;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 2; j < n; j++) {
      const j2 = (j + 1) % n;
      if (j2 === i) continue;
      if (segsCross(p[i * 2], p[i * 2 + 1], p[i2 * 2], p[i2 * 2 + 1], p[j * 2], p[j * 2 + 1], p[j2 * 2], p[j2 * 2 + 1])) crossings++;
    }
  }
  assert(crossings === 0, `${name}: outline crosses itself ${crossings} times`);
  const holes = [...scene.pth.filter((h) => h.d >= 1.5), ...scene.npth];
  for (const h of holes) {
    assert(inPoly(h.x, h.y, p), `${name}: hole at ${h.x.toFixed(1)},${h.y.toFixed(1)} is outside the board`);
    const wall = edgeDist(h.x, h.y, p) - h.d / 2;
    assert(wall >= 0.9, `${name}: only ${wall.toFixed(2)} mm of board around a ${h.d} mm hole`);
  }
  if (keyring) {
    const k = [...scene.pth, ...scene.npth].find((h) => Math.abs(h.d - s.board.keyringDiameter) < 1e-6);
    assert(k, `${name}: no keyring hole`);
  }
  if (outlines) {
    const metal = scene.top.mask.filter((op) => op.pol === 'D' && op.kind === 'regions').reduce((a, op) => a + op.loops.length, 0);
    assert(metal > 0, `${name}: no exposed metal outlines`);
  }
  const wall = holes.length ? Math.min(...holes.map((h) => edgeDist(h.x, h.y, p) - h.d / 2)) : null;
  console.log(`  ${name.padEnd(17)} board ok: ${scene.outline.shape}${scene.outline.tabbed ? ' + tab' : ''}, ${n} outline points, ${holes.length} holes${wall != null ? `, thinnest wall ${wall.toFixed(2)} mm` : ''}`);
}
const shapeRuns = [
  ['heart-key', (s) => { s.board.shape = 'heart'; s.board.keyring = 'top'; s.overlay.outlines = true; }, { keyring: true, outlines: true }],
  ['star-inside', (s) => { s.board.shape = 'star'; s.board.keyring = 'top'; s.board.keyringStyle = 'inside'; s.board.keyringPlated = false; s.board.holes = 'none'; }, { keyring: true }],
  ['hexagon', (s) => { s.board.shape = 'polygon'; s.board.sides = 6; s.overlay.outlines = true; }, { outlines: true }],
  ['triangle', (s) => { s.board.shape = 'polygon'; s.board.sides = 3; s.board.cornerRadius = 4; }, {}],
  ['shield-key', (s) => { s.board.shape = 'shield'; s.board.keyring = 'top-left'; }, { keyring: true }],
  ['tag-key', (s) => { s.board.shape = 'tag'; s.board.keyring = 'top'; s.board.keyringStyle = 'inside'; s.overlay.outlines = true; s.overlay.outlineBands = false; }, { keyring: true, outlines: true }],
  ['pill-key', (s) => { s.board.shape = 'pill'; s.board.keyring = 'left'; s.overlay.outlines = true; }, { keyring: true, outlines: true }],
  ['circle-key', (s) => { s.board.shape = 'circle'; s.board.keyring = 'top'; }, { keyring: true }],
  ['rounded-key', (s) => { s.board.keyring = 'top-right'; s.board.holes = 'corners'; }, { keyring: true }],
  ['silhouette-key', (s) => { s.board.shape = 'silhouette'; s.board.silThreshold = 0.45; s.board.keyring = 'top'; s.overlay.outlines = true; }, { keyring: true, outlines: true }],
  ['circuit-outline', (s) => { s.art.mode = 'circuit'; s.overlay.outlines = true; s.board.shape = 'polygon'; s.board.sides = 8; }, { outlines: true }],
];
for (const [name, mutate, opts] of shapeRuns) {
  const s0 = clone(DEFAULTS); mutate(s0);
  const sc = run(name, mutate);
  checkBoard(name, sc, s0, opts);
  if (name === 'circuit-outline') checkCircuit(name, sc, s0);
}

// areas without metal (NFC / antenna) and board aspect ratios
const ZONES = [{ shape: 'rect', x: 50, y: 12, w: 22, h: 18 }, { shape: 'ellipse', x: 8, y: 30, w: 24, h: 20 }];
function inZones(x, y, pad = 0) {
  return ZONES.some((z) => {
    const u = (x - z.x - z.w / 2) / (z.w / 2 + pad), v = (y - z.y - z.h / 2) / (z.h / 2 + pad);
    return z.shape === 'ellipse' ? u * u + v * v < 1 : Math.abs(u) < 1 && Math.abs(v) < 1;
  });
}
function checkZones(name, sc) {
  for (const side of ['top', 'bottom']) {
    const L = sc[side].copper;
    const last = L[L.length - 1];
    assert(last && last.pol === 'C' && last.kind === 'regions' && last.loops.length === ZONES.length, `${name}: ${side} copper is not cleared over the zones last`);
  }
  let terms = 0, verts = 0;
  for (const op of sc.top.copper) {
    if (op.pol !== 'D') continue;
    if (op.kind === 'flashes') for (let i = 0; i < op.pts.length; i += 2) if (inZones(op.pts[i], op.pts[i + 1], -op.d / 2)) terms++;
    if (op.kind === 'tracks') for (const p of op.paths) for (let i = 0; i < p.length; i += 2) if (inZones(p[i], p[i + 1], -0.05)) verts++;
  }
  for (const h of sc.pth) if (inZones(h.x, h.y, 0.2)) terms++;
  assert(terms === 0, `${name}: ${terms} pads or vias inside an area without metal`);
  assert(verts === 0, `${name}: ${verts} trace points inside an area without metal`);
  console.log(`  ${name.padEnd(17)} zones ok: copper cleared on both sides, no pads, vias or traces inside`);
}
for (const [name, mutate] of [
  ['zones-tonal', (s) => { s.board.zones = ZONES; s.finish.back = 'pour'; }],
  ['zones-circuit', (s) => { s.art.mode = 'circuit'; s.board.zones = ZONES; s.finish.back = 'exposed'; }],
  ['zones-halftone', (s) => { s.art.mode = 'halftone'; s.board.zones = ZONES; }],
]) {
  const s0 = clone(DEFAULTS); mutate(s0);
  const sc = run(name, mutate);
  checkZones(name, sc);
  if (name === 'zones-circuit') checkCircuit(name, sc, s0);
}
{
  const s0 = clone(DEFAULTS); s0.board.heightMode = '16:9'; s0.board.width = 80;
  const { boardFrame } = await import('../src/engine/board.js');
  const f = boardFrame(s0, 1500, 1000);
  assert(Math.abs(f.H - 45) < 0.06, `16:9 board is ${f.W} × ${f.H}`);
  s0.board.heightMode = '2:3';
  const g = boardFrame(s0, 1500, 1000);
  assert(Math.abs(g.H - 120) < 0.06, `2:3 board is ${g.W} × ${g.H}`);
  console.log(`  aspect            ok: 16:9 → ${f.W} × ${f.H} mm, 2:3 → ${g.W} × ${g.H} mm`);
}

