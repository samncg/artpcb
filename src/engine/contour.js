// Binary mask -> nested polygon contours.
//
// Contours follow pixel cracks with the foreground on the right-hand side, so
// outer boundaries have positive shoelace area (y-down) and holes negative.
// Foreground is 4-connected, background 8-connected. Every contour gets the
// nesting depth of the region it encloses: odd = foreground (draw dark),
// even = hole (draw clear). Emitting contours in ascending depth with the
// matching Gerber polarity reproduces the mask exactly without boolean ops.

const N4X = [1, 0, -1, 0], N4Y = [0, 1, 0, -1];
const D8X = [1, -1, -1, 1], D8Y = [1, 1, -1, -1];

export function labelComponents(mask, w, h) {
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const queued = new Uint8Array(n);
  const depth = [], size = [], fg = [];
  const stack = new Int32Array(n);
  let seeds = [], next = [];
  const pushSeed = (arr, i) => { if (!queued[i]) { queued[i] = 1; arr.push(i); } };
  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) {
      const i = y * w + x;
      pushSeed(mask[i] ? next : seeds, i);
    }
  }
  for (let y = 1; y < h - 1; y++) {
    for (const x of [0, w - 1]) {
      const i = y * w + x;
      pushSeed(mask[i] ? next : seeds, i);
    }
  }
  let level = 0;
  while (seeds.length || next.length) {
    for (let si = 0; si < seeds.length; si++) {
      const s = seeds[si];
      if (label[s] !== -1) continue;
      const id = depth.length;
      const isFg = mask[s] ? 1 : 0;
      depth.push(level);
      fg.push(isFg);
      let sp = 0, cnt = 0;
      stack[sp++] = s;
      label[s] = id;
      while (sp) {
        const p = stack[--sp];
        cnt++;
        const x = p % w, y = (p / w) | 0;
        for (let k = 0; k < 4; k++) {
          const nx = x + N4X[k], ny = y + N4Y[k];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if ((mask[q] ? 1 : 0) === isFg) {
            if (label[q] === -1) { label[q] = id; stack[sp++] = q; }
          } else if (label[q] === -1 && !queued[q]) {
            queued[q] = 1;
            next.push(q);
          }
        }
        if (!isFg) {
          for (let k = 0; k < 4; k++) {
            const nx = x + D8X[k], ny = y + D8Y[k];
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const q = ny * w + nx;
            if (!mask[q] && label[q] === -1) { label[q] = id; stack[sp++] = q; }
          }
        }
      }
      size.push(cnt);
    }
    seeds = next;
    next = [];
    level++;
  }
  return { label, depth: Int32Array.from(depth), size: Int32Array.from(size), fg: Uint8Array.from(fg) };
}

// Remove foreground islands and fill holes smaller than minPx pixels.
export function despeckle(mask, w, h, minPx) {
  if (!(minPx >= 1)) return mask;
  const { label, depth, size } = labelComponents(mask, w, h);
  for (let i = 0; i < mask.length; i++) {
    const c = label[i];
    if (depth[c] > 0 && size[c] < minPx) mask[i] = mask[i] ? 0 : 1;
  }
  return mask;
}

// Keep only the largest foreground component and fill its holes.
export function largestSolid(mask, w, h) {
  const { label, depth, size, fg } = labelComponents(mask, w, h);
  let best = -1, bestSize = 0;
  for (let c = 0; c < size.length; c++) if (fg[c] && size[c] > bestSize) { best = c; bestSize = size[c]; }
  const out = new Uint8Array(w * h);
  if (best < 0) return { mask: out, found: false };
  void depth;
  for (let i = 0; i < out.length; i++) out[i] = label[i] === best ? 1 : 0;
  // fill the holes of the kept solid
  const fin = labelComponents(out, w, h);
  for (let i = 0; i < out.length; i++) if (!out[i] && fin.depth[fin.label[i]] > 0) out[i] = 1;
  return { mask: out, found: true };
}

function signedArea(pts) {
  let a = 0;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += pts[j * 2] * pts[i * 2 + 1] - pts[i * 2] * pts[j * 2 + 1];
  }
  return a / 2;
}

function smoothLoop(pts, iters) {
  let a = pts.slice();
  const n = a.length / 2;
  if (n < 5) return a;
  let b = new Array(a.length);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      const p = (i + n - 1) % n, q = (i + 1) % n;
      b[i * 2] = (a[p * 2] + 2 * a[i * 2] + a[q * 2]) * 0.25;
      b[i * 2 + 1] = (a[p * 2 + 1] + 2 * a[i * 2 + 1] + a[q * 2 + 1]) * 0.25;
    }
    const t = a; a = b; b = t;
  }
  return a;
}

// Douglas-Peucker on an open polyline given as flat array; returns keep flags.
function dpMark(pts, i0, i1, eps2, keep) {
  const stack = [i0, i1];
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2] - ax, py = pts[i * 2 + 1] - ay;
      let d2;
      if (L2 < 1e-12) d2 = px * px + py * py;
      else {
        const cr = px * dy - py * dx;
        d2 = (cr * cr) / L2;
      }
      if (d2 > maxD) { maxD = d2; idx = i; }
    }
    if (idx >= 0 && maxD > eps2) {
      keep[idx] = 1;
      stack.push(a, idx, idx, b);
    }
  }
}

