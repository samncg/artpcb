// Art generators. Each turns the adjusted grayscale field into vector ops on
// the top copper / mask-opening / silkscreen layers.
//
// Op shapes (all coordinates in mm, board space, y down):
//   { kind:'regions', pol:'D'|'C', loops:[Float32Array x,y,...] }
//   { kind:'tracks',  pol, w, paths:[Float32Array] }        round aperture
//   { kind:'flashes', pol, shape:'circle'|'poly4', d, rot, pts:Float32Array }

import { FINISHES } from './materials.js';
import { gaussianBlur, sampleBilinear } from './field.js';
import { open, close, dilate, anySet } from './morph.js';
import { despeckle, maskToOps, simplifyClosed, simplifyOpen } from './contour.js';
import { mulberry32 } from './geom.js';

const LKEY = { cu: 'copper', open: 'mask', silk: 'silk' };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function emptyLayers() {
  return { copper: [], mask: [], silk: [], _pour: {} };
}

// Emit a feature with finish `fg` sitting on a background finish `bg`.
// makeOps(pol, layerKey) returns the ops for that feature.
export function emitFinish(ctx, layers, fg, bg, makeOps) {
  for (const L of ['cu', 'open', 'silk']) {
    const b = FINISHES[bg][L], f = FINISHES[fg][L];
    const arr = layers[LKEY[L]];
    if (b) {
      if (!layers._pour[L]) { arr.push(...ctx.pourOps()); layers._pour[L] = true; }
      if (!f) arr.push(...makeOps('C', L));
    } else if (f) arr.push(...makeOps('D', L));
  }
}

export function balanceQuantile(k, n) {
  return 1 - Math.pow(1 - k / n, 1.35);
}

function tone(g, represent, gamma) {
  const t = represent === 'light' ? g : 1 - g;
  return Math.pow(clamp01(t), gamma);
}

/* ---------------------------------------------------------- tone bands */

// Band thresholds (sorted) and finishes. With autoBalance on, thresholds are
// recomputed from the image and reported back through ctx.tonalThresholds.
export function bandThresholds(ctx) {
  const o = ctx.s.art.tonal;
  const { G, allowed } = ctx;
  const N = Math.max(2, Math.min(5, o.levels | 0));
  let th = o.thresholds.slice(0, N - 1).map(Number).sort((a, b) => a - b);
  if (o.autoBalance) {
    // area-balanced bands over the printable part of the board, with the
    // lightest band kept smaller so it reads as a highlight
    const bins = 1024, hist = new Uint32Array(bins);
    let total = 0;
    for (let i = 0; i < G.length; i++) if (allowed[i] >= 0) { hist[Math.min(bins - 1, (G[i] * bins) | 0)]++; total++; }
    th = [];
    let acc = 0, k = 1;
    for (let b = 0; b < bins && k < N; b++) {
      acc += hist[b];
      while (k < N && acc >= total * balanceQuantile(k, N)) { th.push(Math.min(0.995, +((b + 1) / bins).toFixed(3))); k++; }
    }
    while (th.length < N - 1) th.push(0.995);
    for (let i = 1; i < th.length; i++) if (th[i] <= th[i - 1]) th[i] = Math.min(0.999, th[i - 1] + 0.005);
    ctx.tonalThresholds = th.slice();
  }
  return { N, th, fins: o.finishes.slice(0, N) };
}

