// Cross-section legend: the board's layer stack drawn in its real colours.
// Each band toggles that layer in the 2D view.
import { el } from './controls.js';
import { MASKS, SURFACES, SILKS, FR4, rgbCss } from '../engine/materials.js';

export function createStackup(root, { getSide, setSide, vis, onToggle }) {
  const rows = [];
  const title = el('h2', { text: 'Layer stack' });
  root.append(title);
  const spec = [
    { side: 'top', key: 'silk', label: 'Silkscreen', h: 4 },
    { side: 'top', key: 'mask', label: 'Soldermask', h: 5 },
    { side: 'top', key: 'copper', label: 'Copper', h: 4 },
    { side: null, key: 'core', label: 'Core', h: 22 },
    { side: 'bottom', key: 'copper', label: 'Copper', h: 4 },
    { side: 'bottom', key: 'mask', label: 'Soldermask', h: 5 },
    { side: 'bottom', key: 'silk', label: 'Silkscreen', h: 4 },
    { sep: true },
    { side: null, key: 'drills', label: 'Drill holes', h: 8, pattern: true },
    { side: null, key: 'outline', label: 'Board outline', h: 8, outline: true },
  ];
  for (const s of spec) {
    if (s.sep) { root.append(el('div', { class: 'stack-sep' })); continue; }
    const band = el('span', { class: 'stack-band' });
    band.style.height = `${s.h}px`;
    const label = el('span', { class: 'stack-label' });
    const btn = el('button', { class: 'stack-row', type: 'button' }, band, label);
    btn.addEventListener('click', () => {
      if (s.side && s.side !== getSide()) { setSide(s.side); return; }
      onToggle(s.key, !vis[s.key]);
    });
    root.append(btn);
    rows.push({ s, btn, band, label });
  }
  return {
    update(finish, thickness) {
      const mask = MASKS[finish.mask] || MASKS.green;
      const metal = (SURFACES[finish.surface] || SURFACES.enig).color;
      const silk = (SILKS[finish.silk] || SILKS.white).color;
      const side = getSide();
      for (const r of rows) {
        const { s } = r;
        const col = { silk, mask: mask.fr4, copper: metal, core: FR4 }[s.key];
        if (col) r.band.style.background = rgbCss(col);
        if (s.pattern) r.band.style.background = 'radial-gradient(circle at 25% 50%, #1e2a31 3px, transparent 3.5px) 0 0 / 14px 8px, ' + rgbCss(FR4);
        if (s.outline) { r.band.style.background = 'transparent'; r.band.style.border = '1.5px solid rgba(255,255,255,0.7)'; }
        const sideText = s.side === 'top' ? 'front' : s.side === 'bottom' ? 'back' : '';
        r.label.textContent = s.key === 'core' ? `${s.label} ` : s.label;
        if (s.key === 'core') r.label.append(el('small', { text: `${thickness} mm FR-4` }));
        else if (sideText) r.label.append(el('small', { text: sideText }));
        const inactive = s.side && s.side !== side;
        r.btn.classList.toggle('inactive', !!inactive);
        r.btn.setAttribute('aria-pressed', inactive ? 'false' : String(!!vis[s.key]));
        r.btn.title = inactive ? `Show the ${sideText} of the board` : `${vis[s.key] ? 'Hide' : 'Show'} ${s.label.toLowerCase()}`;
        if (inactive) r.btn.removeAttribute('aria-pressed');
      }
    },
  };
}
