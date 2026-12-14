import './styles.css';
import { DEFAULTS, VIEW_DEFAULTS, clone, mergeDefaults, migrateSettings } from './engine/defaults.js';
import { buildPanel, buildControl, getPath, setPath } from './ui/controls.js';
import { makeSections, finishHelpers } from './ui/sections.js';
import { createStackup } from './ui/stackup.js';
import { createEditor } from './ui/editor.js';
import { Viewer3D } from './render/viewer3d.js';
import { Viewer2D } from './render/viewer2d.js';
import { makeSample, imageFromFile } from './sample.js';
import { gerberZip, svgZip, download, safeName } from './export/bundle.js';

const $ = (id) => document.getElementById(id);
const SKEY = 'artpcb.settings.v1', VKEY = 'artpcb.view.v1';

function loadJSON(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

const savedSettings = loadJSON(SKEY);
const settings = migrateSettings(mergeDefaults(DEFAULTS, savedSettings), savedSettings);
const savedView = loadJSON(VKEY);
const view = mergeDefaults(VIEW_DEFAULTS, savedView);
// the ncgg.dev restyle: a board shown on the page's own ground by default
if (savedView && !(savedView.version >= 2)) view.backdrop = VIEW_DEFAULTS.backdrop;
view.version = VIEW_DEFAULTS.version;
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) view.autoRotate = false;

const ctx = {
  image: null,
  scene: null,
  histogram: null,
  openFile: () => $('fileInput').click(),
  ...finishHelpers(() => settings),
};

/* ---------------------------------------------------------------- viewers */

const v3 = new Viewer3D($('view3d'));
const v2 = new Viewer2D($('view2d'));
v2.insetLeft = window.matchMedia('(max-width: 900px)').matches ? 24 : 262;
v3.setView(view);
v3.setFinish(settings.finish);
v2.setFinish(settings.finish);

/* ---------------------------------------------------------------- worker */

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let busy = false, queued = null, timer = null, jobId = 0;

function request(kind) {
  queued = queued === 'generate' || kind === 'generate' ? 'generate' : 'compose';
  clearTimeout(timer);
  timer = setTimeout(flush, 80);
}

function flush() {
  if (busy || !queued || !ctx.image) return;
  const kind = queued;
  queued = null;
  busy = true;
  setBusy(kind === 'generate' ? 'generating' : 'updating finish');
  worker.postMessage({ type: kind, id: ++jobId, settings: clone(settings) });
}