// Cleaned copper / mask-opening / silk masks for the band fills.
function bandMasks(ctx, th, fins) {
  const o = ctx.s.art.tonal;
  const { G, gw, gh, res, allowed } = ctx;
  const n = gw * gh;
  let cu = new Uint8Array(n), op = new Uint8Array(n), sk = new Uint8Array(n);
  const flags = fins.map((f) => FINISHES[f] || FINISHES.mask_fr4);
  for (let i = 0; i < n; i++) {
    if (allowed[i] < 0) continue;
    const v = G[i];
    let b = 0;
    while (b < th.length && v >= th[b]) b++;
    const f = flags[b];
    cu[i] = f.cu; op[i] = f.open; sk[i] = f.silk;
  }
  const rPx = (Math.max(0, o.minFeature) * res) / 2;
  const speck = Math.max(0, o.despeckle) * res * res;
  const clean = (m) => {
    if (!anySet(m)) return m;
    despeckle(m, gw, gh, speck);
    if (rPx > 0.25) m = close(open(m, gw, gh, rPx), gw, gh, rPx);
    for (let i = 0; i < n; i++) if (allowed[i] < 0) m[i] = 0;
    return m;
  };
  cu = clean(cu); op = clean(op); sk = clean(sk);
  // silkscreen never sits on mask openings
  for (let i = 0; i < n; i++) if (op[i]) sk[i] = 0;
  // where the finish changes from one band to the next, for metal outlines
  if (ctx.addOutline && ctx.s.overlay.outlines) {
    const edge = new Uint8Array(n);
    const key = (i) => cu[i] | (op[i] << 1) | (sk[i] << 2);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const i = y * gw + x;
        if (allowed[i] < 0) continue;
        const k = key(i);
        if (x + 1 < gw && allowed[i + 1] >= 0 && key(i + 1) !== k) { edge[i] = 1; edge[i + 1] = 1; }
        if (y + 1 < gh && allowed[i + gw] >= 0 && key(i + gw) !== k) { edge[i] = 1; edge[i + gw] = 1; }
      }
    }
    ctx.addOutline(edge);
  }
  // let copper run a little under the mask around exposed areas so a
  // registration error never shows bare laminate
  const bleedPx = Math.max(0, o.bleed || 0) * res;
  if (bleedPx >= 0.5) {
    const ex = new Uint8Array(n);
    for (let i = 0; i < n; i++) ex[i] = op[i] && cu[i] ? 1 : 0;
    if (anySet(ex)) {
      const grow = dilate(ex, gw, gh, bleedPx);
      for (let i = 0; i < n; i++) if (grow[i] && !op[i] && allowed[i] >= 0) cu[i] = 1;
    }
  }
  return { cu, op, sk };
}

function bandLayers(ctx, th, fins) {
  const { gw, gh, res } = ctx;
  const { cu, op, sk } = bandMasks(ctx, th, fins);
  const topts = { style: ctx.s.art.tonal.edge || 'smooth', smoothIter: 2, eps: 0.2 };
  const layers = emptyLayers();
  layers.copper = maskToOps(cu, gw, gh, res, topts);
  layers.mask = maskToOps(op, gw, gh, res, topts);
  layers.silk = maskToOps(sk, gw, gh, res, topts);
  return layers;
}

/* ---------------------------------------------------------------- tonal */

export function genTonal(ctx) {
  const { th, fins } = bandThresholds(ctx);
  return { layers: bandLayers(ctx, th, fins) };
}

/* ------------------------------------------------------------- halftone */

