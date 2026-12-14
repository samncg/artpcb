// Board outline, mounting holes and the keep-out distance fields.
import { fillPolygon, polyArea } from './geom.js';
import { sqDistTo, close } from './morph.js';
import { traceContours } from './contour.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function boardFrame(s, imgW, imgH) {
  const b = s.board;
  const rot = ((s.image.rotate || 0) / 90) % 2 === 1;
  const aw = rot ? imgH : imgW, ah = rot ? imgW : imgH;
  const W = clamp(+b.width || 100, 10, 400);
  let H;
  if (b.shape === 'circle') {
    H = W;
    // a keyring tab above or below a round board adds to its height
    const key = keyringSpec(s);
    if (key && key.tab && key.dir[0] === 0) H = W + key.off + key.R;
  }
  else if (b.heightMode === 'auto') H = Math.round(((W * ah) / aw) * 10) / 10;
  else if (typeof b.heightMode === 'string' && b.heightMode.includes(':')) {
    const [rw, rh] = b.heightMode.split(':').map(Number);
    H = rw > 0 && rh > 0 ? Math.round(((W * rh) / rw) * 10) / 10 : W;
  }
  else H = clamp(+b.height || 100, 10, 400);
  return { W, H: clamp(H, 10, 400) };
}

function arcPoints(out, cx, cy, r, a0, a1, step = Math.PI / 60) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / step));
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
}

// Keyring directions: unit vector pointing out of the board.
const KEY_DIRS = {
  top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0],
  'top-left': [-Math.SQRT1_2, -Math.SQRT1_2], 'top-right': [Math.SQRT1_2, -Math.SQRT1_2],
};

// The keyring hole and the lug around it. `off` is how far the hole centre
// sits beyond the shape's edge when the lug is a tab.
export function keyringSpec(s) {
  const b = s.board;
  const dir = KEY_DIRS[b.keyring];
  if (!dir) return null;
  const d = clamp(+b.keyringDiameter || 4, 1.5, 10);
  const wall = clamp(+b.keyringWall || 2, 1, 8);
  const R = d / 2 + wall;
  return { dir, d, wall, R, off: d / 2 + 0.6, tab: b.keyringStyle !== 'inside', plated: !!b.keyringPlated };
}

// Outline in board coordinates (mm, y down). `segs` keeps true arcs for the
// Gerber profile where the shape has them; `poly` is a dense polygon with
// positive (y-down) area. `frame` is the box the shape was drawn in (smaller
// than the board when a keyring tab needs room), and `keyring` the tab's hole.
export function buildOutline(s, W, H, silPoly) {
  const b = s.board;
  const key = keyringSpec(s);
  let frame = { x: 0, y: 0, w: W, h: H };
  if (key && key.tab && b.shape !== 'silhouette') {
    // shrink the shape away from the keyring side so the tab fits on the board
    const need = key.off + key.R;
    const [dx, dy] = key.dir;
    const sx = Math.abs(dx) > 0.1 ? need * Math.abs(dx) / (Math.abs(dx) + Math.abs(dy)) * (Math.abs(dy) > 0.1 ? 1.4 : 1) : 0;
    const sy = Math.abs(dy) > 0.1 ? need * Math.abs(dy) / (Math.abs(dx) + Math.abs(dy)) * (Math.abs(dx) > 0.1 ? 1.4 : 1) : 0;
    frame = { x: dx < -0.1 ? sx : 0, y: dy < -0.1 ? sy : 0, w: W - sx, h: H - sy };
    if (frame.w < 8 || frame.h < 8) frame = { x: 0, y: 0, w: W, h: H };
  }
  let o;
  if (b.shape === 'silhouette' && silPoly && silPoly.length >= 6) {
    let p = Array.from(silPoly);
    if (polyArea(p) < 0) p = reversePoly(p);
    o = { shape: 'silhouette', poly: p, segs: polySegs(p) };
  } else {
    o = shapeOutline(b.shape === 'silhouette' ? 'rect' : b.shape, b, frame);
  }
  o.frame = frame;
  if (key && key.tab) {
    const t = addTab(o.poly, key, W, H, frame);
    if (t) { o.poly = t.poly; o.segs = polySegs(t.poly); o.keyring = t.hole; o.tabbed = true; }
  }
  return o;
}

