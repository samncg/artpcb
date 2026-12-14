import { el } from './controls.js';
import { MASKS, SURFACES, FINISH_ORDER, finishColor, finishLabel, rgbCss } from '../engine/materials.js';
import { balanceQuantile, traceFinish, AUTO_TRACE } from '../engine/generators.js';

const MODE_NOTES = {
  tonal: 'Splits the image into tone bands and gives each band a physical finish.',
  halftone: 'Prints the image as a grid of dots sized by tone.',
  lines: 'Draws the image with lines whose width or wiggle follows the tone.',
  circuit: 'Fills each tone band with evenly spaced parallel traces that bend at 45° to follow the shapes in the image.',
};

const pct = { to: (v) => v / 100, from: (v) => Math.round(v * 100) };

/* ------------------------------------------------------------ widgets */

// histogram ink follows the page theme (--fg-rgb is set by styles.css)
const ink = (a) => `rgb(${getComputedStyle(document.documentElement).getPropertyValue('--fg-rgb').trim() || '237 237 237'} / ${a})`;

function imageCard(store, ctx) {
  const thumb = el('div', { class: 'image-thumb', role: 'img', 'aria-label': 'Source image' });
  const name = el('div', { class: 'name' });
  const sub = el('div', { class: 'sub' });
  const btn = el('button', { class: 'btn btn-small', type: 'button', text: 'replace image', onclick: () => ctx.openFile() });
  const crop = el('button', { class: 'btn btn-small', type: 'button', text: 'crop and position', onclick: () => ctx.editor?.open('crop') });
  const root = el('div', { class: 'ctl' },
    el('div', { class: 'image-card' }, thumb, el('div', { class: 'image-meta' }, name, sub, el('div', { class: 'image-btns' }, btn, crop))),
    el('p', { class: 'hint', text: 'You can also drop or paste an image anywhere.' }),
  );
  return {
    root,
    update: () => {
      const im = ctx.image;
      if (!im) return;
      thumb.style.backgroundImage = `url(${im.thumb})`;
      name.textContent = im.name;
      sub.textContent = `${im.w} × ${im.h} px${im.hasAlpha ? ', has transparency' : ''}`;
    },
  };
}

