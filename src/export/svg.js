// SVG export of the layer artwork. Polarity is reproduced with SVG masks so
// the drawing matches the Gerber files exactly.
import { MASKS, SURFACES, SILKS, FR4, rgbCss } from '../engine/materials.js';

const f4 = (v) => (Math.round(v * 1e4) / 1e4).toString();

function loopsPath(loops) {
  let d = '';
  for (const l of loops) {
    if (l.length < 6) continue;
    d += `M${f4(l[0])} ${f4(l[1])}`;
    for (let i = 2; i < l.length; i += 2) d += `L${f4(l[i])} ${f4(l[i + 1])}`;
    d += 'Z';
  }
  return d;
}

function opsToMaskContent(ops, dark, light) {
  const parts = [];
  for (const op of ops) {
    const col = op.pol === 'D' ? dark : light;
    if (op.kind === 'regions') {
      const d = loopsPath(op.loops);
      if (d) parts.push(`<path d="${d}" fill="${col}"/>`);
    } else if (op.kind === 'tracks') {
      let d = '';
      for (const p of op.paths) {
        d += `M${f4(p[0])} ${f4(p[1])}`;
        for (let i = 2; i < p.length; i += 2) d += `L${f4(p[i])} ${f4(p[i + 1])}`;
      }
      if (d) parts.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${f4(op.w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
    } else if (op.kind === 'flashes') {
      const p = op.pts;
      const r = op.d / 2;
      let d = '';
      if (op.shape === 'circle') {
        for (let i = 0; i < p.length; i += 2) {
          d += `M${f4(p[i] - r)} ${f4(p[i + 1])}a${f4(r)} ${f4(r)} 0 1 0 ${f4(2 * r)} 0a${f4(r)} ${f4(r)} 0 1 0 ${f4(-2 * r)} 0Z`;
        }
      } else {
        const a0 = ((op.rot || 0) * Math.PI) / 180;
        for (let i = 0; i < p.length; i += 2) {
          for (let k = 0; k < 4; k++) {
            const a = a0 + (k * Math.PI) / 2;
            d += `${k ? 'L' : 'M'}${f4(p[i] + r * Math.cos(a))} ${f4(p[i + 1] + r * Math.sin(a))}`;
          }
          d += 'Z';
        }
      }
      if (d) parts.push(`<path d="${d}" fill="${col}"/>`);
    }
  }
  return parts.join('\n');
}

function holesPath(holes) {
  let d = '';
  for (const h of holes) {
    const r = h.d / 2;
    d += `M${f4(h.x - r)} ${f4(h.y)}a${f4(r)} ${f4(r)} 0 1 0 ${f4(2 * r)} 0a${f4(r)} ${f4(r)} 0 1 0 ${f4(-2 * r)} 0Z`;
  }
  return d;
}

function svgOpen(W, H) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${f4(W)}mm" height="${f4(H)}mm" viewBox="0 0 ${f4(W)} ${f4(H)}">`;
}

// One layer, black artwork on transparent background.
export function layerSVG(scene, ops, { invert = false } = {}) {
  const { W, H } = scene;
  const id = 'm';
  const base = invert ? `<rect x="0" y="0" width="${f4(W)}" height="${f4(H)}" fill="white"/>` : '';
  const content = invert ? opsToMaskContent(ops, 'black', 'white') : opsToMaskContent(ops, 'white', 'black');
  return `${svgOpen(W, H)}
<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${f4(W)}" height="${f4(H)}">${base}
${content}
</mask></defs>
<rect x="0" y="0" width="${f4(W)}" height="${f4(H)}" fill="#000" mask="url(#${id})"/>
</svg>\n`;
}

// Coloured preview of one side as the board would look. `silkHref` is an
// image of the board area used for full-colour silkscreen.
export function compositeSVG(scene, finish, side = 'top', silkHref = null) {
  const { W, H } = scene;
  const L = scene[side];
  const mask = MASKS[finish.mask] || MASKS.green;
  const metal = (SURFACES[finish.surface] || SURFACES.enig).color;
  const silk = (SILKS[finish.silk] || SILKS.white).color;
  const outlinePath = loopsPath([scene.outline.poly]);
  const rect = (fill, m) => `<rect x="0" y="0" width="${f4(W)}" height="${f4(H)}" fill="${fill}"${m ? ` mask="url(#${m})"` : ''}/>`;
  return `${svgOpen(W, H)}
<defs>
<clipPath id="board"><path d="${outlinePath}"/></clipPath>
<mask id="cu" maskUnits="userSpaceOnUse" x="0" y="0" width="${f4(W)}" height="${f4(H)}">
${opsToMaskContent(L.copper, 'white', 'black')}
</mask>
<mask id="open" maskUnits="userSpaceOnUse" x="0" y="0" width="${f4(W)}" height="${f4(H)}">
${opsToMaskContent(L.mask, 'white', 'black')}
</mask>
<mask id="masked" maskUnits="userSpaceOnUse" x="0" y="0" width="${f4(W)}" height="${f4(H)}">
${rect('white')}
${opsToMaskContent(L.mask, 'black', 'white')}
</mask>
<mask id="silk" maskUnits="userSpaceOnUse" x="0" y="0" width="${f4(W)}" height="${f4(H)}">
${opsToMaskContent(L.silk, 'white', 'black')}
</mask>
</defs>
<g clip-path="url(#board)">
<g id="substrate">${rect(rgbCss(FR4))}</g>
<g id="copper">${rect(rgbCss(metal), 'cu')}</g>
<g id="soldermask" mask="url(#masked)">
${rect(rgbCss(mask.fr4))}
<g mask="url(#cu)">${rect(rgbCss(mask.cu))}</g>
</g>
<g id="silkscreen" mask="url(#masked)">${silkHref
    ? `<image href="${silkHref}" x="0" y="0" width="${f4(W)}" height="${f4(H)}" preserveAspectRatio="none" mask="url(#silk)"/>`
    : rect(rgbCss(silk), 'silk')}</g>
</g>
<path id="drills" d="${holesPath([...scene.pth, ...scene.npth])}" fill="#fff"/>
<path id="outline" d="${outlinePath}" fill="none" stroke="#222" stroke-width="0.1"/>
</svg>\n`;
}
