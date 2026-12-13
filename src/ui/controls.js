// Tiny declarative control builder. Each control reads and writes a dotted
// path on a store and can hide itself with `show(settings)`.

let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}
export function setPath(obj, path, v) {
  const ks = path.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
  o[ks[ks.length - 1]] = v;
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
export { el };

function fmt(v, digits) {
  return Number(v).toFixed(digits);
}

function rangeCtl(def, store) {
  const id = nextId('r');
  const digits = def.digits ?? (def.step >= 1 ? 0 : def.step >= 0.1 ? 1 : 2);
  const input = el('input', { type: 'range', id, min: def.min, max: def.max, step: def.step });
  const val = el('input', { class: 'val', type: 'text', inputmode: 'decimal', 'aria-label': `${def.label} value` });
  const head = el('div', { class: 'ctl-head' },
    el('label', { class: 'lbl', for: id, text: def.label }),
    el('span', { class: 'val-wrap' }, val, def.unit ? el('span', { class: 'unit', text: def.unit }) : null),
  );
  const root = el('div', { class: 'ctl' }, head, input);
  const paint = (v) => {
    const p = ((v - def.min) / (def.max - def.min)) * 100;
    input.style.setProperty('--p', `${Math.max(0, Math.min(100, p))}%`);
  };
  const map = def.map || { to: (v) => v, from: (v) => v };
  input.addEventListener('input', () => {
    const v = map.to(+input.value);
    val.value = fmt(+input.value, digits);
    paint(+input.value);
    store.set(def.path, v);
  });
  const commit = () => {
    let v = parseFloat(val.value.replace(',', '.'));
    if (!Number.isFinite(v)) { update(); return; }
    v = Math.max(def.hardMin ?? def.min, Math.min(def.hardMax ?? def.max, v));
    store.set(def.path, map.to(v));
    update();
  };
  val.addEventListener('change', commit);
  val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); val.blur(); } });
  function update() {
    const v = map.from(store.get(def.path));
    input.value = v;
    paint(v);
    if (document.activeElement !== val) val.value = fmt(v, digits);
  }
  return { root, update };
}

function segCtl(def, store) {
  const name = nextId('s');
  const inputs = [];
  const group = el('div', { class: 'seg full', role: 'radiogroup', 'aria-label': def.label });
  for (const [value, label] of def.options) {
    const inp = el('input', { type: 'radio', name, value: String(value), 'aria-label': label });
    inp.addEventListener('change', () => { if (inp.checked) store.set(def.path, typeof def.options[0][0] === 'number' ? +value : value); });
    inputs.push(inp);
    group.append(el('label', {}, inp, el('span', { text: label })));
  }
  const root = el('div', { class: 'ctl' }, def.label ? el('div', { class: 'lbl', text: def.label }) : null, group);
  return { root, update: () => { const v = String(store.get(def.path)); for (const i of inputs) i.checked = i.value === v; } };
}

function selectCtl(def, store) {
  const id = nextId('sel');
  const sel = el('select', { id });
  const opts = typeof def.options === 'function' ? def.options : () => def.options;
  const fill = () => {
    const cur = sel.value;
    sel.innerHTML = '';
    for (const [v, label] of opts(store.settings)) sel.append(el('option', { value: v, text: label }));
    if (cur) sel.value = cur;
  };
  fill();
  sel.addEventListener('change', () => store.set(def.path, sel.value));
  const root = el('div', { class: 'ctl' }, el('label', { class: 'lbl', for: id, text: def.label }), sel);
  return { root, update: () => { if (typeof def.options === 'function') fill(); sel.value = store.get(def.path); } };
}

function toggleCtl(def, store) {
  const id = nextId('t');
  const inp = el('input', { type: 'checkbox', id, role: 'switch' });
  const vals = def.values; // optional [onValue, offValue]
  inp.addEventListener('change', () => store.set(def.path, vals ? vals[inp.checked ? 0 : 1] : inp.checked));
  const root = el('label', { class: 'switch', for: id }, el('span', { class: 'lbl', text: def.label }), inp);
  return { root, update: () => { const v = store.get(def.path); inp.checked = vals ? v === vals[0] : !!v; } };
}

function textCtl(def, store) {
  const id = nextId('x');
  const inp = def.multiline
    ? el('textarea', { id, rows: 2, placeholder: def.placeholder || '' })
    : el('input', { type: 'text', id, placeholder: def.placeholder || '' });
  let t = null;
  inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => store.set(def.path, inp.value), 350); });
  const root = el('div', { class: 'ctl' }, el('label', { class: 'lbl', for: id, text: def.label }), inp);
  return { root, update: () => { if (document.activeElement !== inp) inp.value = store.get(def.path); } };
}