// one-off requests to the worker (export artwork), answered by id
const calls = new Map();
let callN = 0;
function workerCall(msg) {
  const id = `call-${++callN}`;
  return new Promise((resolve, reject) => {
    calls.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}

worker.onmessage = (e) => {
  const m = e.data;
  if (calls.has(m.id)) {
    const c = calls.get(m.id);
    calls.delete(m.id);
    if (m.type === 'error') c.reject(new Error(m.message));
    else c.resolve(m);
    return;
  }
  if (m.type === 'image-ready') {
    ctx.image.hasAlpha = m.hasAlpha;
    panel.update();
    request('generate');
  } else if (m.type === 'scene') {
    ctx.scene = m.scene;
    ctx.histogram = m.scene.histogram;
    if (m.scene.tonalThresholds && settings.art.tonal.autoBalance) {
      const full = settings.art.tonal.thresholds.slice();
      m.scene.tonalThresholds.forEach((v, i) => (full[i] = v));
      settings.art.tonal.thresholds = full;
      settings.art.tonal.autoBalance = false;
      localStorage.setItem(SKEY, JSON.stringify(settings));
    }
    v2.setScene(m.scene);
    v3.setBoard(m.scene);
    ctx.editor?.refresh();
    panel.update();
    updateReadout();
    stack.update(settings.finish, settings.board.thickness);
    setBusy('Rendering finish');
  } else if (m.type === 'textures') {
    v3.setTextures(m.textures);
    busy = false;
    setBusy(null);
    flush();
  } else if (m.type === 'error') {
    busy = false;
    setBusy(null);
    toast(`Could not build the board: ${m.message}`, true);
    flush();
  }
};
worker.onerror = (e) => {
  busy = false;
  setBusy(null);
  toast(`The generator stopped unexpectedly${e.message ? `: ${e.message}` : ''}.`, true);
};

async function useImage(img, { balance = true } = {}) {
  // a screen-sized copy for the crop editor; the full image goes to the worker
  const k = Math.min(1, 1600 / Math.max(img.w, img.h));
  const preview = document.createElement('canvas');
  preview.width = Math.max(1, Math.round(img.w * k)); preview.height = Math.max(1, Math.round(img.h * k));
  preview.getContext('2d').drawImage(img.bitmap, 0, 0, preview.width, preview.height);
  ctx.image = { name: img.name, w: img.w, h: img.h, thumb: img.thumb, hasAlpha: false, preview };
  ctx.editor?.resetSource();
  if (balance) settings.art.tonal.autoBalance = true;
  setBusy('Loading image');
  worker.postMessage({ type: 'image', bitmap: img.bitmap }, [img.bitmap]);
  panel.update();
}

/* ---------------------------------------------------------------- store */

let saveT = null;
const store = {
  settings,
  get: (p) => getPath(settings, p),
  set: (p, v) => {
    setPath(settings, p, v);
    onChange(p);
  },
};

function onChange(path) {
  clearTimeout(saveT);
  saveT = setTimeout(() => localStorage.setItem(SKEY, JSON.stringify(settings)), 400);
  panel.update();
  if (path === 'output.name') return;
  if (/^finish\.(mask|sheen|silk|surface|copper)$/.test(path)) {
    v3.setFinish(settings.finish);
    v2.setFinish(settings.finish);
    stack.update(settings.finish, settings.board.thickness);
    request('compose');
    return;
  }
  request('generate');
}

const panel = buildPanel($('panel'), makeSections(ctx), store, ctx, $('secNav'));

/* ---------------------------------------------------------------- scene popover */

const viewStore = {
  settings: view,
  get: (p) => getPath(view, p),
  set: (p, v) => {
    setPath(view, p, v);
    v3.setView(view);
    localStorage.setItem(VKEY, JSON.stringify(view));
    for (const c of sceneCtls) c.update();
  },
};
const sceneDefs = [
  { type: 'seg', path: 'env', label: 'Lights', options: [['softbox', 'Softboxes'], ['room', 'Studio'], ['window', 'Window']] },
  { type: 'range', path: 'lightAz', label: 'Key light direction', min: -180, max: 180, step: 1, unit: '°' },
  { type: 'range', path: 'lightEl', label: 'Key light height', min: 5, max: 90, step: 1, unit: '°' },
  { type: 'range', path: 'lightIntensity', label: 'Key light strength', min: 0, max: 6, step: 0.05 },
  { type: 'range', path: 'exposure', label: 'Exposure', min: 0.3, max: 2.5, step: 0.01 },
  { type: 'range', path: 'relief', label: 'Surface relief', min: 0, max: 5, step: 0.05, unit: '×' },
  { type: 'seg', path: 'backdrop', label: 'Surface under the board', options: [['page', 'Plain'], ['mat', 'ESD mat'], ['studio', 'Paper'], ['dark', 'Slate']] },
  { type: 'seg', path: 'tone', label: 'Tone mapping', options: [['agx', 'AgX'], ['aces', 'ACES'], ['neutral', 'Neutral']] },
  { type: 'toggle', path: 'autoRotate', label: 'Turntable' },
];
const scenePop = $('scenePop');
const sceneBody = document.createElement('div');
sceneBody.className = 'sec-body';
scenePop.append(sceneBody);
const sceneCtls = sceneDefs.map((d) => {
  const c = buildControl(d, viewStore, ctx);
  sceneBody.append(c.root);
  return c;
});
const resetBtn = document.createElement('button');
resetBtn.className = 'btn btn-small';
resetBtn.textContent = 'reset lighting';
resetBtn.style.justifySelf = 'start';
resetBtn.addEventListener('click', () => {
  Object.assign(view, clone(VIEW_DEFAULTS));
  viewStore.set('env', view.env);
});
sceneBody.append(resetBtn);
for (const c of sceneCtls) c.update();

/* ---------------------------------------------------------------- popovers */

function togglePop(btn, pop, open) {
  const willOpen = open ?? pop.hidden;
  for (const [b, p] of [[$('sceneBtn'), scenePop], [$('exportBtn'), $('exportPop')]]) {
    if (p !== pop) { p.hidden = true; b.setAttribute('aria-expanded', 'false'); }
  }
  pop.hidden = !willOpen;
  btn.setAttribute('aria-expanded', String(willOpen));
  if (willOpen) pop.querySelector('button, input, select')?.focus();
}
$('sceneBtn').addEventListener('click', () => togglePop($('sceneBtn'), scenePop));
$('exportBtn').addEventListener('click', () => togglePop($('exportBtn'), $('exportPop')));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!scenePop.hidden) { togglePop($('sceneBtn'), scenePop, false); $('sceneBtn').focus(); }
  if (!$('exportPop').hidden) { togglePop($('exportBtn'), $('exportPop'), false); $('exportBtn').focus(); }
});
document.addEventListener('pointerdown', (e) => {
  for (const [b, p] of [[$('sceneBtn'), scenePop], [$('exportBtn'), $('exportPop')]]) {
    if (!p.hidden && !p.contains(e.target) && !b.contains(e.target)) togglePop(b, p, false);
  }
});

