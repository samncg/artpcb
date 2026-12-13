import JSZip from 'jszip';
import { fabricationFiles, isoDate } from './gerber.js';
import { layerSVG, compositeSVG } from './svg.js';
import { MASKS, SURFACES, SILKS } from '../engine/materials.js';
import { LAYER_FILES } from './gerber.js';

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export function safeName(s) {
  return (s || 'artpcb').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'artpcb';
}

let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Record the print resolution in a PNG (pHYs chunk) so it imports at 1:1.
export async function pngWithResolution(blob, ppmm) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const type = (o) => String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
  for (let o = 8; o + 8 <= buf.length;) {
    if (type(o) === 'pHYs') return blob;
    if (type(o) === 'IDAT') break;
    o += 12 + new DataView(buf.buffer, o, 4).getUint32(0);
  }
  const ppm = Math.round(ppmm * 1000);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
  dv.setUint32(8, ppm);
  dv.setUint32(12, ppm);
  chunk[16] = 1; // unit: metre
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const ihdrEnd = 8 + 12 + 13; // signature + IHDR
  return new Blob([buf.subarray(0, ihdrEnd), chunk, buf.subarray(ihdrEnd)], { type: 'image/png' });
}

export function bitmapDataURL(bitmap) {
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  c.getContext('2d').drawImage(bitmap, 0, 0);
  return c.toDataURL('image/png');
}

function readme(scene, s, files, colour) {
  const f = s.finish;
  const mm = (v) => `${(Math.round(v * 100) / 100).toFixed(2)} mm`;
  const shape = { rect: 'rectangle', rounded: 'rounded rectangle', circle: 'circle', ellipse: 'oval', silhouette: 'custom outline' }[scene.outline.shape];
  const lines = [
    `ArtPCB fabrication files: ${s.output.name}`,
    `Generated ${isoDate()}`,
    '',
    'Board',
    `  Size            ${mm(scene.W)} x ${mm(scene.H)} (${shape})`,
    `  Layers          2`,
    `  Thickness       ${s.board.thickness} mm`,
    `  Soldermask      ${MASKS[f.mask].name}, ${f.sheen}`,
    `  Silkscreen      ${SILKS[f.silk].name}`,
    `  Surface finish  ${SURFACES[f.surface].name}`,
    `  Copper weight   ${f.copper} oz`,
    `  Plated holes    ${scene.pth.length}${scene.pth.length ? ` (smallest ${mm(Math.min(...scene.pth.map((h) => h.d)))})` : ''}`,
    `  Mounting holes  ${scene.npth.length}${scene.npth.length ? ` (${mm(scene.npth[0].d)}, non-plated)` : ''}`,
    '',
    'Files (KiCad naming, recognised by most fabs)',
    ...files.map((x) => `  ${x.name}`),
    '',
    'Design checks',
    ...scene.checks.map((c) => `  ${c.ok ? 'ok    ' : 'REVIEW'}  ${c.label}: ${c.value == null ? c.note : typeof c.value === 'number' ? mm(c.value) : `${c.value} ${c.unit || ''}`}${c.limit ? ` (typical minimum ${c.limit} mm)` : ''}`),
    '',
    'Ordering notes',
    '  - This board is artwork. The copper shapes are not electrical nets, so',
    '    ignore any "no netlist" or "open circuit" warnings from the fab.',
    '  - Many fabs print an order number on the silkscreen. Ask for it to be',
    '    left off, or say where it may go, when you place the order.',
    '  - Exposed metal areas in the artwork rely on the soldermask openings in',
    '    the *_Mask files. Choose the surface finish listed above.',
    '',
  ];
  if (colour) {
    const dpi = Math.round(colour.ppmm * 25.4);
    lines.push(
      'Full-colour silkscreen',
      `  ${colour.file} holds the front silkscreen in the image's`,
      `  colours, transparent where nothing prints. It is ${colour.w} x ${colour.h} px,`,
      `  ${dpi} dpi, covering ${mm(scene.W)} x ${mm(scene.H)} from the board's top-left`,
      '  corner, the same frame as the outline file.',
      '  - JLCPCB prints full-colour silkscreen for boards made in EasyEDA. Place',
      `    this image on the top silkscreen layer at ${mm(scene.W)} x ${mm(scene.H)}, lined up`,
      '    with the board outline, and enable JLCPCB colour silkscreen.',
      '  - That process currently needs white soldermask and ENIG.',
      ...[
        f.mask !== 'white' ? `    This board is set to ${MASKS[f.mask].name.toLowerCase()} soldermask; change it to white.` : '',
        f.surface !== 'enig' ? `    This board is set to ${SURFACES[f.surface].name}; change it to ENIG.` : '',
      ].filter(Boolean),
      '  - Ordered from the Gerbers alone, F_Silkscreen prints in one colour',
      '    (usually white) in the same places.',
      '  - Check the fab\'s current requirements before ordering.',
      '',
    );
  }
  return lines.join('\n');
}

// colour: optional { blob, w, h, ppmm } full-colour silkscreen artwork
export async function gerberZip(scene, settings, colour = null) {
  const name = safeName(settings.output.name);
  const files = fabricationFiles(scene, name);
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.content);
  let colourInfo = null;
  if (colour) {
    colourInfo = { ...colour, file: `${name}-F_Silkscreen_colour.png` };
    zip.file(colourInfo.file, await pngWithResolution(colour.blob, colour.ppmm));
  }
  zip.file('README.txt', readme(scene, settings, colourInfo ? [...files, { name: colourInfo.file }] : files, colourInfo));
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), name: `${name}-gerbers.zip` };
}

export async function svgZip(scene, settings) {
  const name = safeName(settings.output.name);
  const zip = new JSZip();
  const silkHref = settings.finish.silk === 'image' && scene.colorMap ? bitmapDataURL(scene.colorMap) : null;
  zip.file(`${name}-preview-front.svg`, compositeSVG(scene, settings.finish, 'top', silkHref));
  zip.file(`${name}-preview-back.svg`, compositeSVG(scene, settings.finish, 'bottom'));
  for (const L of LAYER_FILES) {
    const [side, layer] = L.key.split('.');
    const label = L.file.split('.')[0];
    zip.file(`${name}-${label}.svg`, layerSVG(scene, scene[side][layer]));
  }
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), name: `${name}-layers-svg.zip` };
}
