// Euclidean distance transform (Felzenszwalb & Huttenlocher) and binary morphology.

const INF = 1e20;

function dt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

// Squared distance (px^2) from each pixel center to the nearest pixel whose
// truthiness equals `target` (0 or 1).
export function sqDistTo(mask, w, h, target) {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (mask[i] ? 1 : 0) === target ? 0 : INF;
  const m = Math.max(w, h);
  const f = new Float64Array(m), d = new Float64Array(m);
  const v = new Int32Array(m), z = new Float64Array(m + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = out[y * w + x];
    dt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = out[row + x];
    dt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[row + x] = d[x];
  }
  return out;
}

// Erode: keep fg pixels farther than r from any bg pixel (outside the grid counts as bg).
export function erode(mask, w, h, r) {
  const d = sqDistTo(mask, w, h, 0);
  const out = new Uint8Array(w * h);
  const r2 = r * r;
  for (let y = 0; y < h; y++) {
    const by = Math.min(y + 1, h - y);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const b = Math.min(by, x + 1, w - x);
      if (d[i] > r2 && b > r) out[i] = 1;
    }
  }
  return out;
}

export function dilate(mask, w, h, r) {
  const d = sqDistTo(mask, w, h, 1);
  const out = new Uint8Array(w * h);
  const r2 = r * r;
  for (let i = 0; i < out.length; i++) if (d[i] <= r2) out[i] = 1;
  return out;
}

export const open = (m, w, h, r) => (r > 0.25 ? dilate(erode(m, w, h, r), w, h, r) : m);
export const close = (m, w, h, r) => (r > 0.25 ? erode(dilate(m, w, h, r), w, h, r) : m);

export function andMask(a, b) {
  for (let i = 0; i < a.length; i++) a[i] = a[i] && b[i] ? 1 : 0;
  return a;
}

export function anySet(m) {
  for (let i = 0; i < m.length; i++) if (m[i]) return true;
  return false;
}
