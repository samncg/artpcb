// Board outline, mounting holes and the keep-out distance fields.
import { fillPolygon, polyArea } from './geom.js';
import { sqDistTo } from './morph.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function boardFrame(s, imgW, imgH) {
  const b = s.board;
  const rot = ((s.image.rotate || 0) / 90) % 2 === 1;
  const aw = rot ? imgH : imgW, ah = rot ? imgW : imgH;
  const W = clamp(+b.width || 100, 10, 400);
  let H;
  if (b.shape === 'circle') H = W;
  else if (b.heightMode === 'auto') H = Math.round(((W * ah) / aw) * 10) / 10;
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

// Outline in board coordinates (mm, y down). `segs` keeps true arcs for the
// Gerber profile; `poly` is a dense polygon with positive (y-down) area.
export function buildOutline(s, W, H, silPoly) {
  const b = s.board;
  const H2 = Math.PI / 2;
  if (b.shape === 'silhouette' && silPoly && silPoly.length >= 6) {
    let p = Array.from(silPoly);
    if (polyArea(p) < 0) p = reversePoly(p);
    return { shape: 'silhouette', poly: p, segs: polySegs(p) };
  }
  if (b.shape === 'circle' || b.shape === 'ellipse') {
    const cx = W / 2, cy = H / 2, rx = W / 2, ry = H / 2;
    const p = [];
    const n = 240;
    for (let i = 0; i < n; i++) {
      const a = -H2 + (i / n) * Math.PI * 2;
      p.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
    }
    if (b.shape === 'circle') {
      const segs = [];
      for (let q = 0; q < 4; q++) {
        const a0 = -H2 + q * H2, a1 = a0 + H2;
        segs.push({ t: 'A', x1: cx + rx * Math.cos(a0), y1: cy + rx * Math.sin(a0), x2: cx + rx * Math.cos(a1), y2: cy + rx * Math.sin(a1), cx, cy });
      }
      return { shape: 'circle', poly: p, segs };
    }
    return { shape: 'ellipse', poly: p, segs: polySegs(p) };
  }
  const r = b.shape === 'rounded' ? clamp(+b.cornerRadius || 0, 0, Math.min(W, H) / 2 - 0.01) : 0;
  if (r < 0.05) {
    const p = [0, 0, W, 0, W, H, 0, H];
    return { shape: 'rect', poly: p, segs: polySegs(p) };
  }
  const p = [];
  const segs = [];
  const corners = [
    [W - r, r, -H2],
    [W - r, H - r, 0],
    [r, H - r, H2],
    [r, r, Math.PI],
  ];
  for (let k = 0; k < 4; k++) {
    const [cx, cy, a0] = corners[k];
    const a1 = a0 + H2;
    const sx = cx + r * Math.cos(a0), sy = cy + r * Math.sin(a0);
    const ex = cx + r * Math.cos(a1), ey = cy + r * Math.sin(a1);
    if (k === 0) segs.push({ t: 'L', x1: r, y1: 0, x2: sx, y2: sy });
    segs.push({ t: 'A', x1: sx, y1: sy, x2: ex, y2: ey, cx, cy });
    const [ncx, ncy, na0] = corners[(k + 1) % 4];
    const nx = ncx + r * Math.cos(na0), ny = ncy + r * Math.sin(na0);
    if (k < 3) segs.push({ t: 'L', x1: ex, y1: ey, x2: nx, y2: ny });
    arcPoints(p, cx, cy, r, a0, a1);
  }
  return { shape: 'rounded', poly: dedupe(p), segs };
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

export function mountingHoles(s, W, H, outline) {
  const b = s.board;
  if (b.holes !== 'corners' || outline.shape === 'silhouette') return [];
  const d = clamp(+b.holeDiameter || 3.2, 0.5, 10);
  const inset = clamp(+b.holeInset || 4, d / 2 + 0.3, Math.min(W, H) / 2 - 0.5);
  if (outline.shape === 'circle' || outline.shape === 'ellipse') {
    const cx = W / 2, cy = H / 2, rx = W / 2 - inset, ry = H / 2 - inset;
    if (rx <= d || ry <= d) return [];
    return [45, 135, 225, 315].map((deg) => {
      const a = (deg * Math.PI) / 180;
      return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), d };
    });
  }
  if (inset * 2 + d > Math.min(W, H)) return [];
  return [
    { x: inset, y: inset, d },
    { x: W - inset, y: inset, d },
    { x: W - inset, y: H - inset, d },
    { x: inset, y: H - inset, d },
  ];
}

// insideDist: distance (mm) from each pixel to the board edge (negative outside).
// allowed: distance (mm) to the nearest keep-out (edge clearance, hole clearance).
export function boardFields(outline, holes, gw, gh, res, edgeClear, holeClear) {
  const n = gw * gh;
  const inside = new Uint8Array(n);
  if (outline.shape === 'rect') inside.fill(1);
  else fillPolygon(inside, gw, gh, outline.poly, res);
  const d2 = outline.shape === 'rect' ? null : sqDistTo(inside, gw, gh, 0);
  const insideDist = new Float32Array(n);
  const allowed = new Float32Array(n);
  for (let y = 0; y < gh; y++) {
    const by = Math.min(y + 0.5, gh - y - 0.5);
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!inside[i]) { insideDist[i] = -1 / res; allowed[i] = -1; continue; }
      let dd = Math.min(by, x + 0.5, gw - x - 0.5);
      if (d2) dd = Math.min(dd, Math.sqrt(d2[i]) - 0.5);
      insideDist[i] = dd / res;
      allowed[i] = dd / res - edgeClear;
    }
  }
  for (const hl of holes) {
    const R = hl.d / 2 + holeClear;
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