export function simplifyClosed(pts, eps) {
  const n = pts.length / 2;
  if (n < 4 || !(eps > 0)) return pts;
  // pick the point farthest from point 0 as the second anchor
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) {
    const dx = pts[i * 2] - pts[0], dy = pts[i * 2 + 1] - pts[1];
    const d = dx * dx + dy * dy;
    if (d > fd) { fd = d; far = i; }
  }
  const ext = pts.concat([pts[0], pts[1]]);
  const keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  const e2 = eps * eps;
  dpMark(ext, 0, far, e2, keep);
  dpMark(ext, far, n, e2, keep);
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

export function simplifyOpen(pts, eps) {
  const n = pts.length / 2;
  if (n < 3 || !(eps > 0)) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  dpMark(pts, 0, n - 1, eps * eps, keep);
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];

// style: 'pixel' (exact pixel staircase), 'diag' (crack midpoints, 45° look),
// 'smooth' (midpoints + smoothing). Coordinates in pixel units.
export function traceContours(mask, w, h, { style = 'smooth', smoothIter = 2, eps = 0.18, minArea = 0.6 } = {}) {
  const W1 = w + 1;
  const orig = new Uint8Array(W1 * (h + 1));
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? mask[y * w + x] : 0);
  let any = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (!at(x, y - 1)) { orig[y * W1 + x] |= 1; any = true; }
      if (!at(x + 1, y)) orig[y * W1 + x + 1] |= 2;
      if (!at(x, y + 1)) orig[(y + 1) * W1 + x + 1] |= 4;
      if (!at(x - 1, y)) orig[(y + 1) * W1 + x] |= 8;
    }
  }
  if (!any) return [];
  const { label, depth } = labelComponents(mask, w, h);
  const used = new Uint8Array(orig.length);
  const out = [];
  for (let v0 = 0; v0 < orig.length; v0++) {
    if (!orig[v0]) continue;
    for (let d0 = 0; d0 < 4; d0++) {
      if (!(orig[v0] & (1 << d0)) || (used[v0] & (1 << d0))) continue;
      const sx = v0 % W1, sy = (v0 / W1) | 0;
      // fg/bg pixel on either side of the first edge
      let fgx, fgy, bgx, bgy;
      if (d0 === 0) { fgx = sx; fgy = sy; bgx = sx; bgy = sy - 1; }
      else if (d0 === 1) { fgx = sx - 1; fgy = sy; bgx = sx; bgy = sy; }
      else if (d0 === 2) { fgx = sx - 1; fgy = sy - 1; bgx = sx - 1; bgy = sy; }
      else { fgx = sx; fgy = sy - 1; bgx = sx - 1; bgy = sy - 1; }
      const corners = [];
      const mids = [];
      let x = sx, y = sy, d = d0, v = v0;
      let prevD = -1;
      let guard = 0;
      for (;;) {
        used[v] |= 1 << d;
        if (d !== prevD) corners.push(x, y);
        mids.push(x + DX[d] * 0.5, y + DY[d] * 0.5);
        prevD = d;
        x += DX[d]; y += DY[d];
        v = y * W1 + x;
        const bits = orig[v];
        let nd;
        const right = (d + 1) & 3, left = (d + 3) & 3;
        if (bits & (1 << right)) nd = right;
        else if (bits & (1 << d)) nd = d;
        else nd = left;
        if (v === v0 && nd === d0) break;
        d = nd;
        if (++guard > orig.length * 4) break;
      }
      const area = signedArea(corners);
      if (Math.abs(area) < minArea) continue;
      let comp;
      if (area > 0) comp = label[fgy * w + fgx];
      else {
        if (bgx < 0 || bgy < 0 || bgx >= w || bgy >= h) continue;
        comp = label[bgy * w + bgx];
      }
      let pts;
      if (style === 'pixel') pts = corners;
      else if (style === 'diag') pts = simplifyClosed(mids, 0.02);
      else pts = simplifyClosed(smoothLoop(mids, smoothIter), eps);
      if (pts.length < 6) continue;
      out.push({ depth: depth[comp], pts, area });
    }
  }
  return out;
}

// Group traced contours into ordered region ops. scale converts px -> mm.
export function contoursToOps(contours, scale, offX = 0, offY = 0) {
  const byDepth = new Map();
  for (const c of contours) {
    if (!byDepth.has(c.depth)) byDepth.set(c.depth, []);
    const f = new Float32Array(c.pts.length);
    for (let i = 0; i < c.pts.length; i += 2) {
      f[i] = c.pts[i] * scale + offX;
      f[i + 1] = c.pts[i + 1] * scale + offY;
    }
    byDepth.get(c.depth).push(f);
  }
  const ops = [];
  for (const dep of [...byDepth.keys()].sort((a, b) => a - b)) {
    ops.push({ kind: 'regions', pol: dep % 2 === 1 ? 'D' : 'C', loops: byDepth.get(dep) });
  }
  return ops;
}

export function maskToOps(mask, w, h, res, opts) {
  return contoursToOps(traceContours(mask, w, h, opts), 1 / res);
}