/* ---------------------------------------------------------------- export */

$('exportPop').addEventListener('click', async (e) => {
  const item = e.target.closest('[data-export]');
  if (!item) return;
  const kind = item.dataset.export;
  togglePop($('exportBtn'), $('exportPop'), false);
  try {
    if (kind === 'load') { $('settingsInput').click(); return; }
    if (kind === 'settings') {
      const blob = new Blob([JSON.stringify({ artpcb: 1, settings, view }, null, 2)], { type: 'application/json' });
      download(blob, `${safeName(settings.output.name)}-settings.json`);
      return;
    }
    if (!ctx.scene) { toast('The board is still being generated. Try again in a moment.'); return; }
    if (busy || queued) toast('Exporting the board as it was last generated.');
    if (kind === 'gerber') {
      const sc = ctx.scene;
      let colour = null;
      if (settings.finish.silk === 'image' && sc.top.silk.some((op) => op.pol === 'D')) {
        // 600 dpi colour artwork for full-colour silkscreen, matching this scene
        colour = await workerCall({ type: 'silkpng', ops: sc.top.silk, W: sc.W, H: sc.H, settings: sc.settings, ppmm: 600 / 25.4 });
      }
      const { blob, name } = await gerberZip(sc, settings, colour);
      download(blob, name);
      toast(`Saved ${name}`);
    } else if (kind === 'svg') {
      const { blob, name } = await svgZip(ctx.scene, settings);
      download(blob, name);
      toast(`Saved ${name}`);
    } else if (kind === 'png') {
      const blob = await v3.snapshot(2);
      const name = `${safeName(settings.output.name)}-render.png`;
      download(blob, name);
      toast(`Saved ${name}`);
    }
  } catch (err) {
    console.error(err);
    toast(`Export failed: ${err.message || err}`, true);
  }
});

$('settingsInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const raw = data.settings || data;
    const merged = migrateSettings(mergeDefaults(DEFAULTS, raw), raw);
    for (const k of Object.keys(settings)) settings[k] = merged[k];
    if (data.view) { Object.assign(view, mergeDefaults(VIEW_DEFAULTS, data.view)); v3.setView(view); for (const c of sceneCtls) c.update(); }
    onChange('*');
    toast(`Loaded settings from ${file.name}`);
  } catch {
    toast('That file is not an ArtPCB settings file.', true);
  }
});

/* ---------------------------------------------------------------- view modes */

let mode = '3d';
function setMode(m) {
  mode = m;
  $('view3d').classList.toggle('off', m !== '3d');
  $('view2d').classList.toggle('off', m !== '2d');
  $('stage').classList.toggle('mode-2d', m === '2d');
  v3.paused = m !== '3d';
  if (m === '3d') v3.dirty = true;
  $('tools3d').hidden = m !== '3d';
  $('tools2d').hidden = m !== '2d';
  $('stackup').hidden = m !== '2d';
  $('sceneBtn').hidden = m !== '3d';
  if (m !== '3d') togglePop($('sceneBtn'), scenePop, false);
  if (m === '2d') v2.resize();
  const radio = document.querySelector(`input[name="viewmode"][value="${m}"]`);
  if (radio) radio.checked = true;
}
document.querySelectorAll('input[name="viewmode"]').forEach((r) => r.addEventListener('change', () => r.checked && setMode(r.value)));
document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => v3.preset(b.dataset.cam)));
$('flipBtn').addEventListener('click', () => {
  const flipped = v3.flip();
  $('flipBtn').textContent = flipped ? 'show front' : 'show back';
});
$('fitBtn').addEventListener('click', () => v2.fit());

