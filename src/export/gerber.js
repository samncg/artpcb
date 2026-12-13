// Gerber RS-274X (with X2 file attributes) and Excellon writers.
// Board space is mm with y pointing down; Gerber/Excellon use y up with the
// origin at the board's bottom-left corner, so y' = H - y.

const VERSION = '1.0';

const c6 = (v) => String(Math.round(v * 1e6));
const n6 = (v) => (Math.round(v * 1e6) / 1e6).toFixed(6);

function header(func, polarity, date) {
  return [
    'G04 ArtPCB - image to PCB artwork*',
    `%TF.GenerationSoftware,ArtPCB,ArtPCB,${VERSION}*%`,
    `%TF.CreationDate,${date}*%`,
    '%TF.SameCoordinates,Original*%',
    `%TF.FileFunction,${func}*%`,
    `%TF.FilePolarity,${polarity}*%`,
    '%FSLAX46Y46*%',
    '%MOMM*%',
  ];
}

export function isoDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  const a = Math.abs(tz);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

function apertureKey(op) {
  if (op.kind === 'tracks') return `C,${n6(op.w)}`;
  if (op.kind === 'flashes') {
    if (op.shape === 'circle') return `C,${n6(op.d)}`;
    let rot = -(op.rot || 0) % 360;
    if (rot < 0) rot += 360;
    return `P,${n6(op.d)}X4X${rot.toFixed(3)}`;
  }
  return null;
}

export function writeGerberLayer(ops, { H, func, polarity = 'Positive', date = isoDate() }) {
  const out = header(func, polarity, date);
  const apMap = new Map();
  let next = 10;
  for (const op of ops) {
    const k = apertureKey(op);
    if (k && !apMap.has(k)) {
      apMap.set(k, next);
      out.push(`%ADD${next}${k}*%`);
      next++;
    }
  }
  out.push('%LPD*%');
  out.push('G01*');
  let pol = 'D';
  let ap = -1;
  const xy = (x, y) => `X${c6(x)}Y${c6(H - y)}`;
  for (const op of ops) {
    if (op.pol !== pol) {
      out.push(op.pol === 'C' ? '%LPC*%' : '%LPD*%');
      pol = op.pol;
    }
    if (op.kind === 'regions') {
      for (const loop of op.loops) {
        // round & dedupe so no zero-length segments end up in the file
        const pts = [];
        let lx = null, ly = null;
        for (let i = 0; i < loop.length; i += 2) {
          const X = Math.round(loop[i] * 1e6), Y = Math.round((H - loop[i + 1]) * 1e6);
          if (X === lx && Y === ly) continue;
          pts.push(X, Y);
          lx = X; ly = Y;
        }
        if (pts.length > 2 && pts[0] === pts[pts.length - 2] && pts[1] === pts[pts.length - 1]) pts.length -= 2;
        if (pts.length < 6) continue;
        out.push('G36*');
        out.push(`X${pts[0]}Y${pts[1]}D02*`);
        for (let i = 2; i < pts.length; i += 2) out.push(`X${pts[i]}Y${pts[i + 1]}D01*`);
        out.push(`X${pts[0]}Y${pts[1]}D01*`);
        out.push('G37*');
      }
    } else if (op.kind === 'tracks') {
      const d = apMap.get(apertureKey(op));
      if (d !== ap) { out.push(`D${d}*`); ap = d; }
      for (const p of op.paths) {
        if (p.length < 4) continue;
        out.push(`${xy(p[0], p[1])}D02*`);
        for (let i = 2; i < p.length; i += 2) out.push(`${xy(p[i], p[i + 1])}D01*`);
      }
    } else if (op.kind === 'flashes') {
      const d = apMap.get(apertureKey(op));
      if (d !== ap) { out.push(`D${d}*`); ap = d; }
      const p = op.pts;
      for (let i = 0; i < p.length; i += 2) out.push(`${xy(p[i], p[i + 1])}D03*`);
    }
  }
  out.push('M02*');
  return out.join('\n') + '\n';
}

