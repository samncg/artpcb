// Small geometry helpers: polygon rasterising, point-in-polygon, hole bridging, RNG.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Even-odd scanline fill of a flat [x,y,...] polygon given in mm.
export function fillPolygon(mask, w, h, poly, res, value = 1) {
  const n = poly.length / 2;
  const xs = [];
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) { minY = Math.min(minY, poly[i * 2 + 1]); maxY = Math.max(maxY, poly[i * 2 + 1]); }
  const y0 = Math.max(0, Math.floor(minY * res - 0.5)), y1 = Math.min(h - 1, Math.ceil(maxY * res));
  for (let y = y0; y <= y1; y++) {
    const yc = (y + 0.5) / res;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = poly[i * 2 + 1], yj = poly[j * 2 + 1];
      if (yi > yc !== yj > yc) {
        const xi = poly[i * 2], xj = poly[j * 2];
        xs.push(xi + ((yc - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] * res - 0.5));
      const xb = Math.min(w - 1, Math.floor(xs[k + 1] * res - 0.5));
      for (let x = xa; x <= xb; x++) mask[y * w + x] = value;
    }
  }
}

export function pointInPoly(px, py, poly) {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2], yi = poly[i * 2 + 1], xj = poly[j * 2], yj = poly[j * 2 + 1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polyArea(p) {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) a += p[j * 2] * p[i * 2 + 1] - p[i * 2] * p[j * 2 + 1];
  return a / 2;
}

// Turn nested contours (from traceContours) into hole-free polygons using
// zero-width cut-ins, so a region can be drawn with a single polarity.
export function bridgeContours(contours) {
  const outers = contours.filter((c) => c.depth % 2 === 1).map((c) => ({ ...c, holes: [] }));
  const holes = contours.filter((c) => c.depth % 2 === 0);
  for (const hl of holes) {
    const px = hl.pts[0], py = hl.pts[1];
    let best = null;
    for (const o of outers) {
      if (o.depth !== hl.depth - 1) continue;
      if (pointInPoly(px, py, o.pts)) { best = o; break; }
    }
    if (best) best.holes.push(hl);
  }
  const out = [];
  for (const o of outers) {
    let poly = Array.from(o.pts);
    const hs = o.holes
      .map((hl) => {
        let mi = 0;
        for (let i = 2; i < hl.pts.length; i += 2) if (hl.pts[i] > hl.pts[mi]) mi = i;
        return { pts: hl.pts, mi };
      })
      .sort((a, b) => b.pts[b.mi] - a.pts[a.mi]);
    for (const hl of hs) {
      const mx = hl.pts[hl.mi], my = hl.pts[hl.mi + 1];
      let bi = 0, bd = Infinity;
      for (let i = 0; i < poly.length; i += 2) {
        const dx = poly[i] - mx, dy = poly[i + 1] - my;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; bi = i; }
      }
      // splice: ... P[bi], H[mi..], H[..mi], H[mi], P[bi], ...
      const hp = hl.pts, hn = hp.length;
      const seq = [];
      for (let k = 0; k <= hn; k += 2) {
        const idx = (hl.mi + k) % hn;
        seq.push(hp[idx], hp[idx + 1]);
      }
      seq.push(poly[bi], poly[bi + 1]);
      poly = poly.slice(0, bi + 2).concat(seq, poly.slice(bi + 2));
    }
    out.push(poly);
  }
  return out;
}