const stack = createStackup($('stackup'), {
  getSide: () => v2.side,
  setSide: (s) => {
    v2.setSide(s);
    document.querySelector(`input[name="side"][value="${s}"]`).checked = true;
    stack.update(settings.finish, settings.board.thickness);
  },
  vis: v2.vis,
  onToggle: (k, on) => { v2.setVisible(k, on); stack.update(settings.finish, settings.board.thickness); },
});
document.querySelectorAll('input[name="side"]').forEach((r) => r.addEventListener('change', () => {
  if (!r.checked) return;
  v2.setSide(r.value);
  stack.update(settings.finish, settings.board.thickness);
}));
stack.update(settings.finish, settings.board.thickness);

/* ---------------------------------------------------------------- theme (shared with ncgg.dev) */

function applyTheme() {
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  $('themeLabel').textContent = light ? 'dark' : 'light';
  $('themeBtn').setAttribute('aria-label', `Switch to ${light ? 'dark' : 'light'} mode`);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', light ? '#f2f2f2' : '#000000');
  v3.setTheme(light ? 'light' : 'dark');
  const cs = getComputedStyle(document.documentElement);
  v2.setBackground(cs.getPropertyValue('--stage').trim(), cs.getPropertyValue('--fg-rgb').trim());
  panel.update();
}
$('themeBtn').addEventListener('click', () => {
  const light = document.documentElement.getAttribute('data-theme') !== 'light';
  if (light) document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem('ncgg:theme', light ? 'light' : 'dark'); } catch { /* private mode */ }
  applyTheme();
});
applyTheme();

/* ---------------------------------------------------------------- readout, busy, toast */

const nf = new Intl.NumberFormat();
function updateReadout() {
  const sc = ctx.scene;
  if (!sc) return;
  const st = sc.stats;
  const m = settings.art.mode;
  let meta;
  if (m === 'tonal') meta = `${settings.art.tonal.levels} tone bands, ${nf.format(st.loops)} shapes`;
  else if (m === 'halftone') meta = `${nf.format(st.dots || 0)} dots`;
  else if (m === 'lines') meta = `${nf.format(st.lines || 0)} line segments`;
  else meta = `${nf.format(st.traces || 0)} traces, ${nf.format(st.vias || 0)} vias, ${nf.format(st.pads || 0)} pads`;
  if (sc.npth.length) meta += `, ${sc.npth.length} mounting holes`;
  if (st.zones) meta += `, ${st.zones} ${st.zones === 1 ? 'area' : 'areas'} without metal`;
  const r = $('readout');
  r.innerHTML = '';
  const dim = document.createElement('div');
  dim.className = 'dim';
  dim.textContent = `${sc.W.toFixed(1)} × ${sc.H.toFixed(1)} `;
  const small = document.createElement('small');
  small.textContent = `mm, ${settings.board.thickness} mm thick`;
  dim.append(small);
  const meta2 = document.createElement('div');
  meta2.className = 'meta';
  meta2.textContent = meta;
  r.append(dim, meta2);
}

function setBusy(text) {
  $('busy').hidden = !text;
  if (text) $('busyText').textContent = text;
}

let toastT = null;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('error', error);
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), error ? 7000 : 3200);
}

/* ---------------------------------------------------------------- image input */

async function loadFile(file) {
  if (!file || !file.type.startsWith('image/')) { toast('That file is not an image. Use a PNG, JPEG, WebP or SVG.', true); return; }
  try {
    const img = await imageFromFile(file);
    await useImage(img);
    if (!settings.output.name || settings.output.name === 'artpcb') {
      settings.output.name = safeName(file.name.replace(/\.[^.]+$/, '')).slice(0, 40) || 'artpcb';
    }
  } catch (err) {
    toast(`Could not read that image: ${err.message || err}`, true);
  }
}
$('fileInput').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  dragDepth++;
  $('drop').hidden = false;
});
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (f) loadFile(f);
});
window.addEventListener('paste', (e) => {
  if (e.target.closest && e.target.closest('input, textarea')) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (item) loadFile(item.getAsFile());
});

/* ---------------------------------------------------------------- start */

ctx.editor = createEditor({
  stage: $('stage'), v2, store, ctx,
  setMode, getMode: () => mode,
  onClose: () => panel.update(),
});
setMode('3d');
makeSample().then(useImage);

// expose for debugging in devtools
window.artpcb = { settings, view, ctx, v3, v2, store };