function shapeOutline(shape, b, F) {
  const H2 = Math.PI / 2;
  const { x: fx, y: fy, w: fw, h: fh } = F;
  const cr = clamp(+b.cornerRadius || 0, 0, 40);
  if (shape === 'circle' || shape === 'ellipse') {
    const cx = fx + fw / 2, cy = fy + fh / 2;
    const rx = shape === 'circle' ? Math.min(fw, fh) / 2 : fw / 2, ry = shape === 'circle' ? rx : fh / 2;
    const p = [];
    const n = 240;
    for (let i = 0; i < n; i++) {
      const a = -H2 + (i / n) * Math.PI * 2;
      p.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
    }
    if (shape === 'circle') {
      const segs = [];
      for (let q = 0; q < 4; q++) {
        const a0 = -H2 + q * H2, a1 = a0 + H2;
        segs.push({ t: 'A', x1: cx + rx * Math.cos(a0), y1: cy + rx * Math.sin(a0), x2: cx + rx * Math.cos(a1), y2: cy + rx * Math.sin(a1), cx, cy });
      }
      return { shape: 'circle', poly: p, segs };
    }
    return { shape: 'ellipse', poly: p, segs: polySegs(p) };
  }
  if (shape === 'polygon' || shape === 'star' || shape === 'heart' || shape === 'shield' || shape === 'tag') {
    let pts, radii;
    if (shape === 'polygon') {
      const n = clamp(Math.round(+b.sides || 6), 3, 12);
      const rot = n % 2 === 0 ? Math.PI / n : 0;
      pts = [];
      for (let k = 0; k < n; k++) { const a = -H2 + rot + (k / n) * Math.PI * 2; pts.push(Math.cos(a), Math.sin(a)); }
      pts = fitFrame(pts, F);
      radii = pts.map(() => cr);
    } else if (shape === 'star') {
      const n = clamp(Math.round(+b.starPoints || 5), 3, 12), inner = clamp(+b.starInner || 0.5, 0.2, 0.9);
      pts = [];
      for (let k = 0; k < n * 2; k++) { const a = -H2 + (k / (n * 2)) * Math.PI * 2, r = k % 2 ? inner : 1; pts.push(r * Math.cos(a), r * Math.sin(a)); }
      pts = fitFrame(pts, F);
      // inner corners keep at least the 1 mm radius a 2 mm router bit cuts
      radii = []; for (let k = 0; k < n * 2; k++) radii.push(k % 2 ? Math.max(1, cr * 0.6) : cr);
    } else if (shape === 'heart') {
      pts = fitFrame(heartUnit(), F);
      radii = pts.map(() => 0);
      radii[0] = Math.max(0.5, cr * 0.6); // tip
      radii[heartCusp] = 1; // the notch between the lobes
    } else if (shape === 'shield') {
      const u = [0, 0, 1, 0, 1, 0.42];
      const right = [];
      for (let i = 1; i <= 16; i++) { const t = i / 16, q = 1 - t; right.push(q * q * 1 + 2 * q * t * 1 + t * t * 0.5, q * q * 0.42 + 2 * q * t * 0.86 + t * t * 1); }
      u.push(...right);
      for (let i = right.length - 4; i >= 0; i -= 2) u.push(1 - right[i], right[i + 1]);
      u.push(0, 0.42);
      pts = fitFrame(u, F, true);
      radii = pts.map(() => 0);
      radii[0] = radii[1] = cr; radii[18] = Math.max(0.5, cr * 0.5); // top corners, tip
    } else {
      // luggage tag: a rectangle with the corners on the keyring side cut at 45°
      const c = Math.min(fw, fh) * 0.24;
      pts = [fx + c, fy, fx + fw - c, fy, fx + fw, fy + c, fx + fw, fy + fh, fx, fy + fh, fx, fy + c];
      radii = pts.map(() => cr);
    }
    let p = fillet(pts, radii);
    if (polyArea(p) < 0) p = reversePoly(p);
    return { shape, poly: p, segs: polySegs(p) };
  }
  const r = shape === 'pill' ? Math.min(fw, fh) / 2 - 0.01 : shape === 'rounded' ? clamp(cr, 0, Math.min(fw, fh) / 2 - 0.01) : 0;
  if (r < 0.05) {
    const p = [fx, fy, fx + fw, fy, fx + fw, fy + fh, fx, fy + fh];
    return { shape: 'rect', poly: p, segs: polySegs(p) };
  }
  const p = [];
  const segs = [];
  const corners = [
    [fx + fw - r, fy + r, -H2],
    [fx + fw - r, fy + fh - r, 0],
    [fx + r, fy + fh - r, H2],
    [fx + r, fy + r, Math.PI],
  ];
  for (let k = 0; k < 4; k++) {
    const [cx, cy, a0] = corners[k];
    const a1 = a0 + H2;
    const sx = cx + r * Math.cos(a0), sy = cy + r * Math.sin(a0);
    const ex = cx + r * Math.cos(a1), ey = cy + r * Math.sin(a1);
    if (k === 0) segs.push({ t: 'L', x1: fx + r, y1: fy, x2: sx, y2: sy });
    segs.push({ t: 'A', x1: sx, y1: sy, x2: ex, y2: ey, cx, cy });
    const [ncx, ncy, na0] = corners[(k + 1) % 4];
    const nx = ncx + r * Math.cos(na0), ny = ncy + r * Math.sin(na0);
    if (k < 3 && Math.hypot(nx - ex, ny - ey) > 1e-6) segs.push({ t: 'L', x1: ex, y1: ey, x2: nx, y2: ny });
    arcPoints(p, cx, cy, r, a0, a1);
  }
  return { shape: shape === 'pill' ? 'pill' : 'rounded', poly: dedupe(p), segs };
}

