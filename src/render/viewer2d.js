// Vector 2D view of the fabrication layers, drawn straight from the same ops
// that are written to the Gerber files.
import { MASKS, SURFACES, SILKS, FR4, rgbCss } from '../engine/materials.js';

function buildPath(op) {
  const p = new Path2D();
  if (op.kind === 'regions') {
    for (const l of op.loops) {
      p.moveTo(l[0], l[1]);
      for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]);
      p.closePath();
    }
    return { path: p, pol: op.pol };
  }
  if (op.kind === 'tracks') {
    for (const l of op.paths) {
      p.moveTo(l[0], l[1]);
      for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]);
    }
    return { path: p, pol: op.pol, stroke: true, w: op.w };
  }
  const r = op.d / 2, pts = op.pts;
  if (op.shape === 'circle') {
    for (let i = 0; i < pts.length; i += 2) {
      p.moveTo(pts[i] + r, pts[i + 1]);
      p.arc(pts[i], pts[i + 1], r, 0, Math.PI * 2);
    }
  } else {
    const a0 = ((op.rot || 0) * Math.PI) / 180;
    for (let i = 0; i < pts.length; i += 2) {
      for (let k = 0; k < 4; k++) {
        const a = a0 + (k * Math.PI) / 2;
        const x = pts[i] + r * Math.cos(a), y = pts[i + 1] + r * Math.sin(a);
        if (k) p.lineTo(x, y); else p.moveTo(x, y);
      }
      p.closePath();
    }
  }
  return { path: p, pol: op.pol };
}

export const LAYER_KEYS = ['silk', 'mask', 'copper', 'core', 'drills', 'outline'];

export class Viewer2D {
  constructor(container) {
    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Layer view of the board. Drag to pan, scroll to zoom, double-click to fit.');
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.l1 = document.createElement('canvas');
    this.l2 = document.createElement('canvas');
    this.zoom = 4; this.panX = 0; this.panY = 0;
    this.side = 'top';
    this.vis = { silk: true, mask: true, copper: true, core: true, drills: true, outline: true };
    this.finish = { mask: 'green', silk: 'white', surface: 'enig' };
    this.bg = '#3f505a';
    this.scene = null;
    this.pending = false;
    this.bind();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
  }