function bandsWidget(store, ctx) {
  const canvas = el('canvas', { 'aria-hidden': 'true' });
  const handles = el('div');
  const wrap = el('div', { class: 'hist-wrap' }, canvas, handles);
  const bands = el('div', { class: 'bands' });
  const even = el('button', { class: 'btn btn-small', type: 'button', text: 'even split' });
  const match = el('button', { class: 'btn btn-small', type: 'button', text: 'balance to image' });
  const root = el('div', { class: 'ctl' },
    el('div', { class: 'ctl-head' }, el('span', { class: 'lbl', text: 'Tone bands, dark to light' })),
    wrap,
    el('p', { class: 'hint', text: 'Drag the markers to move where one finish changes to the next.' }),
    bands,
    el('div', { class: 'row-btns' }, even, match),
  );
  const T = () => store.settings.art.tonal;
  const N = () => Math.max(2, Math.min(5, T().levels));
  const ths = () => T().thresholds.slice(0, N() - 1).map(Number).sort((a, b) => a - b);
  const setTh = (arr) => {
    const full = T().thresholds.slice();
    arr.forEach((v, i) => (full[i] = v));
    store.set('art.tonal.thresholds', full);
  };
  even.addEventListener('click', () => setTh(Array.from({ length: N() - 1 }, (_, i) => +((i + 1) / N()).toFixed(3))));
  match.addEventListener('click', () => {
    const h = ctx.histogram;
    if (!h) return;
    const total = h.reduce((a, b) => a + b, 0);
    const out = [];
    let acc = 0, k = 1;
    for (let i = 0; i < h.length && k < N(); i++) {
      acc += h[i];
      while (k < N() && acc >= total * balanceQuantile(k, N())) { out.push(+((i + 1) / h.length).toFixed(3)); k++; }
    }
    while (out.length < N() - 1) out.push(1);
    for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) out[i] = Math.min(1, out[i - 1] + 0.01);
    setTh(out);
  });

  let handleEls = [];
  const buildHandles = (n) => {
    handles.innerHTML = '';
    handleEls = [];
    for (let i = 0; i < n; i++) {
      const h = el('button', { class: 'hist-handle', type: 'button', role: 'slider', 'aria-label': `Boundary ${i + 1}`, 'aria-valuemin': 0, 'aria-valuemax': 100 });
      const move = (v) => {
        const t = ths();
        const lo = i > 0 ? t[i - 1] + 0.01 : 0.01, hi = i < t.length - 1 ? t[i + 1] - 0.01 : 0.99;
        t[i] = +Math.max(lo, Math.min(hi, v)).toFixed(3);
        setTh(t);
      };
      h.addEventListener('pointerdown', (e) => {
        h.setPointerCapture(e.pointerId);
        const r = wrap.getBoundingClientRect();
        const mv = (ev) => move((ev.clientX - r.left) / r.width);
        const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); };
        h.addEventListener('pointermove', mv);
        h.addEventListener('pointerup', up);
      });
      h.addEventListener('keydown', (e) => {
        const d = e.shiftKey ? 0.05 : 0.01;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') move(ths()[i] - d);
        else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') move(ths()[i] + d);
        else return;
        e.preventDefault();
      });
      handles.append(h);
      handleEls.push(h);
    }
  };

  let rows = [], rowsKey = '';
  const buildRows = (n, circuit) => {
    bands.innerHTML = '';
    rows = [];
    for (let i = 0; i < n; i++) {
      const chip = el('span', { class: 'chip', 'aria-hidden': 'true' });
      const sel = el('select', { 'aria-label': `Finish for band ${i + 1}` });
      for (const f of FINISH_ORDER) sel.append(el('option', { value: f, text: f }));
      sel.addEventListener('change', () => {
        const arr = T().finishes.slice();
        arr[i] = sel.value;
        store.set('art.tonal.finishes', arr);
      });
      const range = el('span', { class: 'range' });
      const row = el('div', { class: 'band' }, chip, sel, range);
      let tsel = null, tchip = null;
      if (circuit) {
        // what this band's traces are made of
        tchip = el('span', { class: 'chip chip-line', 'aria-hidden': 'true' });
        tsel = el('select', { 'aria-label': `Traces in band ${i + 1}` });
        for (const v of ['auto', 'none', ...FINISH_ORDER]) tsel.append(el('option', { value: v, text: v }));
        tsel.addEventListener('change', () => {
          const arr = store.settings.art.circuit.traces.slice();
          while (arr.length < 5) arr.push('auto');
          arr[i] = tsel.value;
          store.set('art.circuit.traces', arr);
        });
        row.append(el('div', { class: 'band-traces' }, tchip, tsel));
      }
      bands.append(row);
      rows.push({ chip, sel, range, tsel, tchip });
    }
  };

  const draw = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = wrap.clientWidth || 340, hgt = wrap.clientHeight || 70;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hgt);
    const t = ths();
    const edges = [0, ...t, 1];
    const f = store.settings.finish;
    const fins = T().finishes;
    const stripH = 12;
    for (let b = 0; b < N(); b++) {
      const x0 = edges[b] * w, x1 = edges[b + 1] * w;
      g.fillStyle = rgbCss(finishColor(fins[b], f));
      g.fillRect(x0, hgt - stripH, x1 - x0, stripH);
      g.fillStyle = ink(0.06);
      if (b % 2) g.fillRect(x0, 0, x1 - x0, hgt - stripH);
    }
    const h = ctx.histogram;
    if (h) {
      const bw = w / h.length;
      g.fillStyle = ink(0.5);
      for (let i = 0; i < h.length; i++) {
        const bh = Math.sqrt(h[i]) * (hgt - stripH - 4);
        g.fillRect(i * bw, hgt - stripH - bh, Math.max(1, bw - 0.6), bh);
      }
    }
  };

  const update = () => {
    const n = N();
    const circuit = store.settings.art.mode === 'circuit';
    if (handleEls.length !== n - 1) buildHandles(n - 1);
    if (rowsKey !== `${n}${circuit}`) { buildRows(n, circuit); rowsKey = `${n}${circuit}`; }
    const t = ths();
    const edges = [0, ...t, 1];
    handleEls.forEach((h, i) => {
      h.style.left = `${t[i] * 100}%`;
      h.setAttribute('aria-valuenow', Math.round(t[i] * 100));
      h.setAttribute('aria-valuetext', `${Math.round(t[i] * 100)} percent brightness`);
    });
    const f = store.settings.finish;
    rows.forEach((r, i) => {
      const fin = T().finishes[i];
      for (const o of r.sel.options) o.textContent = finishLabel(o.value, f);
      r.sel.value = fin;
      r.chip.style.background = rgbCss(finishColor(fin, f));
      r.range.textContent = `${Math.round(edges[i] * 100)}–${Math.round(edges[i + 1] * 100)}%`;
      if (r.tsel) {
        const choice = store.settings.art.circuit.traces[i] || 'auto';
        const shown = traceFinish(fin, choice);
        for (const o of r.tsel.options) {
          o.textContent = o.value === 'auto' ? `Traces: ${finishLabel(AUTO_TRACE[fin], f)} (automatic)`
            : o.value === 'none' ? 'No traces' : `Traces: ${finishLabel(o.value, f)}`;
        }
        r.tsel.value = choice;
        r.tchip.style.background = shown ? rgbCss(finishColor(shown, f)) : 'transparent';
        r.tchip.style.borderStyle = shown ? 'solid' : 'dashed';
      }
    });
    draw();
  };
  new ResizeObserver(() => draw()).observe(wrap);
  return { root, update };
}