export function genHalftone(ctx) {
  const o = ctx.s.art.halftone;
  const { W, H, res, gw, gh } = ctx;
  const pitch = Math.max(0.25, +o.pitch);
  const F = gaussianBlur(ctx.G, gw, gh, pitch * res * 0.35);
  const hex = o.grid === 'hex';
  const rowStep = hex ? (pitch * Math.sqrt(3)) / 2 : pitch;
  const ang = (o.angle * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
  const cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2 + pitch;
  const circle = o.shape === 'circle';
  const circR = circle ? 0.5 : Math.SQRT1_2; // circumradius per unit size
  let dMax = (pitch * o.maxDot) / 100;
  if (!o.merge) dMax = Math.min(dMax, (pitch - ctx.minGap) / (2 * circR));
  const minDot = Math.max(0.05, +o.minDot);
  const nC = Math.ceil(R / pitch) + 1, nR = Math.ceil(R / rowStep) + 1;
  const groups = new Map();
  let count = 0;
  for (let j = -nR; j <= nR; j++) {
    const v = j * rowStep;
    const shift = hex && j & 1 ? pitch / 2 : 0;
    for (let i = -nC; i <= nC; i++) {
      const u = i * pitch + shift;
      const x = cx + u * ca - v * sa, y = cy + u * sa + v * ca;
      if (x < 0 || y < 0 || x > W || y > H) continue;
      const t = tone(sampleBilinear(F, gw, gh, x * res, y * res), o.represent, o.gamma);
      let d = dMax * Math.sqrt(t);
      const fit = ctx.allowedAt(x, y) / circR;
      if (d > fit) d = fit;
      if (d < minDot) continue;
      const q = Math.round(d * 50) / 50;
      if (!groups.has(q)) groups.set(q, []);
      groups.get(q).push(x, y);
      count++;
    }
  }
  const rot = o.shape === 'square' ? o.angle + 45 : o.angle;
  const layers = emptyLayers();
  const makeOps = (pol) =>
    [...groups.entries()].map(([q, pts]) => ({
      kind: 'flashes', pol, shape: circle ? 'circle' : 'poly4',
      d: circle ? q : q * Math.SQRT2, rot, pts: new Float32Array(pts),
    }));
  emitFinish(ctx, layers, o.dotFinish, o.bgFinish, makeOps);
  ctx.stats.dots = count;
  ctx.checks.minCopper = minDot;
  ctx.checks.spacing = o.merge ? null : pitch - dMax * 2 * circR;
  return { layers };
}

/* ---------------------------------------------------------------- lines */

function clipLine(x0, y0, dx, dy, W, H) {
  // parametric x0+dx*t, t in [-1e9, 1e9]; returns [t0,t1] inside [0,W]x[0,H]
  let t0 = -1e9, t1 = 1e9;
  const p = [-dx, dx, -dy, dy], q = [x0, W - x0, y0, H - y0];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) { if (q[i] < 0) return null; continue; }
    const r = q[i] / p[i];
    if (p[i] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return t1 > t0 ? [t0, t1] : null;
}

function buildPaths(o, W, H, pitch, ds) {
  const paths = [];
  if (o.path === 'parallel' || o.path === 'wave') {
    const a = (o.angle * Math.PI) / 180;
    const dx = Math.cos(a), dy = Math.sin(a), nx = -dy, ny = dx;
    const cx = W / 2, cy = H / 2;
    const K = Math.ceil(Math.hypot(W, H) / 2 / pitch) + 1;
    for (let k = -K; k <= K; k++) {
      const ox = cx + nx * k * pitch, oy = cy + ny * k * pitch;
      const seg = clipLine(ox, oy, dx, dy, W, H);
      if (!seg) continue;
      const n = Math.max(2, Math.ceil((seg[1] - seg[0]) / ds));
      const pts = new Float64Array((n + 1) * 2);
      for (let i = 0; i <= n; i++) {
        const t = seg[0] + ((seg[1] - seg[0]) * i) / n;
        pts[i * 2] = ox + dx * t;
        pts[i * 2 + 1] = oy + dy * t;
      }
      paths.push(pts);
    }
    return paths;
  }
  const cx = W / 2 + (o.centerX || 0) * (W / 2), cy = H / 2 + (o.centerY || 0) * (H / 2);
  const Rmax = Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, H - cy), Math.hypot(W - cx, H - cy));
  if (o.path === 'rings') {
    for (let r = pitch * 0.5; r <= Rmax; r += pitch) {
      const n = Math.max(12, Math.ceil((2 * Math.PI * r) / ds));
      const pts = new Float64Array((n + 1) * 2);
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts[i * 2] = cx + r * Math.cos(a);
        pts[i * 2 + 1] = cy + r * Math.sin(a);
      }
      paths.push(pts);
    }
    return paths;
  }
  // spiral (Archimedean): r = b*theta
  const b = pitch / (2 * Math.PI);
  const pts = [];
  let th = Math.PI;
  while (b * th <= Rmax) {
    const r = b * th;
    pts.push(cx + r * Math.cos(th), cy + r * Math.sin(th));
    th += ds / Math.max(r, ds);
  }
  paths.push(Float64Array.from(pts));
  return paths;
}

function normalsOf(pts) {
  const n = pts.length / 2;
  const N = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
    const L = Math.hypot(tx, ty) || 1;
    tx /= L; ty /= L;
    N[i * 2] = -ty;
    N[i * 2 + 1] = tx;
  }
  return N;
}