  bind() {
    const c = this.canvas;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      this.zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
      this.userMoved = true;
    }, { passive: false });
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY };
      c.setPointerCapture(e.pointerId);
      c.classList.add('grabbing');
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.panX = drag.px + (e.clientX - drag.x);
      this.panY = drag.py + (e.clientY - drag.y);
      this.userMoved = true;
      this.draw();
    });
    const end = () => { drag = null; c.classList.remove('grabbing'); };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('dblclick', () => { this.fit(); });
    c.addEventListener('keydown', (e) => {
      const step = 40;
      const w = c.clientWidth / 2, h = c.clientHeight / 2;
      if (e.key === '+' || e.key === '=') this.zoomAt(w, h, 1.25);
      else if (e.key === '-') this.zoomAt(w, h, 0.8);
      else if (e.key === '0') this.fit();
      else if (e.key === 'ArrowLeft') { this.panX += step; this.draw(); }
      else if (e.key === 'ArrowRight') { this.panX -= step; this.draw(); }
      else if (e.key === 'ArrowUp') { this.panY += step; this.draw(); }
      else if (e.key === 'ArrowDown') { this.panY -= step; this.draw(); }
      else return;
      if (e.key !== '0') this.userMoved = true;
      e.preventDefault();
    });
  }

  zoomAt(x, y, f) {
    const z = Math.min(400, Math.max(0.5, this.zoom * f));
    const k = z / this.zoom;
    this.panX = x - (x - this.panX) * k;
    this.panY = y - (y - this.panY) * k;
    this.zoom = z;
    this.draw();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    for (const c of [this.canvas, this.l1, this.l2]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.dpr = dpr;
    // keep the board framed as the page reflows, until the user pans or zooms
    if ((!this.fitted || !this.userMoved) && this.scene) this.fit();
    else this.draw();
  }

  // insets: optional { left, right, top, bottom } in px to keep clear
  fit(insets) {
    if (!this.scene) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    const p = this.scene.outline.poly;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    const bw = x1 - x0, bh = y1 - y0;
    // keep clear of the stack legend (left) and the toolbars (top, bottom)
    const ins = insets || this.fitInsets || {};
    const L = ins.left ?? (this.insetLeft || 24), R = ins.right ?? 24, T = ins.top ?? 60, B = ins.bottom ?? 76;
    const aw = Math.max(80, w - L - R), ah = Math.max(80, h - T - B);
    this.zoom = Math.min(aw / bw, ah / bh);
    const sx = this.side === 'bottom' ? this.scene.W - x1 : x0;
    this.panX = L + (aw - bw * this.zoom) / 2 - sx * this.zoom;
    this.panY = T + (ah - bh * this.zoom) / 2 - y0 * this.zoom;
    this.fitted = true;
    this.userMoved = false;
    this.draw();
  }

  setScene(scene) {
    const dimsChanged = !this.scene || this.scene.W !== scene.W || this.scene.H !== scene.H || this.scene.outline.shape !== scene.outline.shape;
    this.scene = scene;
    const side = (s) => ({
      copper: s.copper.map(buildPath),
      mask: s.mask.map(buildPath),
      silk: s.silk.map(buildPath),
    });
    this.paths = { top: side(scene.top), bottom: side(scene.bottom) };
    const o = new Path2D();
    const p = scene.outline.poly;
    o.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) o.lineTo(p[i], p[i + 1]);
    o.closePath();
    this.outline = o;
    const d = new Path2D();
    for (const h of [...scene.pth, ...scene.npth]) {
      d.moveTo(h.x + h.d / 2, h.y);
      d.arc(h.x, h.y, h.d / 2, 0, Math.PI * 2);
    }
    this.drills = d;
    if (dimsChanged) this.fit();
    else this.draw();
  }

  setFinish(f) { this.finish = { ...f }; this.draw(); }
  setSide(side) {
    if (side !== this.side && this.scene) {
      // mirror about the board's own centre so it stays where it was on screen
      const p = this.scene.outline.poly;
      let x0 = Infinity, x1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); }
      const shift = (x0 + x1 - this.scene.W) * this.zoom;
      this.panX += side === 'bottom' ? shift : -shift;
    }
    this.side = side;
    this.draw();
  }
  setVisible(key, on) { this.vis[key] = on; this.draw(); }
  setBackground(c, ink) { this.bg = c; if (ink) this.ink = ink; this.draw(); }

  draw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.render(); });
  }

  transform(ctx) {
    const d = this.dpr || 1, z = this.zoom;
    if (this.side === 'bottom') ctx.setTransform(-d * z, 0, 0, d * z, d * (this.panX + this.scene.W * z), d * this.panY);
    else ctx.setTransform(d * z, 0, 0, d * z, d * this.panX, d * this.panY);
  }

  paintLayer(c, paths, color, invertBase) {
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, c.width, c.height);
    this.transform(g);
    g.fillStyle = color;
    g.strokeStyle = color;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (invertBase) g.fill(this.outline);
    for (const p of paths) {
      const add = invertBase ? p.pol !== 'D' : p.pol === 'D';
      g.globalCompositeOperation = add ? 'source-over' : 'destination-out';
      if (p.stroke) { g.lineWidth = p.w; g.stroke(p.path); }
      else g.fill(p.path);
    }
    g.globalCompositeOperation = 'source-over';
    return g;
  }

  render() {
    const ctx = this.ctx;
    const cw = this.canvas.width, ch = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, cw, ch);
    if (!this.scene || !this.paths) return;
    const P = this.paths[this.side];
    const f = this.finish;
    const mask = MASKS[f.mask] || MASKS.green;
    const metal = rgbCss((SURFACES[f.surface] || SURFACES.enig).color);
    const silk = rgbCss((SILKS[f.silk] || SILKS.white).color);
    const V = this.vis;

    this.transform(ctx);
    ctx.fillStyle = V.core ? rgbCss(FR4) : `rgb(${this.ink || '237 237 237'} / 0.06)`;
    ctx.fill(this.outline);

    if (V.copper) {
      this.paintLayer(this.l1, P.copper, metal, false);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.l1, 0, 0);
    }
    if (V.mask) {
      // l2: where soldermask exists (everything minus openings)
      this.paintLayer(this.l2, P.mask, rgbCss(mask.fr4), true);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.l2, 0, 0);
      if (V.copper) {
        // mask over copper reads lighter: copper coverage tinted, kept only under mask
        const g = this.paintLayer(this.l1, P.copper, rgbCss(mask.cu), false);
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(this.l2, 0, 0);
        g.globalCompositeOperation = 'source-over';
        ctx.drawImage(this.l1, 0, 0);
      }
    }
    if (V.silk) {
      const colours = f.silk === 'image' && this.side === 'top' && this.scene.colorMap;
      const g = this.paintLayer(this.l1, P.silk, colours ? '#fff' : silk, false);
      if (colours) {
        // full-colour silkscreen: keep the silk shapes, take colour from the image
        this.transform(g);
        g.globalCompositeOperation = 'source-in';
        g.drawImage(this.scene.colorMap, 0, 0, this.scene.W, this.scene.H);
        g.globalCompositeOperation = 'source-over';
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.l1, 0, 0);
    }
    this.transform(ctx);
    if (V.drills) {
      ctx.fillStyle = this.bg;
      ctx.fill(this.drills);
    }
    if (V.outline) {
      ctx.lineWidth = 1.2 / this.zoom;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.stroke(this.outline);
    }
    this.scaleBar(ctx);
  }

  scaleBar(ctx) {
    const d = this.dpr || 1;
    const targetPx = 110;
    const mm = targetPx / this.zoom;
    const nice = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((v) => v >= mm * 0.6) || 200;
    const px = nice * this.zoom;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const x = 18, y = this.canvas.height / d - 22;
    ctx.strokeStyle = `rgb(${this.ink || '237 237 237'} / 0.85)`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + px, y); ctx.lineTo(x + px, y - 5);
    ctx.stroke();
    ctx.fillStyle = `rgb(${this.ink || '237 237 237'} / 0.9)`;
    ctx.font = '400 11px "Azeret Mono", ui-monospace, monospace';
    ctx.fillText(`${nice} mm`, x + px + 8, y + 1);
  }
}