// Board size: width × height in mm, a proportions lock, a slider and presets.
const SIZE_PRESETS = [
  ['keychain', 40], ['badge', 60], ['coaster', 95], ['card', 85.6, 54], ['art', 150], ['poster', 250],
];
const ASPECTS = [
  ['auto', 'Same as the image'], ['1:1', 'Square 1:1'],
  ['4:3', 'Landscape 4:3'], ['3:2', 'Landscape 3:2'], ['16:9', 'Landscape 16:9'], ['2:1', 'Panorama 2:1'],
  ['3:4', 'Portrait 3:4'], ['2:3', 'Portrait 2:3'], ['9:16', 'Portrait 9:16'],
  ['manual', 'Free: set width and height'],
];
function sizeWidget(store, ctx) {
  const MIN = 10, MAX = 400;
  const b = () => store.settings.board;
  const round = (v) => Math.round(v * 10) / 10;
  const clampMm = (v) => Math.max(MIN, Math.min(MAX, v));
  // width / height of the whole board
  const ratio = () => {
    const sc = ctx.scene;
    const hm = b().heightMode;
    if (typeof hm === 'string' && hm.includes(':')) { const [a, c] = hm.split(':').map(Number); return a / c; }
    if (hm !== 'auto') return b().width / b().height;
    return sc && b().shape !== 'circle' ? sc.W / sc.H : 1.5;
  };
  const free = () => b().heightMode === 'manual';
  const curH = () => (free() ? b().height : round(b().width / ratio()));
  const num = (label) => el('input', { class: 'val size-in', type: 'text', inputmode: 'decimal', 'aria-label': label });
  const wIn = num('Board width in mm'), hIn = num('Board height in mm');
  const wLbl = el('span', { class: 'size-k', text: 'w' });
  const hPart = el('span', { class: 'size-h' }, el('span', { class: 'size-x', text: '×' }), el('span', { class: 'size-k', text: 'h' }), hIn);
  const aspId = `asp-${Math.random().toString(36).slice(2, 7)}`;
  const lock = el('select', { id: aspId });
  for (const [v, t] of ASPECTS) lock.append(el('option', { value: v, text: t }));
  const lockRow = el('div', { class: 'ctl size-aspect' }, el('label', { class: 'lbl', for: aspId, text: 'Proportions' }), lock);
  const slider = el('input', { type: 'range', min: 15, max: 300, step: 0.5, 'aria-label': 'Board size' });
  const presets = el('div', { class: 'size-presets', role: 'group', 'aria-label': 'Size presets' });
  const pBtns = SIZE_PRESETS.map(([name, w, h]) => {
    const btn = el('button', { type: 'button', class: 'size-preset' }, el('span', { text: name }), el('small', { text: h ? `${w}×${h}` : `${w}` }));
    btn.addEventListener('click', () => {
      if (h && b().shape !== 'circle') { b().heightMode = 'manual'; b().height = h; }
      else if (free()) b().height = round(w / ratio());
      store.set('board.width', w);
    });
    presets.append(btn);
    return { btn, w, h };
  });
  const setW = (w) => {
    w = round(clampMm(w));
    if (free()) b().height = round(clampMm(w / ratio()));
    store.set('board.width', w);
  };
  const setH = (h) => {
    h = round(clampMm(h));
    if (!free()) store.set('board.width', round(clampMm(h * ratio())));
    else store.set('board.height', h);
  };
  const commit = (inp, fn) => {
    const v = parseFloat(inp.value.replace(',', '.'));
    if (Number.isFinite(v) && v > 0) fn(v); else update();
  };
  for (const [inp, fn] of [[wIn, setW], [hIn, setH]]) {
    inp.addEventListener('change', () => commit(inp, fn));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') inp.blur();
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const v = parseFloat(inp.value) || 0, d = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
        fn(v + d);
      }
    });
  }
  slider.addEventListener('input', () => {
    const w = +slider.value;
    wIn.value = w.toFixed(1);
    slider.style.setProperty('--p', `${((w - 15) / 285) * 100}%`);
    setW(w);
  });
  lock.addEventListener('change', () => {
    if (lock.value === 'manual') b().height = curH();
    store.set('board.heightMode', lock.value);
  });
  const head = el('div', { class: 'ctl-head' }, el('span', { class: 'lbl', text: 'Size' }),
    el('span', { class: 'size-fields' }, wLbl, wIn, hPart, el('span', { class: 'unit', text: 'mm' })));
  const root = el('div', { class: 'ctl size-ctl' }, head, slider, presets, lockRow);
  function update() {
    const round_ = b().shape === 'circle';
    const w = b().width, h = curH();
    wLbl.textContent = round_ ? 'diameter' : 'w';
    hPart.hidden = round_;
    lockRow.hidden = round_;
    if (document.activeElement !== wIn) wIn.value = Number(w).toFixed(1);
    if (document.activeElement !== hIn) hIn.value = Number(h).toFixed(1);
    lock.value = ASPECTS.some(([v]) => v === b().heightMode) ? b().heightMode : 'manual';
    slider.value = w;
    slider.style.setProperty('--p', `${Math.max(0, Math.min(100, ((w - 15) / 285) * 100))}%`);
    for (const p of pBtns) {
      const on = Math.abs(w - p.w) < 0.05 && (p.h ? free() && Math.abs(b().height - p.h) < 0.05 : true);
      p.btn.classList.toggle('on', on);
      p.btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  return { root, update };
}

// Areas with no metal on either side, for an NFC tag or a radio antenna.
function zonesWidget(store, ctx) {
  const list = el('ul', { class: 'zone-list' });
  const draw = el('button', { class: 'btn btn-small', type: 'button', text: 'draw an area', onclick: () => ctx.editor?.open('zones') });
  const root = el('div', { class: 'ctl zones-ctl' },
    el('div', { class: 'ctl-head' }, el('span', { class: 'lbl', text: 'Areas without metal' }), draw),
    el('p', { class: 'hint', text: 'For an NFC tag or a radio antenna behind the board: copper blocks the signal. These areas have no copper on either side; the art stays in soldermask and silkscreen.' }),
    list,
  );
  return {
    root,
    update() {
      const zs = store.settings.board.zones || [];
      list.innerHTML = '';
      list.hidden = !zs.length;
      draw.textContent = zs.length ? 'edit areas' : 'draw an area';
      zs.forEach((z, i) => {
        const rm = el('button', { class: 'btn btn-small', type: 'button', text: 'remove', 'aria-label': `Remove area ${i + 1}` });
        rm.addEventListener('click', () => store.set('board.zones', zs.filter((_, j) => j !== i)));
        list.append(el('li', {},
          el('span', { text: `${z.shape === 'ellipse' ? 'circle' : 'rectangle'}` }),
          el('span', { class: 'v', text: `${(+z.w).toFixed(1)} × ${(+z.h).toFixed(1)} mm` }),
          rm));
      });
    },
  };
}

function seedWidget(store) {
  const out = el('span', { class: 'val' });
  const btn = el('button', { class: 'btn btn-small', type: 'button', text: 'reroll layout' });
  btn.addEventListener('click', () => store.set('art.circuit.seed', (Math.random() * 99999) | 0));
  const root = el('div', { class: 'ctl ctl-inline' },
    el('div', { class: 'ctl-head' }, el('span', { class: 'lbl', text: 'Layout' }), out),
    btn,
  );
  return { root, update: () => { out.textContent = `#${store.get('art.circuit.seed')}`; } };
}

function checksWidget(store, ctx) {
  const list = el('ul', { class: 'checks' });
  const warn = el('div', { class: 'warn-list', hidden: true });
  const root = el('div', { class: 'ctl' }, list, warn);
  return {
    root,
    update: () => {
      const sc = ctx.scene;
      list.innerHTML = '';
      if (!sc) return;
      for (const c of sc.checks) {
        const v = c.value == null ? (c.note || '—') : typeof c.value === 'number' ? `${c.value.toFixed(2)} ${c.unit}` : `${c.value} ${c.unit || ''}`;
        const li = el('li', { class: c.ok ? 'ok' : 'bad' },
          el('span', { class: 'mark', 'aria-label': c.ok ? 'Pass' : 'Review', text: c.ok ? 'ok' : '!!' }),
          el('span', { text: c.label }),
          el('span', { class: 'v', text: v }),
          c.limit ? el('span', { class: 'lim', text: `Typical minimum ${c.limit} mm` }) : null,
        );
        list.append(li);
      }
      warn.hidden = !sc.warnings.length;
      warn.textContent = sc.warnings.join(' ');
    },
  };
}

/* ------------------------------------------------------------ sections */

export function makeSections(ctx) {
  const mode = (m) => (s) => s.art.mode === m;
  const L = (m, cond) => (s) => s.art.mode === 'lines' && (m ? cond(s.art.lines.path) : true);
  const bands = (s) => s.art.mode === 'tonal' || s.art.mode === 'circuit';
  const C = (cond) => (s) => s.art.mode === 'circuit' && cond(s.art.circuit);
  return [
    {
      title: 'Image',
      hint: () => (ctx.image ? `${ctx.image.w} × ${ctx.image.h}` : ''),
      controls: [
        { type: 'custom', build: imageCard },
        { type: 'seg', path: 'image.fit', label: 'Placement', options: [['cover', 'Fill board'], ['contain', 'Fit inside']] },
        { type: 'range', path: 'image.zoom', label: 'Zoom', min: 0.5, max: 4, step: 0.01, unit: '×' },
        { type: 'range', path: 'image.panX', label: 'Horizontal position', min: -1, max: 1, step: 0.01 },
        { type: 'range', path: 'image.panY', label: 'Vertical position', min: -1, max: 1, step: 0.01 },
        { type: 'seg', path: 'image.rotate', label: 'Rotate', options: [[0, '0°'], [90, '90°'], [180, '180°'], [270, '270°']] },
        { type: 'toggle', path: 'image.mirror', label: 'Mirror' },
        { type: 'select', path: 'image.channel', label: 'Read tone from', options: [['luma', 'Brightness'], ['red', 'Red channel'], ['green', 'Green channel'], ['blue', 'Blue channel'], ['saturation', 'Colour saturation']] },
        { type: 'toggle', path: 'image.autoLevels', label: 'Stretch contrast automatically' },
        { type: 'range', path: 'image.localContrast', label: 'Local contrast', min: 0, max: 100, step: 1, unit: '%',
          map: { to: (v) => v / 100, from: (v) => Math.round(v * 100) } },
        { type: 'range', path: 'image.localSize', label: 'Local contrast area', min: 4, max: 80, step: 1, unit: 'mm',
          show: (s) => s.image.localContrast > 0 },
        { type: 'range', path: 'image.brightness', label: 'Brightness', min: -0.5, max: 0.5, step: 0.01 },
        { type: 'range', path: 'image.contrast', label: 'Contrast', min: -1, max: 1, step: 0.01 },
        { type: 'range', path: 'image.gamma', label: 'Midtones', min: 0.3, max: 3, step: 0.01 },
        { type: 'range', path: 'image.blur', label: 'Smoothing', min: 0, max: 1.5, step: 0.01, unit: 'mm' },
        { type: 'range', path: 'image.sharpen', label: 'Sharpen', min: 0, max: 3, step: 0.05 },
        { type: 'toggle', path: 'image.invert', label: 'Invert tones' },
        { type: 'seg', path: 'image.transparent', label: 'Treat transparent areas as', options: [['light', 'Light'], ['dark', 'Dark']], show: () => !!(ctx.image && ctx.image.hasAlpha) },
      ],
    },
    {
      title: 'Art style',
      nav: 'art',
      hint: (s) => ({ tonal: 'Tonal', halftone: 'Halftone', lines: 'Lines', circuit: 'Circuit' })[s.art.mode],
      controls: [
        { type: 'seg', path: 'art.mode', label: '', options: [['tonal', 'Tonal'], ['halftone', 'Halftone'], ['lines', 'Lines'], ['circuit', 'Circuit']] },
        { type: 'custom', build: (store) => {
          const p = el('p', { class: 'hint' });
          return { root: p, update: () => { p.textContent = MODE_NOTES[store.settings.art.mode]; } };
        } },
        // tonal (the bands are shared with circuit)
        { type: 'seg', path: 'art.tonal.levels', label: 'Number of bands', options: [[2, '2'], [3, '3'], [4, '4'], [5, '5']], show: bands },
        { type: 'custom', build: bandsWidget, show: bands },
        { type: 'seg', path: 'art.tonal.edge', label: 'Edge style', options: [['smooth', 'Smooth'], ['diag', '45° steps'], ['pixel', 'Pixel']], show: mode('tonal') },
        { type: 'range', path: 'art.tonal.minFeature', label: 'Smallest feature', min: 0.1, max: 1.2, step: 0.01, unit: 'mm', show: mode('tonal') },
        { type: 'range', path: 'art.tonal.despeckle', label: 'Drop specks smaller than', min: 0, max: 2, step: 0.01, unit: 'mm²', show: mode('tonal') },
        { type: 'range', path: 'art.tonal.bleed', label: 'Copper under mask edges', min: 0, max: 0.2, step: 0.01, unit: 'mm', show: mode('tonal') },
        // halftone
        { type: 'seg', path: 'art.halftone.grid', label: 'Grid', options: [['hex', 'Hexagonal'], ['square', 'Square']], show: mode('halftone') },
        { type: 'seg', path: 'art.halftone.shape', label: 'Dot shape', options: [['circle', 'Circle'], ['square', 'Square'], ['diamond', 'Diamond']], show: mode('halftone') },
        { type: 'range', path: 'art.halftone.pitch', label: 'Dot spacing', min: 0.4, max: 4, step: 0.01, unit: 'mm', show: mode('halftone') },
        { type: 'range', path: 'art.halftone.angle', label: 'Grid angle', min: -90, max: 90, step: 1, unit: '°', show: mode('halftone') },
        { type: 'range', path: 'art.halftone.maxDot', label: 'Largest dot', min: 30, max: 140, step: 1, unit: '%', show: mode('halftone') },
        { type: 'range', path: 'art.halftone.minDot', label: 'Smallest dot', min: 0.1, max: 1, step: 0.01, unit: 'mm', show: mode('halftone') },
        { type: 'toggle', path: 'art.halftone.merge', label: 'Let large dots touch', show: mode('halftone') },
        { type: 'seg', path: 'art.halftone.represent', label: 'Dots follow', options: [['dark', 'Dark areas'], ['light', 'Light areas']], show: mode('halftone') },
        { type: 'range', path: 'art.halftone.gamma', label: 'Tone response', min: 0.3, max: 3, step: 0.01, show: mode('halftone') },
        { type: 'finish', path: 'art.halftone.dotFinish', label: 'Dots', show: mode('halftone') },
        { type: 'finish', path: 'art.halftone.bgFinish', label: 'Background', show: mode('halftone') },
        // lines
        { type: 'seg', path: 'art.lines.path', label: 'Line path', options: [['parallel', 'Parallel'], ['wave', 'Wave'], ['spiral', 'Spiral'], ['rings', 'Rings']], show: mode('lines') },
        { type: 'range', path: 'art.lines.pitch', label: 'Line spacing', min: 0.4, max: 4, step: 0.01, unit: 'mm', show: mode('lines') },
        { type: 'range', path: 'art.lines.angle', label: 'Angle', min: -90, max: 90, step: 1, unit: '°', show: L(1, (p) => p === 'parallel' || p === 'wave') },
        { type: 'range', path: 'art.lines.maxWidth', label: 'Widest line', min: 0.15, max: 3.5, step: 0.01, unit: 'mm', show: L(1, (p) => p !== 'wave') },
        { type: 'range', path: 'art.lines.minWidth', label: 'Thinnest line', min: 0.08, max: 1, step: 0.01, unit: 'mm', show: L(1, (p) => p !== 'wave') },
        { type: 'range', path: 'art.lines.lineWidth', label: 'Line width', min: 0.1, max: 1.2, step: 0.01, unit: 'mm', show: L(1, (p) => p === 'wave') },
        { type: 'range', path: 'art.lines.freq', label: 'Wave frequency', min: 0.2, max: 5, step: 0.05, unit: '/mm', show: L(1, (p) => p === 'wave') },
        { type: 'range', path: 'art.lines.centerX', label: 'Centre, horizontal', min: -1, max: 1, step: 0.01, show: L(1, (p) => p === 'spiral' || p === 'rings') },
        { type: 'range', path: 'art.lines.centerY', label: 'Centre, vertical', min: -1, max: 1, step: 0.01, show: L(1, (p) => p === 'spiral' || p === 'rings') },
        { type: 'seg', path: 'art.lines.represent', label: 'Lines follow', options: [['dark', 'Dark areas'], ['light', 'Light areas']], show: mode('lines') },
        { type: 'range', path: 'art.lines.gamma', label: 'Tone response', min: 0.3, max: 3, step: 0.01, show: mode('lines') },
        { type: 'finish', path: 'art.lines.lineFinish', label: 'Lines', show: mode('lines') },
        { type: 'finish', path: 'art.lines.bgFinish', label: 'Background', show: mode('lines') },
        // circuit
        { type: 'range', path: 'art.circuit.pitch', label: 'Trace spacing, centre to centre', min: 0.4, max: 2.5, step: 0.01, unit: 'mm', show: mode('circuit') },
        { type: 'range', path: 'art.circuit.traceWidth', label: 'Trace width', min: 0.1, max: 1.5, step: 0.01, unit: 'mm', show: mode('circuit') },
        { type: 'seg', path: 'art.circuit.flow', label: 'Trace direction', options: [['image', 'Follow the image'], ['fixed', 'One angle']], show: mode('circuit') },
        { type: 'seg', path: 'art.circuit.angle', label: '', options: [[0, '0°'], [45, '45°'], [90, '90°'], [135, '135°']], show: mode('circuit') },
        { type: 'note', text: 'Traces in flat areas of the image run at this angle.', show: C((c) => c.flow !== 'fixed') },
        { type: 'range', path: 'art.circuit.flowScale', label: 'Follow shapes at a scale of', min: 0.5, max: 15, step: 0.1, unit: 'mm', show: C((c) => c.flow !== 'fixed') },
        { type: 'range', path: 'art.circuit.straight', label: 'Shortest run between bends', min: 1, max: 12, step: 1, unit: 'steps', show: C((c) => c.flow !== 'fixed') },
        { type: 'range', path: 'art.circuit.maxLen', label: 'Longest trace', min: 5, max: 400, step: 1, unit: 'mm', show: mode('circuit') },
        { type: 'range', path: 'art.circuit.minLen', label: 'Drop traces shorter than', min: 0.5, max: 20, step: 0.1, unit: 'mm', show: mode('circuit') },
        { type: 'toggle', path: 'art.circuit.join', label: 'Join traces that run into each other', show: mode('circuit') },
        { type: 'range', path: 'art.circuit.viaShare', label: 'Trace ends on vias, the rest on pads', min: 0, max: 100, step: 1, unit: '%', map: pct, show: mode('circuit') },
        { type: 'note', text: 'Every trace end joins another trace or finishes on a via or pad. Ends with no room are pulled back, and traces that still cannot connect are left out.', show: mode('circuit') },
        { type: 'range', path: 'art.circuit.viaDiameter', label: 'Via size', min: 0.4, max: 2, step: 0.01, unit: 'mm', show: C((c) => c.viaShare > 0) },
        { type: 'range', path: 'art.circuit.viaDrill', label: 'Via drill', min: 0.2, max: 1.2, step: 0.01, unit: 'mm', show: C((c) => c.viaShare > 0) },
        { type: 'toggle', path: 'art.circuit.tentVias', label: 'Cover vias with soldermask', show: C((c) => c.viaShare > 0) },
        { type: 'range', path: 'art.circuit.padDiameter', label: 'Pad size', min: 0.3, max: 2, step: 0.01, unit: 'mm', show: C((c) => c.viaShare < 1) },
        { type: 'custom', build: seedWidget, show: mode('circuit') },
      ],
    },
    {
      title: 'Board',
      hint: () => (ctx.scene ? `${+ctx.scene.W.toFixed(1)} × ${+ctx.scene.H.toFixed(1)} mm` : ''),
      controls: [
        { type: 'select', path: 'board.shape', label: 'Outline', options: [
          ['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['pill', 'Pill'], ['circle', 'Circle'], ['ellipse', 'Oval'],
          ['polygon', 'Polygon'], ['star', 'Star'], ['heart', 'Heart'], ['shield', 'Shield'], ['tag', 'Tag'],
          ['silhouette', 'Cut out around the subject'],
        ] },
        { type: 'note', text: 'Traces the board edge around the subject of the image.', show: (s) => s.board.shape === 'silhouette' },
        { type: 'range', path: 'board.sides', label: 'Sides', min: 3, max: 12, step: 1, show: (s) => s.board.shape === 'polygon' },
        { type: 'range', path: 'board.starPoints', label: 'Points', min: 3, max: 12, step: 1, show: (s) => s.board.shape === 'star' },
        { type: 'range', path: 'board.starInner', label: 'Inner depth', min: 20, max: 90, step: 1, unit: '%', map: { to: (v) => v / 100, from: (v) => Math.round(v * 100) }, show: (s) => s.board.shape === 'star' },
        { type: 'custom', build: (st) => sizeWidget(st, ctx) },
        { type: 'range', path: 'board.cornerRadius', label: 'Corner radius', min: 0.5, max: 25, step: 0.1, unit: 'mm', show: (s) => ['rounded', 'polygon', 'star', 'heart', 'shield', 'tag'].includes(s.board.shape) },
        { type: 'select', path: 'board.silSource', label: 'Find the subject using', options: [['auto', 'Transparency if present, else tone'], ['alpha', 'Transparency'], ['tone', 'Tone']], show: (s) => s.board.shape === 'silhouette' },
        { type: 'range', path: 'board.silThreshold', label: 'Subject tone cut-off', min: 0.05, max: 0.95, step: 0.01, show: (s) => s.board.shape === 'silhouette' && s.board.silSource !== 'alpha' },
        { type: 'toggle', path: 'board.silInvert', label: 'Subject is lighter than background', show: (s) => s.board.shape === 'silhouette' && s.board.silSource !== 'alpha' },
        { type: 'range', path: 'board.silPadding', label: 'Margin around subject', min: 0, max: 12, step: 0.1, unit: 'mm', show: (s) => s.board.shape === 'silhouette' },
        { type: 'range', path: 'board.silSmooth', label: 'Edge rounding', min: 0.5, max: 6, step: 0.1, unit: 'mm', show: (s) => s.board.shape === 'silhouette' },
        { type: 'seg', path: 'board.thickness', label: 'Thickness', options: [[0.8, '0.8'], [1.0, '1.0'], [1.2, '1.2'], [1.6, '1.6 mm'], [2.0, '2.0']] },
        { type: 'range', path: 'board.edgeClearance', label: 'Art clearance from edge', min: 0, max: 3, step: 0.05, unit: 'mm' },
        { type: 'seg', path: 'board.holes', label: 'Mounting holes', options: [['none', 'None'], ['corners', 'Four']], show: (s) => s.board.shape !== 'silhouette' },
        { type: 'range', path: 'board.holeDiameter', label: 'Hole diameter', min: 1, max: 6.5, step: 0.1, unit: 'mm', show: (s) => s.board.holes === 'corners' && s.board.shape !== 'silhouette' },
        { type: 'range', path: 'board.holeInset', label: 'Hole distance from edge', min: 2, max: 20, step: 0.1, unit: 'mm', show: (s) => s.board.holes === 'corners' && s.board.shape !== 'silhouette' },
        { type: 'select', path: 'board.keyring', label: 'Keyring hole', options: [['none', 'None'], ['top', 'Top'], ['top-left', 'Top left'], ['top-right', 'Top right'], ['left', 'Left'], ['right', 'Right'], ['bottom', 'Bottom']] },
        { type: 'seg', path: 'board.keyringStyle', label: 'Keyring placement', options: [['tab', 'On a tab'], ['inside', 'Inside the board']], show: (s) => s.board.keyring !== 'none' },
        { type: 'note', text: 'A tab adds a round lug outside the shape, so the hole does not cut into the art. Inside places the hole as close to that side as it fits.', show: (s) => s.board.keyring !== 'none' },
        { type: 'range', path: 'board.keyringDiameter', label: 'Keyring hole diameter', min: 2, max: 8, step: 0.1, unit: 'mm', show: (s) => s.board.keyring !== 'none' },
        { type: 'range', path: 'board.keyringWall', label: 'Board around the hole', min: 1, max: 6, step: 0.1, unit: 'mm', show: (s) => s.board.keyring !== 'none' },
        { type: 'toggle', path: 'board.keyringPlated', label: 'Plated hole with a metal ring', show: (s) => s.board.keyring !== 'none' },
        { type: 'custom', build: (st) => zonesWidget(st, ctx) },
      ],
    },
    {
      title: 'Finish',
      hint: (s) => `${MASKS[s.finish.mask].name} mask, ${SURFACES[s.finish.surface].name.split(' ')[0].toLowerCase()}`,
      controls: [
        { type: 'swatches', path: 'finish.mask', label: 'Soldermask colour', options: Object.entries(MASKS).map(([k, m]) => ({ value: k, name: m.name, color: rgbCss(m.cu) })) },
        { type: 'seg', path: 'finish.sheen', label: 'Soldermask sheen', options: [['glossy', 'Glossy'], ['matte', 'Matte']] },
        { type: 'seg', path: 'finish.surface', label: 'Exposed metal', options: [['enig', 'ENIG gold'], ['hasl', 'HASL silver'], ['osp', 'Bare copper']] },
        { type: 'toggle', path: 'overlay.outlines', label: 'Exposed metal outlines' },
        { type: 'note', text: 'Thin lines of bare metal along the edges of the art, so they catch the light.', show: (s) => s.overlay.outlines },
        { type: 'toggle', path: 'overlay.outlineBands', label: 'Between tone bands', show: (s) => s.overlay.outlines && (s.art.mode === 'tonal' || s.art.mode === 'circuit') },
        { type: 'toggle', path: 'overlay.outlineEdge', label: 'Around the board edge', show: (s) => s.overlay.outlines },
        { type: 'toggle', path: 'overlay.outlineHoles', label: 'Around holes', show: (s) => s.overlay.outlines },
        { type: 'range', path: 'overlay.outlineWidth', label: 'Outline width', min: 0.15, max: 1.5, step: 0.01, unit: 'mm', show: (s) => s.overlay.outlines },
        { type: 'seg', path: 'finish.silk', label: 'Silkscreen', options: [['image', 'Image colours'], ['white', 'White'], ['black', 'Black']] },
        { type: 'note', text: 'Image colours needs a full-colour silkscreen order. JLCPCB prints it through EasyEDA on white soldermask with ENIG. The Gerber export includes the colour artwork for it; a standard order prints the same areas white.', show: (s) => s.finish.silk === 'image' },
        { type: 'seg', path: 'finish.copper', label: 'Copper weight', options: [[1, '1 oz'], [2, '2 oz']] },
        { type: 'seg', path: 'finish.back', label: 'Back of the board', options: [['mask', 'Plain mask'], ['pour', 'Copper under mask'], ['exposed', 'Exposed metal']] },
        { type: 'range', path: 'finish.maskExpansion', label: 'Mask opening around pads', min: 0, max: 0.15, step: 0.005, unit: 'mm', digits: 3, show: mode('circuit') },
      ],
    },
    {
      title: 'Text and frame',
      nav: 'text',
      open: false,
      hint: (s) => [s.overlay.text.trim() ? 'Text' : '', s.overlay.frame !== 'none' ? 'Frame' : ''].filter(Boolean).join(', ') || 'None',
      controls: [
        { type: 'text', path: 'overlay.text', label: 'Text', placeholder: 'A title, your name, a date', multiline: true },
        { type: 'range', path: 'overlay.textSize', label: 'Letter height', min: 1, max: 15, step: 0.1, unit: 'mm', show: (s) => !!s.overlay.text.trim() },
        { type: 'seg', path: 'overlay.textFont', label: 'Typeface', options: [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono']], show: (s) => !!s.overlay.text.trim() },
        { type: 'select', path: 'overlay.textPos', label: 'Position', options: [['tl', 'Top left'], ['tc', 'Top centre'], ['tr', 'Top right'], ['cc', 'Centre'], ['bl', 'Bottom left'], ['bc', 'Bottom centre'], ['br', 'Bottom right']], show: (s) => !!s.overlay.text.trim() },
        { type: 'finish', path: 'overlay.textFinish', label: 'Text finish', show: (s) => !!s.overlay.text.trim() },
        { type: 'finish', path: 'overlay.frame', label: 'Frame', allow: ['none', ...FINISH_ORDER] },
        { type: 'range', path: 'overlay.frameWidth', label: 'Frame width', min: 0.15, max: 5, step: 0.05, unit: 'mm', show: (s) => s.overlay.frame !== 'none' },
        { type: 'range', path: 'overlay.frameInset', label: 'Frame inset', min: 0, max: 15, step: 0.1, unit: 'mm', show: (s) => s.overlay.frame !== 'none' },
      ],
    },
    {
      title: 'Manufacturing',
      nav: 'checks',
      hint: () => {
        const sc = ctx.scene;
        if (!sc) return '';
        const bad = sc.checks.filter((c) => !c.ok).length;
        return bad ? `${bad} to review` : 'Checks pass';
      },
      controls: [
        { type: 'custom', build: checksWidget },
        { type: 'range', path: 'output.minGap', label: 'Minimum spacing', min: 0.1, max: 0.5, step: 0.005, unit: 'mm', digits: 3 },
        { type: 'seg', path: 'output.detail', label: 'Outline detail', options: [[6, 'Draft'], [10, 'Standard'], [16, 'Fine'], [22, 'Finest']] },
        { type: 'seg', path: 'output.texRes', label: '3D preview resolution', options: [[2048, '2K'], [4096, '4K']] },
        { type: 'text', path: 'output.name', label: 'File name' },
      ],
    },
  ];
}

export function finishHelpers(getSettings) {
  return {
    finishList(allow) {
      const f = getSettings().finish;
      const keys = allow || FINISH_ORDER;
      return keys.map((k) => (k === 'none' ? { value: 'none', label: 'No frame' } : { value: k, label: finishLabel(k, f) }));
    },
    finishCss(v) {
      if (v === 'none') return 'transparent';
      return rgbCss(finishColor(v, getSettings().finish));
    },
  };
}