// Scale unit points to fill the frame (stretching to its proportions).
function fitFrame(u, F, unitBox = false) {
  let x0 = 0, x1 = 1, y0 = 0, y1 = 1;
  if (!unitBox) {
    x0 = y0 = Infinity; x1 = y1 = -Infinity;
    for (let i = 0; i < u.length; i += 2) { x0 = Math.min(x0, u[i]); x1 = Math.max(x1, u[i]); y0 = Math.min(y0, u[i + 1]); y1 = Math.max(y1, u[i + 1]); }
  }
  const out = [];
  for (let i = 0; i < u.length; i += 2) out.push(F.x + ((u[i] - x0) / (x1 - x0)) * F.w, F.y + ((u[i + 1] - y0) / (y1 - y0)) * F.h);
  return out;
}

// Heart in a unit box: two overlapping round lobes and straight sides to the
// tip. Vertex 0 is the tip; heartCusp is the notch between the lobes.
let heartCusp = 0;
function heartUnit() {
  const R = 0.27, c2 = [0.73, 0.3], tip = [0.5, 1];
  const dx = tip[0] - c2[0], dy = tip[1] - c2[1], d = Math.hypot(dx, dy);
  const base = Math.atan2(dy, dx), ang = Math.acos(R / d);
  // of the two tangent points, the one on the outside of the heart
  const a1 = base + ang, a2 = base - ang;
  const at = Math.cos(a1) > Math.cos(a2) ? a1 : a2;
  const cuspA = Math.atan2(0.3 - Math.sqrt(R * R - 0.23 * 0.23) - c2[1], 0.5 - c2[0]);
  let end = cuspA;
  while (end > at) end -= Math.PI * 2;
  const right = [];
  const n = 48;
  for (let i = 0; i <= n; i++) { const a = at + ((end - at) * i) / n; right.push(c2[0] + R * Math.cos(a), c2[1] + R * Math.sin(a)); }
  const out = [tip[0], tip[1], ...right];
  heartCusp = out.length / 2 - 1;
  for (let i = right.length - 4; i >= 0; i -= 2) out.push(1 - right[i], right[i + 1]);
  return out;
}