export function genLines(ctx) {
  const o = ctx.s.art.lines;
  const { W, H, res, gw, gh } = ctx;
  const pitch = Math.max(0.25, +o.pitch);
  const F = gaussianBlur(ctx.G, gw, gh, pitch * res * 0.3);
  const gap = ctx.minGap;
  const ds = Math.min(0.06, pitch / 6);
  const paths = buildPaths(o, W, H, pitch, ds);
  const layers = emptyLayers();
  const inside = (x, y) => x >= 0 && y >= 0 && x <= W && y <= H;

  if (o.path === 'wave') {
    const lw = Math.max(0.08, +o.lineWidth);
    const amax = Math.max(0, (pitch - lw - gap) / 2);
    const out = [];
    for (const p of paths) {
      const n = p.length / 2;
      const N = normalsOf(p);
      let phase = 0, cur = [];
      const flush = () => { if (cur.length >= 4) out.push(new Float32Array(simplifyOpen(cur, 0.003))); cur = []; };
      for (let i = 0; i < n; i++) {
        const x = p[i * 2], y = p[i * 2 + 1];
        const t = tone(sampleBilinear(F, gw, gh, x * res, y * res), o.represent, o.gamma);
        phase += 2 * Math.PI * o.freq * ds * (0.6 + 0.8 * t);
        const A = amax * t * Math.sin(phase);
        const qx = x + N[i * 2] * A, qy = y + N[i * 2 + 1] * A;
        if (!inside(qx, qy) || ctx.allowedAt(qx, qy) < lw / 2) { flush(); continue; }
        cur.push(qx, qy);
      }
      flush();
    }
    emitFinish(ctx, layers, o.lineFinish, o.bgFinish, (pol) => [{ kind: 'tracks', pol, w: lw, paths: out }]);
    ctx.stats.lines = out.length;
    ctx.checks.minCopper = lw;
    ctx.checks.spacing = pitch - lw - 2 * amax;
    return { layers };
  }

  const maxW = Math.min(+o.maxWidth, pitch - gap);
  const minW = Math.max(0.05, +o.minWidth);
  const polys = [];
  for (const p of paths) {
    const n = p.length / 2;
    const N = normalsOf(p);
    let L = [], R = [];
    const flush = () => {
      if (L.length >= 4) {
        const poly = L.slice();
        for (let i = R.length - 2; i >= 0; i -= 2) poly.push(R[i], R[i + 1]);
        polys.push(new Float32Array(simplifyClosed(poly, 0.004)));
      }
      L = []; R = [];
    };
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], y = p[i * 2 + 1];
      if (!inside(x, y)) { flush(); continue; }
      const t = tone(sampleBilinear(F, gw, gh, x * res, y * res), o.represent, o.gamma);
      let w = maxW * t;
      const ad = ctx.allowedAt(x, y);
      if (w / 2 > ad) w = 2 * ad;
      if (w < minW) { flush(); continue; }
      const hx = (N[i * 2] * w) / 2, hy = (N[i * 2 + 1] * w) / 2;
      L.push(x + hx, y + hy);
      R.push(x - hx, y - hy);
    }
    flush();
  }
  emitFinish(ctx, layers, o.lineFinish, o.bgFinish, (pol) => [{ kind: 'regions', pol, loops: polys }]);
  ctx.stats.lines = polys.length;
  ctx.checks.minCopper = minW;
  ctx.checks.spacing = pitch - maxW;
  return { layers };
}


/* -------------------------------------------------------------- circuit */
//
// Circuit art in the style of routed buses. Every tone band keeps its fill
// finish and is packed with parallel traces on a square grid. Traces run at
// 0/45/90/135 degrees along a flow field that follows the contours of the
// image, so neighbouring traces bend together. They stop short of band
// edges and text, and some end on a via or a pad.

const DX8 = [1, 1, 0, -1, -1, -1, 0, 1];
const DY8 = [0, 1, 1, 1, 0, -1, -1, -1];
// A diagonal step d from node (i,j) is crossed by the diagonal that leaves
// node (i + DX8[d], j) in direction CROSS[d].
const CROSS = [-1, 3, -1, 1, -1, 7, -1, 5];

// What a band's traces are made of on 'auto': the finish that reads best
// against the band's fill.
export const AUTO_TRACE = { mask_fr4: 'mask_cu', mask_cu: 'mask_fr4', exposed: 'mask_cu', silk: 'mask_cu', bare_fr4: 'exposed' };

export function traceFinish(fill, choice) {
  if (choice === 'none') return null;
  const t = !choice || choice === 'auto' ? AUTO_TRACE[fill] : choice;
  return FINISHES[t] && t !== fill ? t : null;
}

// Orientation of the traces (radians in [0, pi), y down): along the contours
// of the image, easing to `base` where the image is flat. Uses the smoothed
// structure tensor, so opposite gradients reinforce instead of cancelling.
function flowField(ctx, scaleMM, base) {
  const { G, gw, gh, res, allowed } = ctx;
  const n = gw * gh;
  const S = gaussianBlur(G, gw, gh, Math.max(0.6, scaleMM * res * 0.4));
  const xx = new Float32Array(n), xy = new Float32Array(n), yy = new Float32Array(n);
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    const ya = (y > 0 ? y - 1 : y) * gw, yb = (y < gh - 1 ? y + 1 : y) * gw;
    for (let x = 0; x < gw; x++) {
      const xa = x > 0 ? x - 1 : x, xb = x < gw - 1 ? x + 1 : x;
      const gx = S[row + xb] - S[row + xa], gy = S[yb + x] - S[ya + x];
      const i = row + x;
      xx[i] = gx * gx; xy[i] = gx * gy; yy[i] = gy * gy;
    }
  }
  const sig = Math.max(1, scaleMM * res);
  const Jxx = gaussianBlur(xx, gw, gh, sig), Jxy = gaussianBlur(xy, gw, gh, sig), Jyy = gaussianBlur(yy, gw, gh, sig);
  let e = 0, c = 0;
  for (let i = 0; i < n; i++) if (allowed[i] >= 0) { e += Jxx[i] + Jyy[i]; c++; }
  const lam = 0.15 * (c ? e / c : 0) + 1e-12;
  const pb = base + Math.PI / 2; // gradient direction that yields `base` lines
  const bxx = lam * Math.cos(pb) ** 2, bxy = lam * Math.cos(pb) * Math.sin(pb), byy = lam * Math.sin(pb) ** 2;
  return (x, y) => {
    const px = x * res, py = y * res;
    const a = sampleBilinear(Jxx, gw, gh, px, py) + bxx;
    const b = sampleBilinear(Jxy, gw, gh, px, py) + bxy;
    const d = sampleBilinear(Jyy, gw, gh, px, py) + byy;
    let t = 0.5 * Math.atan2(2 * b, a - d) + Math.PI / 2;
    t %= Math.PI;
    return t < 0 ? t + Math.PI : t;
  };
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L > 0 ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
}