export function writeProfile(outline, { H, date = isoDate(), width = 0.1 }) {
  const out = header('Profile,NP', 'Positive', date);
  out.push('%TA.AperFunction,Profile*%');
  out.push(`%ADD10C,${n6(width)}*%`);
  out.push('%TD*%');
  out.push('%LPD*%');
  if (outline.segs.some((s) => s.t === 'A')) out.push('G75*');
  out.push('D10*');
  const xy = (x, y) => `X${c6(x)}Y${c6(H - y)}`;
  let lx = null, ly = null;
  for (const s of outline.segs) {
    if (lx === null || Math.abs(s.x1 - lx) > 1e-7 || Math.abs(s.y1 - ly) > 1e-7) out.push(`${xy(s.x1, s.y1)}D02*`);
    if (s.t === 'A') {
      // increasing angle in y-down space is clockwise on screen -> G02
      out.push(`G02${xy(s.x2, s.y2)}I${c6(s.cx - s.x1)}J${c6(s.y1 - s.cy)}D01*`);
    } else {
      out.push(`G01${xy(s.x2, s.y2)}D01*`);
    }
    lx = s.x2; ly = s.y2;
  }
  out.push('M02*');
  return out.join('\n') + '\n';
}

export function writeExcellon(holes, { H, plated, date = isoDate() }) {
  // Always keep a decimal point: "X4Y56" would be read with an implicit
  // zero-suppression format by many CAM tools.
  const fmt = (v) => (Math.round(v * 1000) / 1000).toFixed(3).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
  const tools = new Map();
  for (const h of holes) {
    const k = (Math.round(h.d * 1000) / 1000).toFixed(3);
    if (!tools.has(k)) tools.set(k, []);
    tools.get(k).push(h);
  }
  const keys = [...tools.keys()].sort((a, b) => +a - +b);
  const out = [
    'M48',
    `; DRILL file {ArtPCB ${VERSION}} date ${date}`,
    '; FORMAT={-:-/ absolute / metric / decimal}',
    `; #@! TF.CreationDate,${date}`,
    `; #@! TF.GenerationSoftware,ArtPCB,ArtPCB,${VERSION}`,
    plated ? '; #@! TF.FileFunction,Plated,1,2,PTH' : '; #@! TF.FileFunction,NonPlated,1,2,NPTH',
    'FMAT,2',
    'METRIC',
  ];
  keys.forEach((k, i) => {
    out.push(plated ? '; #@! TA.AperFunction,Plated,PTH,ViaDrill' : '; #@! TA.AperFunction,NonPlated,NPTH,ComponentDrill');
    out.push(`T${i + 1}C${k}`);
  });
  out.push('%', 'G90', 'G05');
  keys.forEach((k, i) => {
    out.push(`T${i + 1}`);
    for (const h of tools.get(k)) out.push(`X${fmt(h.x)}Y${fmt(H - h.y)}`);
  });
  out.push('M30');
  return out.join('\n') + '\n';
}

export const LAYER_FILES = [
  { key: 'top.copper', file: 'F_Cu.gtl', func: 'Copper,L1,Top', polarity: 'Positive' },
  { key: 'bottom.copper', file: 'B_Cu.gbl', func: 'Copper,L2,Bot', polarity: 'Positive' },
  { key: 'top.mask', file: 'F_Mask.gts', func: 'Soldermask,Top', polarity: 'Negative' },
  { key: 'bottom.mask', file: 'B_Mask.gbs', func: 'Soldermask,Bot', polarity: 'Negative' },
  { key: 'top.silk', file: 'F_Silkscreen.gto', func: 'Legend,Top', polarity: 'Positive' },
  { key: 'bottom.silk', file: 'B_Silkscreen.gbo', func: 'Legend,Bot', polarity: 'Positive' },
];

// Returns [{ name, content }] for every fabrication file.
export function fabricationFiles(scene, name = 'artpcb', date = isoDate()) {
  const H = scene.H;
  const files = [];
  for (const L of LAYER_FILES) {
    const [side, layer] = L.key.split('.');
    files.push({ name: `${name}-${L.file}`, content: writeGerberLayer(scene[side][layer], { H, func: L.func, polarity: L.polarity, date }) });
  }
  files.push({ name: `${name}-Edge_Cuts.gm1`, content: writeProfile(scene.outline, { H, date }) });
  files.push({ name: `${name}-PTH.drl`, content: writeExcellon(scene.pth, { H, plated: true, date }) });
  if (scene.npth.length) files.push({ name: `${name}-NPTH.drl`, content: writeExcellon(scene.npth, { H, plated: false, date }) });
  return files;
}