// Round each vertex i by radii[i] mm (0 keeps it sharp). Works for convex and
// concave corners; a radius is cut down when the neighbouring edges are short.
function fillet(p, radii) {
  const n = p.length / 2, out = [];
  for (let i = 0; i < n; i++) {
    const px = p[i * 2], py = p[i * 2 + 1];
    const r0 = radii[i] || 0;
    if (r0 <= 0.01) { out.push(px, py); continue; }
    const a = (i + n - 1) % n, c = (i + 1) % n;
    let ux = p[a * 2] - px, uy = p[a * 2 + 1] - py, vx = p[c * 2] - px, vy = p[c * 2 + 1] - py;
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-6 || lv < 1e-6) { out.push(px, py); continue; }
    ux /= lu; uy /= lu; vx /= lv; vy /= lv;
    const th = Math.acos(clamp(ux * vx + uy * vy, -1, 1));
    if (th < 1e-3 || th > Math.PI - 1e-3) { out.push(px, py); continue; }
    let t = r0 / Math.tan(th / 2);
    t = Math.min(t, 0.45 * lu, 0.45 * lv);
    const r = t * Math.tan(th / 2);
    let bx = ux + vx, by = uy + vy;
    const lb = Math.hypot(bx, by); bx /= lb; by /= lb;
    const k = r / Math.sin(th / 2);
    const cx = px + bx * k, cy = py + by * k;
    const t1x = px + ux * t, t1y = py + uy * t, t2x = px + vx * t, t2y = py + vy * t;
    const s0 = Math.atan2(t1y - cy, t1x - cx);
    let ds = Math.atan2(t2y - cy, t2x - cx) - s0;
    while (ds > Math.PI) ds -= Math.PI * 2;
    while (ds < -Math.PI) ds += Math.PI * 2;
    const steps = Math.max(2, Math.ceil(Math.abs(ds) / (Math.PI / 24)));
    for (let k2 = 0; k2 <= steps; k2++) { const q = s0 + (ds * k2) / steps; out.push(cx + r * Math.cos(q), cy + r * Math.sin(q)); }
  }
  return dedupe(out);
}