export function genCircuit(ctx) {
  const o = ctx.s.art.circuit;
  const { W, H, res, gw, gh, G } = ctx;
  const p = Math.max(0.3, +o.pitch || 0.7);
  const gap = ctx.minGap;
  let w = Math.max(0.08, +o.traceWidth || 0.25);
  const wMax = p / Math.SQRT2 - gap;
  if (w > wMax) {
    w = Math.max(0.08, Math.floor(wMax * 100) / 100);
    ctx.warnings.push(`Trace width capped at ${w.toFixed(2)} mm to keep ${gap} mm between traces ${p} mm apart.`);
  }

  // 1. tone bands, filled with their finishes
  const { N, th, fins } = bandThresholds(ctx);
  const layers = bandLayers(ctx, th, fins);
  const tfin = fins.map((f, b) => traceFinish(f, (o.traces || [])[b]));

  // 2. routing grid; a node belongs to one band and sits half a pitch inside it
  const cols = Math.max(1, Math.floor(W / p) + 1), rows = Math.max(1, Math.floor(H / p) + 1);
  const ox = (W - (cols - 1) * p) / 2, oy = (H - (rows - 1) * p) / 2;
  const NN = cols * rows;
  const hp = p / 2;
  const Gb = gaussianBlur(G, gw, gh, Math.max(0.5, p * res * 0.3));
  const bandAt = (x, y) => {
    const v = sampleBilinear(Gb, gw, gh, x * res, y * res);
    let b = 0;
    while (b < th.length && v >= th[b]) b++;
    return b;
  };
  // the angle setting counts anticlockwise on screen; the grid is y-down
  const base = ((((-(+o.angle || 0)) % 180) + 180) % 180) * (Math.PI / 180);
  const field = o.flow === 'fixed' ? null : flowField(ctx, Math.max(0.5, +o.flowScale || 3), base);
  const nodeBand = new Int8Array(NN).fill(-1);
  const theta = new Float32Array(NN);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = ox + i * p, y = oy + j * p, k = j * cols + i;
      if (ctx.allowedAt(x, y) < w / 2 + 0.02 || ctx.keepOutAt(x, y)) continue;
      const b = bandAt(x, y);
      if (!tfin[b]) continue;
      if (bandAt(x - hp, y) !== b || bandAt(x + hp, y) !== b || bandAt(x, y - hp) !== b || bandAt(x, y + hp) !== b) continue;
      nodeBand[k] = b;
      theta[k] = field ? field(x, y) : base;
    }
  }

  // 3. lines through free nodes. New lines are seeded right beside finished
  //    ones, so a region fills with neighbours that run parallel.
  const FREE = 0, TMP = 1, TRACE = 2;
  const occ = new Uint8Array(NN), conn = new Uint8Array(NN), tried = new Uint8Array(NN);
  const owner = new Int32Array(NN).fill(-1);
  const rng = mulberry32((o.seed | 0) * 2654435761 + 17);
  const straight = Math.max(1, Math.round(+o.straight || 3));
  const maxSteps = Math.max(4, Math.round((+o.maxLen || 150) / p));
  const minSteps = Math.max(1, Math.round((+o.minLen || 2) / p));
  const turnAt = Math.PI / 8 + (6 * Math.PI) / 180; // 22.5° plus a little hysteresis

  const canStep = (c, d, band) => {
    const ci = c % cols, cj = (c - ci) / cols;
    const ni = ci + DX8[d], nj = cj + DY8[d];
    if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) return -1;
    const k = nj * cols + ni;
    if (occ[k] !== FREE || nodeBand[k] !== band) return -1;
    if (d & 1) {
      if (conn[cj * cols + ni] & (1 << CROSS[d])) return -1;
      if (ctx.allowedAt(ox + (ci + ni) * hp, oy + (cj + nj) * hp) < w / 2) return -1;
    }
    return k;
  };

  const walk = (start, d0, band, out, limit) => {
    let c = start, d = d0, run = straight;
    while (out.length < limit) {
      let nd = d;
      if (run >= straight) {
        let diff = theta[c] - (d * Math.PI) / 4;
        diff -= Math.PI * Math.round(diff / Math.PI);
        if (diff > turnAt) nd = (d + 1) & 7;
        else if (diff < -turnAt) nd = (d + 7) & 7;
      }
      let k = -1;
      if (nd !== d && (k = canStep(c, nd, band)) >= 0) { d = nd; run = 0; }
      if (k < 0 && (k = canStep(c, d, band)) < 0) break;
      conn[c] |= 1 << d;
      conn[k] |= 1 << ((d + 4) & 7);
      occ[k] = TMP;
      out.push(k);
      c = k;
      run++;
    }
  };

  const lines = [];
  const queue = [];
  let qh = 0;
  const pushSides = (c, horizontal) => {
    const ci = c % cols, cj = (c - ci) / cols;
    if (horizontal) {
      if (cj > 0) queue.push(c - cols);
      if (cj < rows - 1) queue.push(c + cols);
    } else {
      if (ci > 0) queue.push(c - 1);
      if (ci < cols - 1) queue.push(c + 1);
    }
  };
  const traceFrom = (s) => {
    const band = nodeBand[s];
    const d0 = Math.round(theta[s] / (Math.PI / 4)) & 3;
    occ[s] = TMP;
    const fwd = [], back = [];
    walk(s, d0, band, fwd, maxSteps);
    walk(s, d0 + 4, band, back, maxSteps - fwd.length);
    const path = back.reverse();
    path.push(s);
    for (const c of fwd) path.push(c);
    if (path.length - 1 < minSteps) {
      for (const c of path) { occ[c] = FREE; conn[c] = 0; }
      return;
    }
    const id = lines.length;
    for (const c of path) { occ[c] = TRACE; owner[c] = id; }
    lines.push({ id, band, path });
    for (let m = 0; m < path.length; m++) {
      const a = path[m], b = path[m + 1 < path.length ? m + 1 : m - 1];
      pushSides(a, Math.abs(b - a) === 1);
    }
  };

  const order = [];
  for (let k = 0; k < NN; k++) if (nodeBand[k] >= 0) order.push(k);
  for (let i = order.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const t = order[i]; order[i] = order[j]; order[j] = t;
  }
  let oi = 0;
  for (;;) {
    let s = -1;
    while (qh < queue.length) {
      const c = queue[qh++];
      if (occ[c] === FREE && !tried[c] && nodeBand[c] >= 0) { s = c; break; }
    }
    if (s < 0) {
      queue.length = 0;
      qh = 0;
      while (oi < order.length) {
        const c = order[oi++];
        if (occ[c] === FREE && !tried[c]) { s = c; break; }
      }
    }
    if (s < 0) break;
    tried[s] = 1;
    traceFrom(s);
  }

  // 4. connect every line end: join the trace it runs into, or finish on a
  //    via or pad. Ends without room are pulled back a few steps; a line
  //    that still cannot be connected is left out rather than left dangling.
  const exp = Math.max(0, +ctx.s.finish.maskExpansion || 0);
  const viaD = +o.viaDiameter, drill = Math.min(+o.viaDrill, viaD - 0.1), padD = +o.padDiameter;
  const termD = new Float32Array(NN);
  const nx = (c) => ox + (c % cols) * p, ny = (c) => oy + Math.floor(c / cols) * p;
  const degree = (c) => { let v = conn[c], n = 0; while (v) { n += v & 1; v >>= 1; } return n; };
  const dirOf = (a, b) => {
    const dx = (b % cols) - (a % cols), dy = Math.floor(b / cols) - Math.floor(a / cols);
    for (let d = 0; d < 8; d++) if (DX8[d] === dx && DY8[d] === dy) return d;
    return -1;
  };
  for (const L of lines) { L.incoming = 0; L.removed = false; L.terms = []; }

  const fits = (c, D, id) => {
    const x = nx(c), y = ny(c);
    if (ctx.allowedAt(x, y) < D / 2 || ctx.keepOutAt(x, y)) return false;
    const clr = D / 2 + w / 2 + gap;
    const ci = c % cols, cj = (c - ci) / cols;
    const R = Math.ceil(Math.max(clr, D / 2 + Math.max(viaD, padD) / 2 + gap) / p) + 1;
    for (let dj = -R; dj <= R; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= rows) continue;
      for (let di = -R; di <= R; di++) {
        const i = ci + di;
        if (i < 0 || i >= cols) continue;
        const k = j * cols + i;
        const kx = ox + i * p, ky = oy + j * p;
        if (termD[k] > 0 && Math.hypot(kx - x, ky - y) < D / 2 + termD[k] / 2 + gap - 1e-9) return false;
        if (occ[k] !== TRACE || owner[k] === id) continue;
        const cb = conn[k];
        for (let d = 0; d < 8; d++) {
          if (cb & (1 << d) && segDist(x, y, kx, ky, kx + DX8[d] * p, ky + DY8[d] * p) < clr - 1e-9) return false;
        }
      }
    }
    return true;
  };
  const unlink = (a, b) => {
    const d = dirOf(a, b);
    if (d >= 0) { conn[a] &= ~(1 << d); conn[b] &= ~(1 << ((d + 4) & 7)); }
  };
  const trimEnd = (L, end) => {
    const P = L.path;
    const rem = end ? P.pop() : P.shift();
    unlink(end ? P[P.length - 1] : P[0], rem);
    occ[rem] = FREE; owner[rem] = -1; conn[rem] = 0;
  };
  const removeLine = (L) => {
    for (const t of L.terms) termD[t.c] = 0;
    L.terms = [];
    for (const j of L.joinsInto || []) {
      unlink(j.from, j.node);
      lines[j.owner].incoming--;
    }
    for (const c of L.path) if (owner[c] === L.id) { occ[c] = FREE; owner[c] = -1; conn[c] = 0; }
    L.removed = true;
  };
  // join: the end's next step (straight on or 45° either side) lands on
  // another trace in the same band, without crowding a via or pad
  let joins = 0;
  const tryJoin = (L, end) => {
    if (o.join === false) return false;
    const P = L.path;
    const c = end ? P[P.length - 1] : P[0];
    const d = dirOf(end ? P[P.length - 2] : P[1], c);
    const ci = c % cols, cj = (c - ci) / cols;
    for (const nd of [d, (d + 1) & 7, (d + 7) & 7]) {
      const ni = ci + DX8[nd], nj = cj + DY8[nd];
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
      const k = nj * cols + ni;
      if (occ[k] !== TRACE || owner[k] === L.id || nodeBand[k] !== L.band || lines[owner[k]].removed) continue;
      if (nd & 1) {
        if (conn[cj * cols + ni] & (1 << CROSS[nd])) continue;
        if (ctx.allowedAt(ox + (ci + ni) * hp, oy + (cj + nj) * hp) < w / 2) continue;
      }
      let clear = true;
      for (let dj = -2; dj <= 2 && clear; dj++) for (let di = -2; di <= 2; di++) {
        const ti = ci + di, tj = cj + dj;
        if (ti < 0 || tj < 0 || ti >= cols || tj >= rows) continue;
        const t = tj * cols + ti;
        if (termD[t] > 0 && t !== k && segDist(ox + ti * p, oy + tj * p, nx(c), ny(c), nx(k), ny(k)) < termD[t] / 2 + w / 2 + gap - 1e-9) { clear = false; break; }
      }
      if (!clear) continue;
      conn[c] |= 1 << nd;
      conn[k] |= 1 << ((nd + 4) & 7);
      if (end) P.push(k); else P.unshift(k);
      lines[owner[k]].incoming++;
      (L.joinsInto = L.joinsInto || []).push({ owner: owner[k], node: k, from: c });
      joins++;
      return true;
    }
    return false;
  };
  const viaShare = clamp01(+o.viaShare);
  const maxTrim = Math.max(2, Math.ceil(2.5 / p));
  // prefer a via or pad, then a join, then pull the end back a step and retry
  const connectEnd = (L, end) => {
    for (let t = 0; ; t++) {
      const P = L.path;
      const c = end ? P[P.length - 1] : P[0];
      if (degree(c) >= 2) return true; // something already joined here
      const order = rng() < viaShare ? ['via', 'pad'] : ['pad', 'via'];
      for (const type of order) {
        const D = type === 'via' ? viaD : padD;
        if (!(D > 0) || !fits(c, D, L.id)) continue;
        termD[c] = D;
        L.terms.push({ c, type });
        return true;
      }
      if (tryJoin(L, end)) return true;
      if (t >= maxTrim || P.length - 1 <= minSteps) return false;
      trimEnd(L, end);
    }
  };
  for (const L of lines) {
    if (L.removed) continue;
    const ok = connectEnd(L, 0) && connectEnd(L, 1);
    if (!ok && L.incoming === 0) removeLine(L);
  }
  const vias = Array.from({ length: N }, () => []), pads = Array.from({ length: N }, () => []);
  let loose = 0;
  for (const L of lines) {
    if (L.removed) continue;
    for (const t of L.terms) (t.type === 'via' ? vias : pads)[L.band].push(nx(t.c), ny(t.c));
    for (const c of [L.path[0], L.path[L.path.length - 1]]) if (degree(c) < 2 && !termD[c]) loose++;
  }

  // 5. polylines through turning points only, grouped by band
  const paths = Array.from({ length: N }, () => []);
  for (const L of lines) {
    if (L.removed) continue;
    const P = L.path, pts = [];
    let last = 0;
    for (let i = 0; i < P.length; i++) {
      const dir = i + 1 < P.length ? P[i + 1] - P[i] : 0;
      if (i === 0 || i === P.length - 1 || dir !== last) pts.push(nx(P[i]), ny(P[i]));
      last = dir;
    }
    paths[L.band].push(new Float32Array(pts));
  }

  // 6. ops: band fills first, then traces, then vias and pads on top
  const ops = { cu: layers.copper, open: layers.mask, silk: layers.silk };
  let silkWeb = null;
  for (let b = 0; b < N; b++) {
    if (!tfin[b] || !paths[b].length) continue;
    const F = FINISHES[fins[b]], T = FINISHES[tfin[b]];
    for (const L of ['cu', 'open', 'silk']) {
      if (F[L] === T[L]) continue;
      // silkscreen is cut back a little further than the trace it clears
      ops[L].push({ kind: 'tracks', pol: T[L] ? 'D' : 'C', w: L === 'silk' && !T.silk ? w + 0.06 : w, paths: paths[b] });
    }
    if (F.silk && !T.silk) silkWeb = Math.min(silkWeb ?? Infinity, p / Math.SQRT2 - w - 0.06);
    if (T.silk && !F.silk) silkWeb = Math.min(silkWeb ?? Infinity, w);
  }
  const viaFin = FINISHES[o.tentVias ? 'mask_cu' : 'exposed'];
  for (let b = 0; b < N; b++) {
    const F = FINISHES[fins[b]], TR = tfin[b] ? FINISHES[tfin[b]] : F;
    const padFin = FINISHES[fins[b] === 'exposed' ? 'mask_cu' : 'exposed'];
    for (const [pts, D, T] of [[vias[b], viaD, viaFin], [pads[b], padD, padFin]]) {
      if (!pts.length) continue;
      const P = new Float32Array(pts);
      const flash = (pol, d) => ({ kind: 'flashes', pol, shape: 'circle', d, rot: 0, pts: P });
      ops.cu.push(flash('D', D));
      if (T.open) ops.open.push(flash('D', D + 2 * exp));
      else if (F.open || TR.open) ops.open.push(flash('C', D + 2 * exp));
      if (F.silk || TR.silk) ops.silk.push(flash('C', D + 2 * exp + 0.1));
    }
  }

  const allVias = vias.flat();
  const pth = [];
  for (let i = 0; i < allVias.length; i += 2) pth.push({ x: allVias[i], y: allVias[i + 1], d: drill });
  const bottomVias = allVias.length
    ? { pts: new Float32Array(allVias), d: viaD, open: o.tentVias ? 0 : viaD + 2 * exp }
    : null;
  const minFeat = +ctx.s.art.tonal.minFeature;
  ctx.stats.traces = lines.filter((L) => !L.removed).length;
  ctx.stats.joins = joins;
  ctx.stats.looseEnds = loose;
  ctx.stats.vias = allVias.length / 2;
  ctx.stats.pads = pads.reduce((a, q) => a + q.length / 2, 0);
  ctx.checks.minCopper = Math.min(w, minFeat);
  ctx.checks.spacing = p / Math.SQRT2 - w;
  ctx.checks.silk = silkWeb == null ? minFeat : Math.min(minFeat, silkWeb);
  if (allVias.length) {
    ctx.checks.drill = drill;
    ctx.checks.ring = (viaD - drill) / 2;
  }
  return { layers, pth, bottomVias };
}
