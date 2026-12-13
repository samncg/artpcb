// Generation worker: image raster -> board scene -> PBR textures.
import { generate } from './engine/pipeline.js';
import { boardFrame } from './engine/board.js';
import { composeTextures } from './engine/compose.js';

let image = null; // { bitmap, w, h, hasAlpha }
let texCache = null; // rasterised layer masks for compose-only updates

const FONTS = {
  sans: '"Helvetica Neue", Arial, "Segoe UI", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"Cascadia Mono", Consolas, "Courier New", monospace',
};

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'image') {
      const bmp = msg.bitmap;
      image = { bitmap: bmp, w: bmp.width, h: bmp.height, hasAlpha: detectAlpha(bmp) };
      self.postMessage({ type: 'image-ready', w: image.w, h: image.h, hasAlpha: image.hasAlpha });
    } else if (msg.type === 'generate') {
      if (!image) return;
      runGenerate(msg);
    } else if (msg.type === 'compose') {
      if (!texCache) return;
      const textures = composeBoth(msg.settings.finish);
      postTextures(msg.id, textures);
    } else if (msg.type === 'silkpng') {
      if (!image) throw new Error('No image loaded');
      self.postMessage({ type: 'silkpng', id: msg.id, ...(await silkColourPNG(msg)) });
    }
  } catch (err) {
    console.error(err);
    self.postMessage({ type: 'error', id: msg.id, message: String(err && err.message ? err.message : err) });
  }
};

function detectAlpha(bmp) {
  const w = Math.min(256, bmp.width), h = Math.min(256, bmp.height);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let transparent = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) transparent++;
  return transparent > (w * h) / 200;
}

function runGenerate(msg) {
  const s = msg.settings;
  const { W, H } = boardFrame(s, image.w, image.h);
  let res = Math.max(4, Math.min(24, +s.output.detail || 10));
  const maxPx = 4.5e6;
  if (W * H * res * res > maxPx) res = Math.sqrt(maxPx / (W * H));
  const gw = Math.max(8, Math.round(W * res)), gh = Math.max(8, Math.round(H * res));
  const rgba = rasterImage(s, gw, gh);
  const textMask = rasterText(s, gw, gh, res, W, H);
  const scene = generate({ s, rgba, gw, gh, res, W, H, hasAlpha: image.hasAlpha, textMask });
  scene.res = res;
  scene.settings = s;
  // image colours over the board, for silkscreen in the 2D view and SVG
  const cs = Math.min(1, 2048 / Math.max(gw, gh));
  scene.colorMap = imageCanvas(s, Math.max(1, Math.round(gw * cs)), Math.max(1, Math.round(gh * cs)), true).transferToImageBitmap();
  self.postMessage({ type: 'scene', id: msg.id, scene }, [scene.colorMap]);
  if (msg.textures !== false) {
    rasterLayers(scene, s);
    postTextures(msg.id, composeBoth(s.finish));
  }
}

function postTextures(id, t) {
  const transfer = [];
  for (const side of [t.top, t.bottom]) transfer.push(side.albedo.buffer, side.pbr.buffer, side.normal.buffer);
  self.postMessage({ type: 'textures', id, textures: t }, transfer);
}

function rasterImage(s, gw, gh) {
  return imageCanvas(s, gw, gh, false).getContext('2d').getImageData(0, 0, gw, gh).data;
}