// Join a round lug with a keyring hole to the shape, as one outline. The
// shapes are merged on a fine raster and traced back, with the inside corners
// where the lug meets the board rounded off.
function addTab(poly, key, W, H, F) {
  const [dx, dy] = key.dir;
  // the shape's furthest point in the keyring direction, centred along it
  // sample the edges every 0.25 mm so a flat side offers its middle
  const dense = [];
  for (let i = 0; i < poly.length; i += 2) {
    const j = (i + 2) % poly.length;
    const L = Math.hypot(poly[j] - poly[i], poly[j + 1] - poly[i + 1]), k = Math.max(1, Math.ceil(L / 0.25));
    for (let q = 0; q < k; q++) dense.push(poly[i] + ((poly[j] - poly[i]) * q) / k, poly[i + 1] + ((poly[j + 1] - poly[i + 1]) * q) / k);
  }
  let best = -Infinity;
  for (let i = 0; i < dense.length; i += 2) best = Math.max(best, dense[i] * dx + dense[i + 1] * dy);
  const cx0 = F.x + F.w / 2, cy0 = F.y + F.h / 2;
  let ex = 0, ey = 0, bestLat = Infinity;
  for (let i = 0; i < dense.length; i += 2) {
    const pr = dense[i] * dx + dense[i + 1] * dy;
    if (pr < best - 0.4) continue;
    const lat = Math.abs(-dy * (dense[i] - cx0) + dx * (dense[i + 1] - cy0));
    if (lat < bestLat) { bestLat = lat; ex = dense[i]; ey = dense[i + 1]; }
  }
  const R = key.R;
  const hx = clamp(ex + dx * key.off, R, W - R), hy = clamp(ey + dy * key.off, R, H - R);
  const res = Math.min(12, Math.sqrt(2.5e6 / (W * H)));
  // margin wide enough that rounding the joins never reaches the raster's border
  const pad = Math.ceil(2 * res) + 3;
  const gw = Math.ceil(W * res) + pad * 2, gh = Math.ceil(H * res) + pad * 2;
  const m = new Uint8Array(gw * gh);
  const o = pad / res;
  const shift = (pts) => pts.map((v) => v + o);
  fillPolygon(m, gw, gh, shift(poly), res);
  const disk = [];
  for (let k = 0; k < 72; k++) { const a = (k / 72) * Math.PI * 2; disk.push(hx + R * Math.cos(a), hy + R * Math.sin(a)); }
  fillPolygon(m, gw, gh, shift(disk), res);
  // neck from the lug back into the shape
  const nx = -dy, ny = dx, wN = R * 0.85;
  const bx = ex - dx * R, by = ey - dy * R;
  fillPolygon(m, gw, gh, shift([hx + nx * wN, hy + ny * wN, bx + nx * wN, by + ny * wN, bx - nx * wN, by - ny * wN, hx - nx * wN, hy - ny * wN]), res);
  const closed = close(m, gw, gh, 1.5 * res);
  // keep the outline inside the board
  const bx1 = pad + Math.floor(W * res), by1 = pad + Math.floor(H * res);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (x < pad || y < pad || x >= bx1 || y >= by1) closed[y * gw + x] = 0;
  const cont = traceContours(closed, gw, gh, { style: 'smooth', smoothIter: 3, eps: 0.3 });
  let top = null;
  for (const c of cont) if (c.depth === 1 && (!top || c.area > top.area)) top = c;
  if (!top) return null;
  let p = top.pts.map((v) => v / res - o);
  if (polyArea(p) < 0) p = reversePoly(p);
  return { poly: p, hole: { x: hx, y: hy } };
}

function dedupe(p) {
  const out = [];
  for (let i = 0; i < p.length; i += 2) {
    const n = out.length;
    if (n && Math.abs(out[n - 2] - p[i]) < 1e-6 && Math.abs(out[n - 1] - p[i + 1]) < 1e-6) continue;
    out.push(p[i], p[i + 1]);
  }
  if (out.length > 4 && Math.abs(out[0] - out[out.length - 2]) < 1e-6 && Math.abs(out[1] - out[out.length - 1]) < 1e-6) out.length -= 2;
  return out;
}

function reversePoly(p) {
  const out = [];
  for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i], p[i + 1]);
  return out;
}

function polySegs(p) {
  const segs = [];
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    segs.push({ t: 'L', x1: p[i * 2], y1: p[i * 2 + 1], x2: p[j * 2], y2: p[j * 2 + 1] });
  }
  return segs;
}

