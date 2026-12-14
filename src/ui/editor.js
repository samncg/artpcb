// Edit modes drawn over the preview stage:
//   crop  — the whole image with the board's shape over it; drag to move the
//           crop, drag a corner or scroll to resize it. Writes image.zoom,
//           image.panX and image.panY, the same values the sliders set.
//   zones — the layer view with the areas that have no metal; drag to draw,
//           drag a zone to move it, drag its corner to resize, Delete removes.
import { el } from './controls.js';

const HANDLE = 10;
const MIN_ZONE = 2; // mm

export function createEditor({ stage, v2, store, ctx, setMode, getMode, onClose }) {
  const canvas = el('canvas', { class: 'editor-canvas', tabindex: '0' });
  const title = el('strong', { class: 'editor-title' });
  const hint = el('span', { class: 'editor-hint' });
  const info = el('span', { class: 'editor-info' });
  const shapeSeg = el('div', { class: 'seg seg-dark', role: 'radiogroup', 'aria-label': 'Area shape' });
  const shapes = {};
  for (const [v, t] of [['rect', 'rectangle'], ['ellipse', 'circle']]) {
    const b = el('button', { type: 'button', text: t, 'aria-pressed': 'false' });
    b.addEventListener('click', () => { tool = v; paintTool(); });
    shapes[v] = b;
    shapeSeg.append(b);
  }
  const removeBtn = el('button', { class: 'btn btn-ghost', type: 'button', text: 'remove area' });
  const resetBtn = el('button', { class: 'btn btn-ghost', type: 'button', text: 'reset' });
  const doneBtn = el('button', { class: 'btn btn-primary', type: 'button', text: 'done' });
  const bar = el('div', { class: 'editor-bar' },
    el('div', { class: 'editor-text' }, title, hint),
    el('div', { class: 'editor-actions' }, info, shapeSeg, removeBtn, resetBtn, doneBtn));
  const root = el('div', { class: 'editor', hidden: true, role: 'dialog', 'aria-label': 'Editor' }, canvas, bar);
  stage.append(root);
  const g = canvas.getContext('2d');

  let kind = null, prevMode = '3d', dpr = 1, cw = 0, ch = 0;
  let tool = 'rect', sel = -1, drag = null, zones = [];
  let src = null, srcKey = '';
  let view = null; // crop: image px -> screen

  const S = () => store.settings;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  /* ------------------------------------------------------------ open / close */

  function open(k) {
    if (!ctx.scene || (k === 'crop' && !ctx.image?.preview)) return;
    if (kind) close();
    kind = k;
    prevMode = getMode();
    root.hidden = false;
    stage.classList.add('editing');
    if (k === 'zones') {
      zones = (S().board.zones || []).map((z) => ({ ...z }));
      sel = -1;
      setMode('2d');
      if (v2.side !== 'top') v2.setSide('top');
      root.classList.add('see-through');
    } else {
      root.classList.remove('see-through');
    }
    title.textContent = k === 'crop' ? 'crop and position' : 'areas without metal';
    hint.textContent = k === 'crop'
      ? 'Drag the board to choose the part of the image it shows. Drag a corner or scroll to resize.'
      : 'Drag on the board to draw an area. Drag an area to move it, or its corner to resize. Delete removes it.';
    shapeSeg.hidden = k !== 'zones';
    resetBtn.textContent = k === 'crop' ? 'reset' : 'remove all';
    paintTool();
    resize();
    if (k === 'zones') requestAnimationFrame(() => { fitBoard(); draw(); });
    canvas.focus({ preventScroll: true });
  }

  // frame the board below the bar while drawing areas
  function fitBoard() {
    v2.fitInsets = { left: 24, right: 24, top: bar.offsetHeight + 36, bottom: 24 };
    v2.fit();
  }

  function close() {
    if (!kind) return;
    const was = kind;
    kind = null;
    drag = null;
    root.hidden = true;
    stage.classList.remove('editing');
    if (was === 'zones') { v2.fitInsets = null; v2.fit(); }
    if (was === 'zones' && prevMode !== '2d') setMode(prevMode);
    onClose?.(was);
  }

  doneBtn.addEventListener('click', close);
  resetBtn.addEventListener('click', () => {
    if (kind === 'crop') {
      const im = S().image;
      im.zoom = 1; im.panX = 0;
      store.set('image.panY', 0);
    } else {
      zones = []; sel = -1;
      commitZones();
    }
    draw();
  });
  removeBtn.addEventListener('click', () => removeSel());

  function paintTool() {
    for (const [v, b] of Object.entries(shapes)) {
      b.classList.toggle('on', v === tool);
      b.setAttribute('aria-pressed', v === tool ? 'true' : 'false');
    }
    removeBtn.hidden = kind !== 'zones' || sel < 0;
  }

  /* ------------------------------------------------------------ layout */

  function resize() {
    if (!kind) return;
    if (kind === 'zones' && !v2.userMoved && cw && (cw !== root.clientWidth || ch !== root.clientHeight)) requestAnimationFrame(() => { fitBoard(); draw(); });
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cw = root.clientWidth; ch = root.clientHeight;
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    canvas.style.width = `${cw}px`; canvas.style.height = `${ch}px`;
    draw();
  }
  new ResizeObserver(() => resize()).observe(root);

  // free space for the picture, clear of the bar
  function area() {
    const top = bar.offsetHeight + 28, side = 28, bottom = 28;
    return { x: side, y: top, w: Math.max(60, cw - side * 2), h: Math.max(60, ch - top - bottom) };
  }

  /* ------------------------------------------------------------ crop maths */

  function rotatedSource() {
    const im = S().image, pv = ctx.image.preview;
    const rot = ((((+im.rotate || 0) % 360) + 360) % 360);
    const key = `${rot}|${!!im.mirror}|${pv.width}x${pv.height}|${ctx.image.name}`;
    if (src && srcKey === key) return src;
    const swap = rot === 90 || rot === 270;
    const c = document.createElement('canvas');
    c.width = swap ? pv.height : pv.width;
    c.height = swap ? pv.width : pv.height;
    const cg = c.getContext('2d');
    cg.translate(c.width / 2, c.height / 2);
    cg.rotate((rot * Math.PI) / 180);
    if (im.mirror) cg.scale(-1, 1);
    cg.drawImage(pv, -pv.width / 2, -pv.height / 2);
    src = c; srcKey = key;
    return c;
  }

  // the crop window in rotated-image pixels, from the image settings
  function cropWindow() {
    const im = S().image, sc0 = ctx.scene;
    const s = rotatedSource();
    const rw = s.width, rh = s.height;
    const W = sc0.W, H = sc0.H;
    const base = im.fit === 'contain' ? Math.min(W / rw, H / rh) : Math.max(W / rw, H / rh);
    const sc = base * Math.max(0.1, +im.zoom || 1);
    const ww = W / sc, wh = H / sc;
    const cx = rw / 2 - ((+im.panX || 0) * Math.abs(rw - ww)) / 2;
    const cy = rh / 2 - ((+im.panY || 0) * Math.abs(rh - wh)) / 2;
    return { rw, rh, W, H, base, ww, wh, cx, cy };
  }

  // write a crop window back as zoom and pan
  function applyCrop(c, ww, cx, cy) {
    const im = S().image;
    const zoom = Math.min(8, Math.max(0.25, c.W / (ww * c.base)));
    const w2 = c.W / (c.base * zoom), h2 = c.H / (c.base * zoom);
    const ax = Math.abs(c.rw - w2) / 2, ay = Math.abs(c.rh - h2) / 2;
    const px = ax > 1e-6 ? Math.max(-1, Math.min(1, (c.rw / 2 - cx) / ax)) : 0;
    const py = ay > 1e-6 ? Math.max(-1, Math.min(1, (c.rh / 2 - cy) / ay)) : 0;
    im.zoom = Math.round(zoom * 1000) / 1000;
    im.panX = Math.round(px * 1000) / 1000;
    store.set('image.panY', Math.round(py * 1000) / 1000);
  }

  function cropView(c) {
    // fit the image, and the frame if it is larger, into the free area
    const a = area();
    const x0 = Math.min(0, c.cx - c.ww / 2), x1 = Math.max(c.rw, c.cx + c.ww / 2);
    const y0 = Math.min(0, c.cy - c.wh / 2), y1 = Math.max(c.rh, c.cy + c.wh / 2);
    const k = Math.min(a.w / (x1 - x0), a.h / (y1 - y0));
    return { k, ox: a.x + (a.w - (x1 - x0) * k) / 2 - x0 * k, oy: a.y + (a.h - (y1 - y0) * k) / 2 - y0 * k };
  }

  /* ------------------------------------------------------------ zones maths */

  const mmToPx = (x, y) => [x * v2.zoom + v2.panX, y * v2.zoom + v2.panY];
  const pxToMm = (x, y) => [(x - v2.panX) / v2.zoom, (y - v2.panY) / v2.zoom];

  function zoneAt(mx, my) {
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (mx >= z.x && mx <= z.x + z.w && my >= z.y && my <= z.y + z.h) {
        if (z.shape !== 'ellipse') return i;
        const u = (mx - z.x - z.w / 2) / (z.w / 2), v = (my - z.y - z.h / 2) / (z.h / 2);
        if (u * u + v * v <= 1) return i;
      }
    }
    return -1;
  }

  function cornerAt(px, py, x, y, w, h) {
    const cs = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
    for (let i = 0; i < 4; i++) if (Math.abs(px - cs[i][0]) <= HANDLE && Math.abs(py - cs[i][1]) <= HANDLE) return i;
    return -1;
  }

  function clampZone(z) {
    const W = ctx.scene.W, H = ctx.scene.H;
    z.w = Math.min(W, Math.max(MIN_ZONE, z.w)); z.h = Math.min(H, Math.max(MIN_ZONE, z.h));
    z.x = Math.min(W - z.w, Math.max(0, z.x)); z.y = Math.min(H - z.h, Math.max(0, z.y));
    for (const k of ['x', 'y', 'w', 'h']) z[k] = Math.round(z[k] * 10) / 10;
    return z;
  }

  function commitZones() {
    store.set('board.zones', zones.map((z) => ({ ...z })));
  }

  function removeSel() {
    if (sel < 0) return;
    zones.splice(sel, 1);
    sel = -1;
    commitZones();
    paintTool();
    draw();
  }

  /* ------------------------------------------------------------ pointer */

  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    if (!kind || e.button !== 0) return;
    const [px, py] = local(e);
    canvas.setPointerCapture(e.pointerId);
    if (kind === 'crop') {
      const c = cropWindow(), v = cropView(c);
      const fx = v.ox + (c.cx - c.ww / 2) * v.k, fy = v.oy + (c.cy - c.wh / 2) * v.k;
      const corner = cornerAt(px, py, fx, fy, c.ww * v.k, c.wh * v.k);
      if (corner >= 0) {
        // resize about the opposite corner
        const ax = corner % 2 ? c.cx - c.ww / 2 : c.cx + c.ww / 2;
        const ay = corner > 1 ? c.cy - c.wh / 2 : c.cy + c.wh / 2;
        drag = { type: 'resize', c, v, ax, ay, sx: corner % 2 ? 1 : -1, sy: corner > 1 ? 1 : -1 };
      } else drag = { type: 'move', c, v, px, py, cx: c.cx, cy: c.cy };
    } else {
      const [mx, my] = pxToMm(px, py);
      if (sel >= 0) {
        const z = zones[sel];
        const [x0, y0] = mmToPx(z.x, z.y);
        const corner = cornerAt(px, py, x0, y0, z.w * v2.zoom, z.h * v2.zoom);
        if (corner >= 0) {
          drag = { type: 'zresize', ax: corner % 2 ? z.x : z.x + z.w, ay: corner > 1 ? z.y : z.y + z.h };
          return;
        }
      }
      const hit = zoneAt(mx, my);
      if (hit >= 0) {
        sel = hit;
        const z = zones[hit];
        drag = { type: 'zmove', mx, my, x: z.x, y: z.y, moved: false };
      } else {
        sel = -1;
        drag = { type: 'draw', ax: mx, ay: my, made: false };
      }
      paintTool();
      draw();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const [px, py] = local(e);
    if (!drag) { hover(px, py); return; }
    if (kind === 'crop') {
      const { c, v } = drag;
      if (drag.type === 'move') {
        applyCrop(c, c.ww, drag.cx + (px - drag.px) / v.k, drag.cy + (py - drag.py) / v.k);
      } else {
        const ix = (px - v.ox) / v.k, iy = (py - v.oy) / v.k;
        const asp = c.ww / c.wh;
        let ww = Math.max(Math.abs(ix - drag.ax), Math.abs(iy - drag.ay) * asp, 8 / v.k);
        const wh = ww / asp;
        applyCrop(c, ww, drag.ax + (drag.sx * ww) / 2, drag.ay + (drag.sy * wh) / 2);
      }
      draw();
      return;
    }
    const [mx, my] = pxToMm(px, py);
    if (drag.type === 'draw') {
      let w = Math.abs(mx - drag.ax), h = Math.abs(my - drag.ay);
      if (e.shiftKey || tool === 'ellipse') { const m = Math.max(w, h); if (e.shiftKey) { w = m; h = m; } }
      if (!drag.made && Math.max(w, h) * v2.zoom < 6) return;
      const z = { shape: tool, x: mx < drag.ax ? drag.ax - w : drag.ax, y: my < drag.ay ? drag.ay - h : drag.ay, w, h };
      if (!drag.made) { zones.push(z); sel = zones.length - 1; drag.made = true; paintTool(); }
      else zones[sel] = z;
    } else if (drag.type === 'zmove') {
      const z = zones[sel];
      z.x = drag.x + mx - drag.mx; z.y = drag.y + my - drag.my;
      drag.moved = true;
      clampZone(z);
    } else if (drag.type === 'zresize') {
      const z = zones[sel];
      let w = Math.abs(mx - drag.ax), h = Math.abs(my - drag.ay);
      if (e.shiftKey) { const m = Math.max(w, h); w = m; h = m; }
      Object.assign(z, { x: mx < drag.ax ? drag.ax - w : drag.ax, y: my < drag.ay ? drag.ay - h : drag.ay, w, h });
    }
    draw();
  });

  const end = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (kind === 'zones') {
      if (d.type === 'draw' && d.made) clampZone(zones[sel]);
      if (d.type === 'zresize') clampZone(zones[sel]);
      if ((d.type === 'draw' && d.made) || d.type === 'zresize' || (d.type === 'zmove' && d.moved)) commitZones();
      paintTool();
    }
    draw();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  function hover(px, py) {
    let cur = 'crosshair';
    if (kind === 'crop') {
      const c = cropWindow(), v = cropView(c);
      const fx = v.ox + (c.cx - c.ww / 2) * v.k, fy = v.oy + (c.cy - c.wh / 2) * v.k;
      const corner = cornerAt(px, py, fx, fy, c.ww * v.k, c.wh * v.k);
      cur = corner < 0 ? 'move' : corner === 0 || corner === 3 ? 'nwse-resize' : 'nesw-resize';
    } else if (kind === 'zones') {
      const [mx, my] = pxToMm(px, py);
      if (sel >= 0) {
        const z = zones[sel];
        const [x0, y0] = mmToPx(z.x, z.y);
        const corner = cornerAt(px, py, x0, y0, z.w * v2.zoom, z.h * v2.zoom);
        if (corner >= 0) { canvas.style.cursor = corner === 0 || corner === 3 ? 'nwse-resize' : 'nesw-resize'; return; }
      }
      if (zoneAt(mx, my) >= 0) cur = 'move';
    }
    canvas.style.cursor = cur;
  }

  canvas.addEventListener('wheel', (e) => {
    if (!kind) return;
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0015);
    if (kind === 'crop') {
      const c = cropWindow();
      applyCrop(c, c.ww / f, c.cx, c.cy);
    } else {
      const [px, py] = local(e);
      v2.zoomAt(px, py, f);
      v2.userMoved = true;
    }
    draw();
  }, { passive: false });

  canvas.addEventListener('keydown', (e) => {
    if (!kind) return;
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); close(); return; }
    if (kind === 'zones' && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); removeSel(); return; }
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (kind === 'crop') {
      const c = cropWindow();
      if (dx || dy) { e.preventDefault(); applyCrop(c, c.ww, c.cx + (dx * step * c.ww) / 100, c.cy + (dy * step * c.wh) / 100); }
      else if (e.key === '+' || e.key === '=') applyCrop(c, c.ww / 1.05, c.cx, c.cy);
      else if (e.key === '-') applyCrop(c, c.ww * 1.05, c.cx, c.cy);
      draw();
    } else if (sel >= 0 && (dx || dy)) {
      e.preventDefault();
      const z = zones[sel];
      z.x += dx * step * 0.5; z.y += dy * step * 0.5;
      clampZone(z);
      commitZones();
      draw();
    }
  });

  /* ------------------------------------------------------------ drawing */

  let pending = false;
  function draw() {
    if (!kind || pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; render(); });
  }

  function render() {
    if (!kind || !ctx.scene) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (kind === 'crop') renderCrop(); else renderZones();
  }

  function outlinePath(map) {
    const p = ctx.scene.outline.poly, path = new Path2D();
    for (let i = 0; i < p.length; i += 2) {
      const [x, y] = map(p[i], p[i + 1]);
      if (i) path.lineTo(x, y); else path.moveTo(x, y);
    }
    path.closePath();
    return path;
  }

  function renderCrop() {
    const fg = css('--fg'), bg = css('--bg');
    g.fillStyle = css('--stage') || bg;
    g.fillRect(0, 0, cw, ch);
    const c = cropWindow(), v = cropView(c), s = rotatedSource();
    const k = v.k * (c.rw / s.width);
    g.imageSmoothingQuality = 'high';
    g.drawImage(s, v.ox, v.oy, s.width * k, s.height * k);
    // the board's outline sits over the crop window
    const fx = v.ox + (c.cx - c.ww / 2) * v.k, fy = v.oy + (c.cy - c.wh / 2) * v.k;
    const fw = c.ww * v.k, fh = c.wh * v.k;
    const board = outlinePath((x, y) => [fx + (x / c.W) * fw, fy + (y / c.H) * fh]);
    const veil = new Path2D();
    veil.rect(0, 0, cw, ch);
    veil.addPath(board);
    g.fillStyle = `rgb(${css('--bg-rgb')} / 0.72)`;
    g.fill(veil, 'evenodd');
    g.lineWidth = 1.5;
    g.strokeStyle = fg;
    g.stroke(board);
    g.setLineDash([4, 4]);
    g.lineWidth = 1;
    g.strokeStyle = `rgb(${css('--fg-rgb')} / 0.5)`;
    g.strokeRect(fx + 0.5, fy + 0.5, fw, fh);
    g.setLineDash([]);
    g.fillStyle = fg;
    for (const [x, y] of [[fx, fy], [fx + fw, fy], [fx, fy + fh], [fx + fw, fy + fh]]) g.fillRect(x - 5, y - 5, 10, 10);
    const im = S().image;
    info.textContent = `${(+im.zoom).toFixed(2)}×`;
  }

  let hatch = null, hatchInk = '';
  function hatchPattern(ink) {
    if (hatch && hatchInk === ink) return hatch;
    const t = document.createElement('canvas');
    t.width = t.height = 8;
    const tg = t.getContext('2d');
    tg.strokeStyle = ink; tg.lineWidth = 1;
    tg.beginPath(); tg.moveTo(0, 8); tg.lineTo(8, 0); tg.moveTo(-2, 2); tg.lineTo(2, -2); tg.moveTo(6, 10); tg.lineTo(10, 6); tg.stroke();
    hatch = g.createPattern(t, 'repeat'); hatchInk = ink;
    return hatch;
  }

  function renderZones() {
    const fg = css('--fg'), bg = css('--bg');
    const ink = `rgb(${css('--fg-rgb')} / 0.75)`;
    const board = outlinePath(mmToPx);
    g.save();
    g.clip(board);
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const [x, y] = mmToPx(z.x, z.y), w = z.w * v2.zoom, h = z.h * v2.zoom;
      const p = new Path2D();
      if (z.shape === 'ellipse') p.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else p.rect(x, y, w, h);
      g.fillStyle = `rgb(${css('--bg-rgb')} / 0.55)`;
      g.fill(p);
      g.fillStyle = hatchPattern(ink);
      g.fill(p);
      g.lineWidth = i === sel ? 2 : 1.25;
      g.setLineDash(i === sel ? [] : [5, 4]);
      g.strokeStyle = fg;
      g.stroke(p);
      g.setLineDash([]);
    }
    g.restore();
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const [x, y] = mmToPx(z.x, z.y), w = z.w * v2.zoom, h = z.h * v2.zoom;
      if (i === sel) {
        g.strokeStyle = `rgb(${css('--fg-rgb')} / 0.45)`;
        g.setLineDash([3, 3]);
        g.strokeRect(x + 0.5, y + 0.5, w, h);
        g.setLineDash([]);
        g.fillStyle = fg;
        for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) g.fillRect(cx - 5, cy - 5, 10, 10);
      }
      // size label inside, when it fits
      const label = `${z.w.toFixed(1)} × ${z.h.toFixed(1)}`;
      g.font = `11px ${css('--mono')}`;
      const tw = g.measureText(label).width;
      if (tw + 12 < w && h > 22) {
        g.fillStyle = bg;
        g.fillRect(x + w / 2 - tw / 2 - 4, y + h / 2 - 9, tw + 8, 18);
        g.fillStyle = fg;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(label, x + w / 2, y + h / 2 + 0.5);
      }
    }
    if (sel >= 0) {
      const z = zones[sel];
      info.textContent = `${z.shape === 'ellipse' ? 'circle' : 'rectangle'} ${z.w.toFixed(1)} × ${z.h.toFixed(1)} mm at ${z.x.toFixed(1)}, ${z.y.toFixed(1)}`;
    } else info.textContent = zones.length ? `${zones.length} ${zones.length === 1 ? 'area' : 'areas'}` : '';
  }

  return {
    open, close,
    get kind() { return kind; },
    refresh() { src = kind === 'crop' ? src : src; draw(); },
    resetSource() { src = null; },
  };
}
