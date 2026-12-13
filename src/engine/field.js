// Grayscale field helpers. A field is a Float32Array in [0,1], 0 = dark, 1 = light.

export function grayFromRGBA(data, w, h, channel = 'luma', transparentAs = 'light') {
  const n = w * h;
  const G = new Float32Array(n);
  const A = new Uint8Array(n);
  const bg = transparentAs === 'dark' ? 0 : 1;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = data[p] / 255, g = data[p + 1] / 255, b = data[p + 2] / 255;
    const a = data[p + 3] / 255;
    let v;
    switch (channel) {
      case 'red': v = r; break;
      case 'green': v = g; break;
      case 'blue': v = b; break;
      case 'saturation': {
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        v = 1 - (mx <= 0 ? 0 : (mx - mn) / mx);
        break;
      }
      default: v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    G[i] = v * a + bg * (1 - a);
    A[i] = data[p + 3];
  }
  return { G, A };
}

export function autoLevels(G, lo = 0.004, hi = 0.996) {
  const bins = 1024;
  const hist = new Uint32Array(bins);
  const n = G.length;
  for (let i = 0; i < n; i++) hist[Math.min(bins - 1, (G[i] * bins) | 0)]++;
  let acc = 0, a = 0, b = bins - 1;
  const loN = n * lo, hiN = n * hi;
  for (let i = 0; i < bins; i++) { acc += hist[i]; if (acc >= loN) { a = i; break; } }
  acc = 0;
  for (let i = 0; i < bins; i++) { acc += hist[i]; if (acc >= hiN) { b = i; break; } }
  const vlo = a / bins, vhi = (b + 1) / bins;
  if (vhi - vlo < 0.02) return;
  const s = 1 / (vhi - vlo);
  for (let i = 0; i < n; i++) {
    const v = (G[i] - vlo) * s;
    G[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
}

export function adjustTone(G, { brightness = 0, contrast = 0, gamma = 1, invert = false } = {}) {
  const LUT_N = 4096;
  const lut = new Float32Array(LUT_N + 1);
  const c = contrast >= 0 ? 1 + contrast * 3 : 1 + contrast;
  const ig = 1 / Math.max(0.05, gamma);
  for (let i = 0; i <= LUT_N; i++) {
    let v = i / LUT_N;
    v = (v - 0.5) * c + 0.5 + brightness;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    v = Math.pow(v, ig);
    if (invert) v = 1 - v;
    lut[i] = v;
  }
  for (let i = 0; i < G.length; i++) {
    const f = G[i] * LUT_N;
    const k = f | 0;
    const t = f - k;
    G[i] = k >= LUT_N ? lut[LUT_N] : lut[k] * (1 - t) + lut[k + 1] * t;
  }
}

function boxesForGauss(sigma, n = 3) {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes;
}

function boxH(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  const wm = w - 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + (k < 0 ? 0 : k > wm ? wm : k)];
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * inv;
      const add = x + r + 1, sub = x - r;
      acc += src[row + (add > wm ? wm : add)] - src[row + (sub < 0 ? 0 : sub)];
    }
  }
}

function boxV(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  const hm = h - 1;
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[(k < 0 ? 0 : k > hm ? hm : k) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * inv;
      const add = y + r + 1, sub = y - r;
      acc += src[(add > hm ? hm : add) * w + x] - src[(sub < 0 ? 0 : sub) * w + x];
    }
  }
}

// Gaussian blur approximation (three box passes). Returns a new array.
export function gaussianBlur(G, w, h, sigma) {
  const out = new Float32Array(G);
  if (!(sigma > 0.35)) return out;
  const tmp = new Float32Array(G.length);
  for (const size of boxesForGauss(sigma)) {
    const r = (size - 1) >> 1;
    if (r < 1) continue;
    boxH(out, tmp, w, h, r);
    boxV(tmp, out, w, h, r);
  }
  return out;
}