// Mounting holes and the keyring hole. Needs the inside-distance field so
// holes on irregular shapes can be placed where they fit.
// Returns { npth: [{x,y,d}], keyring: {x,y,d,pad,plated} | null }.
export function placeHoles(s, W, H, outline, base, gw, gh, res) {
  const b = s.board;
  const key = keyringSpec(s);
  let keyring = null;
  if (key) {
    let pos = outline.keyring || null;
    if (!pos) pos = findSpot(base.insideDist, gw, gh, res, key.d / 2 + key.wall, key.dir, outline.frame);
    if (pos) {
      const ring = key.plated ? clamp(key.wall - 0.6, 0.3, 1.2) : 0;
      keyring = { x: pos.x, y: pos.y, d: key.d, pad: key.d + ring * 2, plated: key.plated };
    }
  }
  const npth = [];
  if (b.holes === 'corners') {
    const d = clamp(+b.holeDiameter || 3.2, 0.5, 10);
    const F = outline.frame || { x: 0, y: 0, w: W, h: H };
    const inset = clamp(+b.holeInset || 4, d / 2 + 0.3, Math.min(F.w, F.h) / 2 - 0.5);
    const sh = outline.shape;
    let pts = [];
    if (outline.tabbed || !['rect', 'rounded', 'pill', 'circle', 'ellipse'].includes(sh)) {
      // irregular outline: push each hole as far into its corner as it fits
      for (const dir of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = findSpot(base.insideDist, gw, gh, res, inset, [dir[0] * Math.SQRT1_2, dir[1] * Math.SQRT1_2], F);
        if (p) pts.push(p);
      }
    } else if (sh === 'circle' || sh === 'ellipse') {
      const cx = F.x + F.w / 2, cy = F.y + F.h / 2;
      const rx = (sh === 'circle' ? Math.min(F.w, F.h) / 2 : F.w / 2) - inset, ry = (sh === 'circle' ? Math.min(F.w, F.h) / 2 : F.h / 2) - inset;
      if (rx > d && ry > d) pts = [45, 135, 225, 315].map((deg) => ({ x: cx + rx * Math.cos((deg * Math.PI) / 180), y: cy + ry * Math.sin((deg * Math.PI) / 180) }));
    } else if (inset * 2 + d <= Math.min(F.w, F.h)) {
      // a pill's round ends need the holes further in
      const ix = sh === 'pill' && F.w >= F.h ? Math.max(inset, F.h / 2 - (F.h / 2 - inset) * Math.SQRT1_2) : inset;
      const iy = sh === 'pill' && F.h > F.w ? Math.max(inset, F.w / 2 - (F.w / 2 - inset) * Math.SQRT1_2) : inset;
      pts = [{ x: F.x + ix, y: F.y + iy }, { x: F.x + F.w - ix, y: F.y + iy }, { x: F.x + F.w - ix, y: F.y + F.h - iy }, { x: F.x + ix, y: F.y + F.h - iy }];
    }
    for (const p of pts) {
      // never crowd the keyring or another hole
      if (keyring && Math.hypot(p.x - keyring.x, p.y - keyring.y) < keyring.pad / 2 + d / 2 + 2) continue;
      if (npth.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < d + 2)) continue;
      npth.push({ x: p.x, y: p.y, d });
    }
  }
  if (keyring && !keyring.plated) npth.push({ x: keyring.x, y: keyring.y, d: keyring.d });
  return { npth, keyring };
}

// The point inside the board furthest along `dir` with at least `need` mm to
// the edge, preferring points near the frame's centre line.
function findSpot(insideDist, gw, gh, res, need, dir, F) {
  const [dx, dy] = dir;
  const cx = F ? F.x + F.w / 2 : gw / res / 2, cy = F ? F.y + F.h / 2 : gh / res / 2;
  let best = null, bestS = Infinity;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (insideDist[y * gw + x] < need) continue;
      const px = (x + 0.5) / res, py = (y + 0.5) / res;
      const pr = (px - cx) * dx + (py - cy) * dy;
      const lat = Math.abs(-dy * (px - cx) + dx * (py - cy));
      const sc = -pr + 0.25 * lat;
      if (sc < bestS) { bestS = sc; best = { x: px, y: py }; }
    }
  }
  return best;
}