function swatchCtl(def, store) {
  const name = nextId('sw');
  const inputs = [];
  const wrap = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': def.label });
  for (const o of def.options) {
    const inp = el('input', { type: 'radio', name, value: o.value, 'aria-label': o.name, title: o.name });
    inp.addEventListener('change', () => inp.checked && store.set(def.path, o.value));
    inputs.push(inp);
    wrap.append(el('label', { title: o.name }, inp, el('span', { style: `background:${o.color}` })));
  }
  const cur = el('span', { class: 'sum-hint' });
  const root = el('div', { class: 'ctl' }, el('div', { class: 'ctl-head' }, el('span', { class: 'lbl', text: def.label }), cur), wrap);
  return {
    root,
    update: () => {
      const v = store.get(def.path);
      for (const i of inputs) i.checked = i.value === v;
      const o = def.options.find((x) => x.value === v);
      cur.textContent = o ? o.name : '';
    },
  };
}

function finishCtl(def, store, ctx) {
  const id = nextId('f');
  const chip = el('span', { class: 'chip', 'aria-hidden': 'true' });
  const sel = el('select', { id });
  sel.addEventListener('change', () => store.set(def.path, sel.value));
  const root = el('div', { class: 'ctl' },
    el('label', { class: 'lbl', for: id, text: def.label }),
    el('div', { class: 'finish-sel' }, chip, sel),
  );
  return {
    root,
    update: () => {
      const v = store.get(def.path);
      sel.innerHTML = '';
      for (const f of ctx.finishList(def.allow)) sel.append(el('option', { value: f.value, text: f.label }));
      sel.value = v;
      chip.style.background = ctx.finishCss(v);
    },
  };
}

export function buildControl(def, store, ctx) {
  let c;
  switch (def.type) {
    case 'range': c = rangeCtl(def, store); break;
    case 'seg': c = segCtl(def, store); break;
    case 'select': c = selectCtl(def, store); break;
    case 'toggle': c = toggleCtl(def, store); break;
    case 'text': c = textCtl(def, store); break;
    case 'swatches': c = swatchCtl(def, store); break;
    case 'finish': c = finishCtl(def, store, ctx); break;
    case 'custom': c = def.build(store, ctx); break;
    case 'note': c = { root: el('p', { class: 'hint', text: def.text }), update() {} }; break;
    default: throw new Error(`unknown control ${def.type}`);
  }
  const base = c.update;
  c.update = () => {
    const visible = def.show ? !!def.show(store.settings) : true;
    c.root.hidden = !visible;
    if (visible) base();
  };
  return c;
}

export function buildPanel(root, sections, store, ctx, nav) {
  const controls = [];
  const hints = [];
  const jumps = [];
  for (const sec of sections) {
    const body = el('div', { class: 'sec-body' });
    const hint = el('span', { class: 'sum-hint' });
    const det = el('details', { class: 'sec', open: sec.open !== false },
      el('summary', {}, el('h2', { text: sec.title }), hint),
      body,
    );
    if (nav) {
      const b = el('button', { type: 'button', text: sec.nav || sec.title.toLowerCase() });
      b.addEventListener('click', () => {
        det.open = true;
        det.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        det.querySelector('summary').focus({ preventScroll: true });
        spy(det);
      });
      nav.append(b);
      jumps.push({ det, b });
    }
    for (const def of sec.controls) {
      const c = buildControl(def, store, ctx);
      controls.push(c);
      body.append(c.root);
    }
    hints.push({ hint, fn: sec.hint });
    root.append(det);
  }
  // the index marks the section at the top of the panel
  let pinned = null, pinTimer = 0, frame = 0;
  function spy(force) {
    if (!jumps.length) return;
    if (force) { pinned = force; clearTimeout(pinTimer); pinTimer = setTimeout(() => { pinned = null; }, 900); }
    let cur = pinned;
    if (!cur) {
      const edge = nav.getBoundingClientRect().bottom + 24;
      cur = jumps[0].det;
      for (const j of jumps) if (j.det.getBoundingClientRect().top <= edge) cur = j.det;
    }
    for (const j of jumps) {
      const on = j.det === cur;
      j.b.classList.toggle('on', on);
      if (on) j.b.setAttribute('aria-current', 'true'); else j.b.removeAttribute('aria-current');
    }
  }
  if (nav) {
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => spy()); };
    root.addEventListener('scroll', onScroll, { passive: true });
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    root.addEventListener('toggle', onScroll, true);
    requestAnimationFrame(() => spy());
    // sticky headings sit just under the index where the page itself scrolls
    new ResizeObserver(() => document.documentElement.style.setProperty('--nav-h', `${nav.offsetHeight}px`)).observe(nav);
  }
  const update = () => {
    for (const c of controls) c.update();
    for (const h of hints) h.hint.textContent = h.fn ? h.fn(store.settings) : '';
  };
  update();
  return { update };
}