export function sharpen(G, w, h, amount, sigma) {
  if (!(amount > 0)) return;
  const B = gaussianBlur(G, w, h, sigma);
  for (let i = 0; i < G.length; i++) {
    const v = G[i] + amount * (G[i] - B[i]);
    G[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
}

// Local contrast: contrast-limited adaptive histogram equalisation (CLAHE).
// The field is split into areas about `areaPx` across; each area gets its own
// tone curve from its clipped histogram, and pixels blend the curves of the
// four nearest area centres so there are no seams. `amount` (0..1) sets the
// clip limit: near 0 the curves stay close to identity, at 1 the steepest
// part of a curve is about 7x, which is where noise starts to show.
export function localContrast(G, w, h, amount, areaPx) {
  if (!(amount > 0) || w < 2 || h < 2) return;
  const BINS = 256;
  const nx = Math.max(1, Math.round(w / areaPx)), ny = Math.max(1, Math.round(h / areaPx));
  const tw = w / nx, th = h / ny;
  const clip = 6 * amount * amount;
  // per-area cumulative curve sampled at bin edges: E[0] = 0 .. E[BINS] = 1
  const curves = new Float32Array(nx * ny * (BINS + 1));
  const hist = new Float64Array(BINS);
  for (let j = 0; j < ny; j++) {
    const y0 = Math.round(j * th), y1 = Math.round((j + 1) * th);
    for (let i = 0; i < nx; i++) {
      const x0 = Math.round(i * tw), x1 = Math.round((i + 1) * tw);
      hist.fill(0);
      for (let y = y0; y < y1; y++) {
        const row = y * w;
        for (let x = x0; x < x1; x++) {
          const v = G[row + x];
          hist[v >= 1 ? BINS - 1 : v <= 0 ? 0 : (v * BINS) | 0]++;
        }
      }
      const count = (x1 - x0) * (y1 - y0);
      const limit = (clip * count) / BINS;
      let excess = 0;
      for (let b = 0; b < BINS; b++) {
        if (hist[b] > limit) { excess += hist[b] - limit; hist[b] = limit; }
      }
      const share = excess / BINS;
      const base = (j * nx + i) * (BINS + 1);
      let acc = 0;
      curves[base] = 0;
      for (let b = 0; b < BINS; b++) {
        acc += hist[b] + share;
        curves[base + b + 1] = acc / count;
      }
    }
  }
  const map = (base, k, t) => curves[base + k] + t * (curves[base + k + 1] - curves[base + k]);
  const stride = BINS + 1;
  for (let y = 0; y < h; y++) {
    let fy = (y + 0.5) / th - 0.5;
    if (fy < 0) fy = 0; else if (fy > ny - 1) fy = ny - 1;
    const j0 = fy | 0, j1 = j0 + 1 < ny ? j0 + 1 : j0, ay = fy - j0;
    for (let x = 0; x < w; x++) {
      let fx = (x + 0.5) / tw - 0.5;
      if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
      const i0 = fx | 0, i1 = i0 + 1 < nx ? i0 + 1 : i0, ax = fx - i0;
      const p = y * w + x;
      let f = G[p] * BINS;
      if (f < 0) f = 0; else if (f > BINS) f = BINS;
      let k = f | 0;
      if (k >= BINS) k = BINS - 1;
      const t = f - k;
      const a = map((j0 * nx + i0) * stride, k, t), b = map((j0 * nx + i1) * stride, k, t);
      const c = map((j1 * nx + i0) * stride, k, t), d = map((j1 * nx + i1) * stride, k, t);
      G[p] = (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
    }
  }
}

export function histogram(G, bins = 128) {
  const h = new Float32Array(bins);
  for (let i = 0; i < G.length; i++) h[Math.min(bins - 1, (G[i] * bins) | 0)]++;
  let mx = 0;
  for (let i = 0; i < bins; i++) mx = Math.max(mx, h[i]);
  if (mx > 0) for (let i = 0; i < bins; i++) h[i] /= mx;
  return h;
}

export function quantiles(G, qs) {
  const bins = 2048;
  const hist = new Uint32Array(bins);
  for (let i = 0; i < G.length; i++) hist[Math.min(bins - 1, (G[i] * bins) | 0)]++;
  const out = [];
  let acc = 0, bi = 0;
  for (const q of qs) {
    const target = q * G.length;
    while (bi < bins && acc + hist[bi] < target) { acc += hist[bi]; bi++; }
    out.push(Math.min(1, (bi + 0.5) / bins));
  }
  return out;
}

// Bilinear sample at pixel coordinates (pixel centers at i+0.5).
export function sampleBilinear(G, w, h, px, py) {
  let x = px - 0.5, y = py - 0.5;
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
  if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = x | 0, y0 = y | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = x - x0, ty = y - y0;
  const a = G[y0 * w + x0], b = G[y0 * w + x1], c = G[y1 * w + x0], d = G[y1 * w + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}