// insideDist: distance (mm) from each pixel to the board edge (negative outside).
// allowed: distance (mm) to the nearest keep-out (edge clearance, hole clearance).
export function boardInside(outline, gw, gh, res) {
  const n = gw * gh;
  const inside = new Uint8Array(n);
  const isRect = outline.shape === 'rect' && !outline.tabbed && outline.frame && outline.frame.x === 0 && outline.frame.y === 0
    && Math.abs(outline.frame.w * res - gw) < 1 && Math.abs(outline.frame.h * res - gh) < 1;
  if (isRect) inside.fill(1);
  else fillPolygon(inside, gw, gh, outline.poly, res);
  const d2 = isRect ? null : sqDistTo(inside, gw, gh, 0);
  const insideDist = new Float32Array(n);
  for (let y = 0; y < gh; y++) {
    const by = Math.min(y + 0.5, gh - y - 0.5);
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!inside[i]) { insideDist[i] = -1 / res; continue; }
      let dd = Math.min(by, x + 0.5, gw - x - 0.5);
      if (d2) dd = Math.min(dd, Math.sqrt(d2[i]) - 0.5);
      insideDist[i] = dd / res;
    }
  }
  return { inside, insideDist };
}

// holes: [{x, y, d, keep?}]; keep is the keep-out radius when it is not d/2.
export function boardFields(base, holes, gw, gh, res, edgeClear, holeClear) {
  const { inside, insideDist } = base;
  const n = gw * gh;
  const allowed = new Float32Array(n);
  for (let i = 0; i < n; i++) allowed[i] = inside[i] ? insideDist[i] - edgeClear : -1;
  for (const hl of holes) {
    const R = (hl.keep ?? hl.d / 2) + holeClear;
    const reach = R + 6;
    const x0 = Math.max(0, Math.floor((hl.x - reach) * res)), x1 = Math.min(gw - 1, Math.ceil((hl.x + reach) * res));
    const y0 = Math.max(0, Math.floor((hl.y - reach) * res)), y1 = Math.min(gh - 1, Math.ceil((hl.y + reach) * res));
    for (let y = y0; y <= y1; y++) {
      const py = (y + 0.5) / res - hl.y;
      for (let x = x0; x <= x1; x++) {
        const px = (x + 0.5) / res - hl.x;
        const dist = Math.sqrt(px * px + py * py) - R;
        const i = y * gw + x;
        if (dist < allowed[i]) allowed[i] = dist;
      }
    }
  }
  return { inside, insideDist, allowed };
}

// Areas the user marked to have no metal on either side, for an NFC tag or
// a radio antenna. Each zone is { shape: 'rect' | 'ellipse', x, y, w, h } in
// mm from the board's top left. Returns closed polygons.
export function zonePolys(zones) {
  const out = [];
  for (const z of zones || []) {
    const w = Math.max(0, +z.w || 0), h = Math.max(0, +z.h || 0);
    if (w < 0.5 || h < 0.5) continue;
    const x = +z.x || 0, y = +z.y || 0;
    if (z.shape === 'ellipse') {
      const n = 72, p = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        p[i * 2] = x + w / 2 + (w / 2) * Math.cos(a);
        p[i * 2 + 1] = y + h / 2 + (h / 2) * Math.sin(a);
      }
      out.push(p);
    } else out.push(new Float32Array([x, y, x + w, y, x + w, y + h, x, y + h]));
  }
  return out;
}

export function zoneMask(zones, gw, gh, res) {
  const m = new Uint8Array(gw * gh);
  let any = false;
  for (const z of zones || []) {
    const w = +z.w || 0, h = +z.h || 0;
    if (w < 0.5 || h < 0.5) continue;
    const cx = (+z.x + w / 2) * res, cy = (+z.y + h / 2) * res, rx = (w / 2) * res, ry = (h / 2) * res;
    const i0 = Math.max(0, Math.floor(cx - rx)), i1 = Math.min(gw - 1, Math.ceil(cx + rx));
    const j0 = Math.max(0, Math.floor(cy - ry)), j1 = Math.min(gh - 1, Math.ceil(cy + ry));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const u = (i + 0.5 - cx) / rx, v = (j + 0.5 - cy) / ry;
      if (z.shape === 'ellipse' ? u * u + v * v <= 1 : Math.abs(u) <= 1 && Math.abs(v) <= 1) { m[j * gw + i] = 1; any = true; }
    }
  }
  return any ? m : null;
}