// The image placed on a gw x gh canvas covering the board. With `opaque`,
// transparent parts show as light or dark, per the image settings; used for
// the silkscreen colours.
function imageCanvas(s, gw, gh, opaque) {
  const im = s.image;
  const c = new OffscreenCanvas(gw, gh);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (opaque) {
    ctx.fillStyle = im.transparent === 'dark' ? '#000' : '#fff';
    ctx.fillRect(0, 0, gw, gh);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const rot = (((+im.rotate || 0) % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const iw = image.w, ih = image.h;
  const rw = swap ? ih : iw, rh = swap ? iw : ih;
  const base = im.fit === 'contain' ? Math.min(gw / rw, gh / rh) : Math.max(gw / rw, gh / rh);
  const sc = base * Math.max(0.1, +im.zoom || 1);
  const dw = rw * sc, dh = rh * sc;
  const offX = ((+im.panX || 0) * Math.abs(dw - gw)) / 2;
  const offY = ((+im.panY || 0) * Math.abs(dh - gh)) / 2;
  ctx.translate(gw / 2 + offX, gh / 2 + offY);
  ctx.rotate((rot * Math.PI) / 180);
  if (im.mirror) ctx.scale(-1, 1);
  ctx.drawImage(image.bitmap, (-iw * sc) / 2, (-ih * sc) / 2, iw * sc, ih * sc);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

// Front silkscreen in the image's colours, transparent where nothing prints,
// at `ppmm` pixels per mm: the artwork for a full-colour silkscreen order.
async function silkColourPNG({ ops, W, H, settings, ppmm }) {
  let k = ppmm;
  const maxPx = 40e6;
  if (W * H * k * k > maxPx) k = Math.sqrt(maxPx / (W * H));
  const cw = Math.max(1, Math.round(W * k)), ch = Math.max(1, Math.round(H * k));
  const out = imageCanvas(settings, cw, ch, true);
  const m = new OffscreenCanvas(cw, ch);
  const g = m.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0);
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  drawOps(g, ops);
  const oc = out.getContext('2d');
  oc.globalCompositeOperation = 'destination-in';
  oc.drawImage(m, 0, 0);
  const blob = await out.convertToBlob({ type: 'image/png' });
  return { blob, w: cw, h: ch, ppmm: cw / W };
}

function rasterText(s, gw, gh, res, W, H) {
  const o = s.overlay;
  const text = (o.text || '').trim();
  if (!text) return null;
  const c = new OffscreenCanvas(gw, gh);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const capH = Math.max(0.8, +o.textSize || 3);
  const px = (capH / 0.72) * res;
  ctx.font = `700 ${px}px ${FONTS[o.textFont] || FONTS.sans}`;
  ctx.fillStyle = '#fff';
  const lines = text.split('\n');
  const lh = px * 1.15;
  const holeRoom = s.board.holes === 'corners' && s.board.shape !== 'silhouette'
    ? (+s.board.holeInset || 4) + (+s.board.holeDiameter || 3.2) / 2 + 1 : 0;
  const frameRoom = o.frame !== 'none' ? (+o.frameInset || 0) + (+o.frameWidth || 0) + 0.8 : 0;
  const m = (Math.max(+s.board.edgeClearance + 1.6, frameRoom + +s.board.edgeClearance + 0.6)) * res;
  const pos = o.textPos || 'br';
  const vert = pos[0], horiz = pos[1];
  const sideRoom = (vert === 't' || vert === 'b') && horiz !== 'c' ? Math.max(m, holeRoom * res) : m;
  let x;
  if (horiz === 'l') { ctx.textAlign = 'left'; x = sideRoom; }
  else if (horiz === 'r') { ctx.textAlign = 'right'; x = gw - sideRoom; }
  else { ctx.textAlign = 'center'; x = gw / 2; }
  ctx.textBaseline = 'alphabetic';
  const block = lh * (lines.length - 1);
  let y;
  if (vert === 't') y = m + px * 0.72;
  else if (vert === 'b') y = gh - m - block;
  else y = gh / 2 + px * 0.36 - block / 2;
  lines.forEach((line, k) => ctx.fillText(line, x, y + k * lh));
  const d = ctx.getImageData(0, 0, gw, gh).data;
  const mask = new Uint8Array(gw * gh);
  for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  void W; void H;
  return mask;
}

/* ---- layer rasterisation for textures ---- */

let rc = null;
function rcanvas(w, h) {
  if (!rc || rc.width !== w || rc.height !== h) rc = new OffscreenCanvas(w, h);
  return rc.getContext('2d', { willReadFrequently: true });
}

function drawOps(ctx, ops) {
  for (const op of ops) {
    ctx.globalCompositeOperation = op.pol === 'C' ? 'destination-out' : 'source-over';
    ctx.beginPath();
    if (op.kind === 'regions') {
      for (const l of op.loops) {
        ctx.moveTo(l[0], l[1]);
        for (let i = 2; i < l.length; i += 2) ctx.lineTo(l[i], l[i + 1]);
        ctx.closePath();
      }
      ctx.fill('nonzero');
    } else if (op.kind === 'tracks') {
      ctx.lineWidth = op.w;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const p of op.paths) {
        ctx.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      }
      ctx.stroke();
    } else if (op.kind === 'flashes') {
      const r = op.d / 2, p = op.pts;
      if (op.shape === 'circle') {
        for (let i = 0; i < p.length; i += 2) {
          ctx.moveTo(p[i] + r, p[i + 1]);
          ctx.arc(p[i], p[i + 1], r, 0, Math.PI * 2);
        }
      } else {
        const a0 = ((op.rot || 0) * Math.PI) / 180;
        for (let i = 0; i < p.length; i += 2) {
          for (let k = 0; k < 4; k++) {
            const a = a0 + (k * Math.PI) / 2;
            const x = p[i] + r * Math.cos(a), y = p[i + 1] + r * Math.sin(a);
            if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          }
          ctx.closePath();
        }
      }
      ctx.fill('nonzero');
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}

function rasterMask(ops, tw, th, scale) {
  const ctx = rcanvas(tw, th);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, tw, th);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  drawOps(ctx, ops);
  const d = ctx.getImageData(0, 0, tw, th).data;
  const out = new Uint8Array(tw * th);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
}

function boardMask(scene, tw, th, scale) {
  const ctx = rcanvas(tw, th);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, tw, th);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#fff';
  const p = scene.outline.poly;
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  ctx.closePath();
  ctx.fill();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  for (const h of [...scene.pth, ...scene.npth]) {
    ctx.moveTo(h.x + h.d / 2, h.y);
    ctx.arc(h.x, h.y, h.d / 2, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  const d = ctx.getImageData(0, 0, tw, th).data;
  const out = new Uint8Array(tw * th);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
}

function rasterLayers(scene, s) {
  const { W, H } = scene;
  const long = Math.max(256, Math.min(8192, +s.output.texRes || 2048));
  const mk = (longSide) => {
    const scale = longSide / Math.max(W, H);
    return { scale, tw: Math.max(2, Math.round(W * scale)), th: Math.max(2, Math.round(H * scale)) };
  };
  const T = mk(long), B = mk(Math.max(1024, long / 2));
  const side = (L, d) => ({
    cu: rasterMask(L.copper, d.tw, d.th, d.scale),
    open: rasterMask(L.mask, d.tw, d.th, d.scale),
    silk: rasterMask(L.silk, d.tw, d.th, d.scale),
    board: boardMask(scene, d.tw, d.th, d.scale),
    ...d,
  });
  texCache = { top: side(scene.top, T), bottom: side(scene.bottom, B) };
  // silkscreen colours; only the front carries artwork
  texCache.top.color = imageCanvas(s, T.tw, T.th, true).getContext('2d').getImageData(0, 0, T.tw, T.th).data;
}

function composeBoth(finish) {
  const out = {};
  for (const k of ['top', 'bottom']) {
    const m = texCache[k];
    out[k] = composeTextures(m, m.tw, m.th, 1 / m.scale, finish);
  }
  return out;
}
