// A procedurally drawn starter image (mountain ridges at dusk) so the tool
// shows a board before anyone uploads anything.
import { mulberry32 } from './engine/geom.js';

function ridge(rng, n, rough) {
  const pts = new Float32Array(n);
  pts[0] = rng(); pts[n - 1] = rng();
  let step = n - 1, amp = 1;
  while (step > 1) {
    const half = step >> 1;
    for (let i = half; i < n - 1; i += step) {
      pts[i] = (pts[i - half] + pts[i + half]) / 2 + (rng() - 0.5) * amp;
    }
    step = half;
    amp *= rough;
  }
  return pts;
}

export async function makeSample() {
  const w = 1500, h = 1000;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const rng = mulberry32(11);

  const sky = g.createLinearGradient(0, 0, 0, h * 0.72);
  sky.addColorStop(0, '#161d30');
  sky.addColorStop(0.5, '#4a5874');
  sky.addColorStop(0.85, '#9a9aa0');
  sky.addColorStop(1, '#c4b9a6');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  const sx = w * 0.64, sy = h * 0.43, sr = h * 0.12;
  const glow = g.createRadialGradient(sx, sy, sr * 1.05, sx, sy, sr * 2.6);
  glow.addColorStop(0, 'rgba(240,222,190,0.75)');
  glow.addColorStop(1, 'rgba(240,222,190,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fffaf0';
  g.beginPath();
  g.arc(sx, sy, sr, 0, Math.PI * 2);
  g.fill();

  // a few birds
  g.strokeStyle = '#1b2232';
  g.lineWidth = 5;
  g.lineCap = 'round';
  for (const [bx, by, s] of [[0.22, 0.2, 1], [0.27, 0.16, 0.8], [0.31, 0.23, 0.7], [0.8, 0.14, 0.9]]) {
    const x = bx * w, y = by * h, k = 26 * s;
    g.beginPath();
    g.moveTo(x - k, y - k * 0.35);
    g.quadraticCurveTo(x - k * 0.4, y - k * 0.5, x, y);
    g.quadraticCurveTo(x + k * 0.4, y - k * 0.5, x + k, y - k * 0.35);
    g.stroke();
  }

  const layers = [
    { y: 0.56, amp: 0.2, rough: 0.56, col: '#8791a6' },
    { y: 0.64, amp: 0.18, rough: 0.55, col: '#5c667d' },
    { y: 0.73, amp: 0.14, rough: 0.52, col: '#363e52' },
    { y: 0.85, amp: 0.1, rough: 0.5, col: '#141924' },
  ];
  layers.forEach((L, li) => {
    const n = 257;
    const r = ridge(rng, n, L.rough);
    g.fillStyle = L.col;
    g.beginPath();
    g.moveTo(0, h);
    for (let i = 0; i < n; i++) g.lineTo((i / (n - 1)) * w, (L.y - r[i] * L.amp) * h);
    g.lineTo(w, h);
    g.closePath();
    g.fill();
    if (li === layers.length - 1) {
      // pine trees on the nearest ridge
      for (let k = 0; k < 34; k++) {
        const t = rng();
        const i = Math.floor(t * (n - 1));
        const x = (i / (n - 1)) * w, y = (L.y - r[i] * L.amp) * h + 6;
        const th = 40 + rng() * 70, tw = th * 0.34;
        g.beginPath();
        g.moveTo(x, y - th);
        g.lineTo(x + tw, y);
        g.lineTo(x - tw, y);
        g.closePath();
        g.fill();
      }
    }
    // haze between ridges
    const haze = g.createLinearGradient(0, (L.y - 0.02) * h, 0, (L.y + 0.12) * h);
    haze.addColorStop(0, 'rgba(225,220,210,0)');
    haze.addColorStop(1, `rgba(225,220,210,${li < 3 ? 0.12 : 0})`);
    g.fillStyle = haze;
    g.fillRect(0, 0, w, h);
  });

  const bitmap = await createImageBitmap(c);
  const t = document.createElement('canvas');
  t.width = 152; t.height = 152;
  const tg = t.getContext('2d');
  const sc = Math.max(152 / w, 152 / h);
  tg.drawImage(c, (152 - w * sc) / 2, (152 - h * sc) / 2, w * sc, h * sc);
  return { bitmap, w, h, name: 'Sample: dusk ridges', thumb: t.toDataURL('image/png'), hasAlpha: false };
}

export async function imageFromFile(file) {
  const maxSide = 3000;
  let bitmap = await createImageBitmap(file);
  if (Math.max(bitmap.width, bitmap.height) > maxSide) {
    const k = maxSide / Math.max(bitmap.width, bitmap.height);
    const w = Math.round(bitmap.width * k), h = Math.round(bitmap.height * k);
    const old = bitmap;
    bitmap = await createImageBitmap(old, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    old.close();
  }
  const t = document.createElement('canvas');
  t.width = 152; t.height = 152;
  const tg = t.getContext('2d');
  const sc = Math.max(152 / bitmap.width, 152 / bitmap.height);
  tg.drawImage(bitmap, (152 - bitmap.width * sc) / 2, (152 - bitmap.height * sc) / 2, bitmap.width * sc, bitmap.height * sc);
  return { bitmap, w: bitmap.width, h: bitmap.height, name: file.name || 'Pasted image', thumb: t.toDataURL('image/png') };
}
