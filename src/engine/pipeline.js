// Orchestrates image -> board scene. Pure JS (no DOM) so it also runs in Node.
import { grayFromRGBA, autoLevels, localContrast, adjustTone, gaussianBlur, sharpen, histogram } from './field.js';
import { close, open, dilate } from './morph.js';
import { largestSolid, traceContours, contoursToOps, maskToOps } from './contour.js';
import { bridgeContours } from './geom.js';
import { buildOutline, boardInside, placeHoles, boardFields, zonePolys, zoneMask } from './board.js';
import { dilate as dilateMask } from './morph.js';
import { FINISHES } from './materials.js';
import { genTonal, genHalftone, genLines, genCircuit } from './generators.js';

export const FAB_LIMITS = { copper: 0.127, spacing: 0.127, drill: 0.3, ring: 0.13, silk: 0.15, edge: 0.3 };

// input: { s, rgba, gw, gh, res, W, H, hasAlpha, textMask? }
export function generate(input) {
  const { s, rgba, gw, gh, res, W, H } = input;
  const t0 = Date.now();
  const im = s.image;

  // 1. grayscale field
  const { G: G0, A } = grayFromRGBA(rgba, gw, gh, im.channel, im.transparent);
  let G = G0;
  if (im.autoLevels) autoLevels(G);
  if (im.localContrast > 0) localContrast(G, gw, gh, im.localContrast, Math.max(2, (+im.localSize || 15) * res));
  adjustTone(G, im);
  if (im.blur > 0) G = gaussianBlur(G, gw, gh, im.blur * res);
  if (im.sharpen > 0) sharpen(G, gw, gh, im.sharpen, Math.max(1, 0.4 * res));
  const hist = histogram(G, 128);

  // 2. board outline
  let silPoly = null;
  const warnings = [];
  if (s.board.shape === 'silhouette') {
    silPoly = silhouette(s, G, A, gw, gh, res, input.hasAlpha);
    if (!silPoly) warnings.push('No clear subject found for the silhouette outline. Using a rectangle instead.');
  }
  const outline = buildOutline(s, W, H, silPoly);
  const base = boardInside(outline, gw, gh, res);
  const { npth: holes, keyring } = placeHoles(s, W, H, outline, base, gw, gh, res);
  const keepHoles = keyring && keyring.plated ? [...holes, { x: keyring.x, y: keyring.y, d: keyring.d, keep: keyring.pad / 2 }] : holes;
  const edgeClear = Math.max(0, +s.board.edgeClearance);
  const fields = boardFields(base, keepHoles, gw, gh, res, edgeClear, 0.5);
  const { allowed, insideDist } = fields;
  const ov = s.overlay;
  const outlineW = Math.max(0.1, +ov.outlineWidth || 0.3);

  // 3. overlay areas (frame, text); drawn after the art, each with its finish
  const overlayMasks = [];
  if (s.overlay.frame !== 'none') {
    const fw = Math.max(0.1, +s.overlay.frameWidth), fi = Math.max(0, +s.overlay.frameInset);
    const m = new Uint8Array(gw * gh);
    const a = edgeClear + fi, b = a + fw;
    for (let i = 0; i < m.length; i++) {
      const d = insideDist[i];
      if (d >= a && d <= b && allowed[i] >= 0) m[i] = 1;
    }
    overlayMasks.push({ mask: m, finish: s.overlay.frame });
  }
  // exposed-metal outlines along the board edge and around holes
  if (ov.outlines && (ov.outlineEdge || ov.outlineHoles)) {
    const m = new Uint8Array(gw * gh);
    let any = false;
    for (let i = 0; i < m.length; i++) {
      const a = allowed[i];
      if (a < 0) continue;
      const e = insideDist[i] - edgeClear;
      if ((ov.outlineEdge && e <= outlineW) || (ov.outlineHoles && a <= outlineW && e - a > 0.02)) { m[i] = 1; any = true; }
    }
    if (any) overlayMasks.push({ mask: m, finish: 'exposed' });
  }
  if (input.textMask && s.overlay.text.trim()) {
    const m = input.textMask;
    for (let i = 0; i < m.length; i++) if (allowed[i] < 0) m[i] = 0;
    overlayMasks.push({ mask: m, finish: s.overlay.textFinish });
  }

  // areas with no metal (NFC, antennas): traces and pads keep out of them,
  // and every copper layer is cleared over them at the end
  const zones = (s.board.zones || []).filter((z) => +z.w >= 0.5 && +z.h >= 0.5);
  const zMask = zones.length ? zoneMask(zones, gw, gh, res) : null;

  // 4. generator context
  let pourCache = null, keepOut = null;
  const ctx = {
    s, W, H, res, gw, gh, G, allowed, warnings,
    minGap: Math.max(0.1, +s.output.minGap || 0.15),
    stats: {}, checks: {},
    // outlines between tone bands, from the band generator; drawn under text
    // and frame, and kept clear by traces like any other overlay
    addOutline(edge) {
      if (!ov.outlines || ov.outlineBands === false) return;
      const r = (outlineW * res - 2) / 2;
      const m = r >= 0.5 ? dilateMask(edge, gw, gh, r) : edge;
      for (let i = 0; i < m.length; i++) if (allowed[i] < 0) m[i] = 0;
      overlayMasks.unshift({ mask: m, finish: 'exposed' });
      keepOut = null;
    },
    allowedAt(x, y) {
      let i = Math.floor(x * res), j = Math.floor(y * res);
      if (i < 0 || j < 0 || i >= gw || j >= gh) return -1;
      return allowed[j * gw + i] - 0.5 / res;
    },
    pourOps() {
      if (!pourCache) {
        const m = new Uint8Array(gw * gh);
        for (let i = 0; i < m.length; i++) m[i] = allowed[i] >= 0 ? 1 : 0;
        pourCache = maskToOps(m, gw, gh, res, { style: 'smooth', smoothIter: 1, eps: 0.15 });
      }
      return pourCache;
    },
    // true near text or a frame, so traces and pads can stop before them
    keepOutAt(x, y) {
      if (!overlayMasks.length && !zMask) return false;
      if (!keepOut) {
        let m = new Uint8Array(gw * gh);
        for (const ov of overlayMasks) for (let i = 0; i < m.length; i++) if (ov.mask[i]) m[i] = 1;
        if (zMask) for (let i = 0; i < m.length; i++) if (zMask[i]) m[i] = 1;
        keepOut = dilate(m, gw, gh, (ctx.minGap + 0.35) * res);
      }
      const i = Math.floor(x * res), j = Math.floor(y * res);
      return i >= 0 && j >= 0 && i < gw && j < gh && keepOut[j * gw + i] !== 0;
    },
  };

  const mode = s.art.mode;
  const gen = mode === 'halftone' ? genHalftone : mode === 'lines' ? genLines : mode === 'circuit' ? genCircuit : genTonal;
  const res0 = gen(ctx);
  const top = res0.layers;
  delete top._pour;

  // 5. overlays on top of the art
  for (const ov of overlayMasks) {
    const cont = traceContours(ov.mask, gw, gh, { style: 'smooth', smoothIter: 1, eps: 0.12 });
    if (!cont.length) continue;
    const polys = bridgeContours(cont).map((p) => {
      const f = new Float32Array(p.length);
      for (let i = 0; i < p.length; i++) f[i] = p[i] / res;
      return f;
    });
    const fin = FINISHES[ov.finish] || FINISHES.silk;
    top.copper.push({ kind: 'regions', pol: fin.cu ? 'D' : 'C', loops: polys });
    top.mask.push({ kind: 'regions', pol: fin.open ? 'D' : 'C', loops: polys });
    top.silk.push({ kind: 'regions', pol: fin.silk ? 'D' : 'C', loops: polys });
  }

  // 6. bottom side
  const bottom = { copper: [], mask: [], silk: [] };
  // a plated keyring hole: an exposed copper ring on both sides
  const pth = (res0.pth || []).slice();
  if (keyring && keyring.plated) {
    const exp = Math.max(0, +s.finish.maskExpansion || 0);
    const P = new Float32Array([keyring.x, keyring.y]);
    const fl = (pol, d) => ({ kind: 'flashes', pol, shape: 'circle', d, rot: 0, pts: P });
    top.copper.push(fl('D', keyring.pad));
    top.mask.push(fl('D', keyring.pad + 2 * exp));
    top.silk.push(fl('C', keyring.pad + 2 * exp + 0.1));
    bottom.copper.push(fl('D', keyring.pad));
    bottom.mask.push(fl('D', keyring.pad + 2 * exp));
    pth.push({ x: keyring.x, y: keyring.y, d: keyring.d });
  }
  if (s.finish.back === 'pour' || s.finish.back === 'exposed') bottom.copper.push(...ctx.pourOps());
  if (s.finish.back === 'exposed') bottom.mask.push(...ctx.pourOps());
  if (res0.bottomVias) {
    const bv = res0.bottomVias;
    bottom.copper.push({ kind: 'flashes', pol: 'D', shape: 'circle', d: bv.d, rot: 0, pts: bv.pts });
    if (bv.open) bottom.mask.push({ kind: 'flashes', pol: 'D', shape: 'circle', d: bv.open, rot: 0, pts: bv.pts });
  }

  // no-metal zones: clear copper on both sides, last, so nothing paints over them
  let zoneArea = 0, zoneHits = 0;
  if (zones.length) {
    // drop copper dots and pads that touch a zone rather than leave clipped slivers
    const near = (x, y, m) => zones.some((z) => {
      const u = (x - z.x - z.w / 2) / (z.w / 2 + m), v = (y - z.y - z.h / 2) / (z.h / 2 + m);
      return z.shape === 'ellipse' ? u * u + v * v < 1 : Math.abs(u) < 1 && Math.abs(v) < 1;
    });
    for (const L of [top.copper, bottom.copper]) {
      for (const op of L) {
        if (op.kind !== 'flashes' || op.pol !== 'D') continue;
        const m = op.d / 2, keep = [];
        for (let i = 0; i < op.pts.length; i += 2) if (!near(op.pts[i], op.pts[i + 1], m)) keep.push(op.pts[i], op.pts[i + 1]);
        if (keep.length !== op.pts.length) op.pts = new Float32Array(keep);
      }
    }
    const loops = zonePolys(zones);
    const clear = { kind: 'regions', pol: 'C', loops };
    top.copper.push(clear);
    bottom.copper.push({ ...clear });
    for (const z of zones) zoneArea += z.shape === 'ellipse' ? (Math.PI * z.w * z.h) / 4 : z.w * z.h;
    const inZone = (x, y) => zones.some((z) => {
      const u = (x - z.x - z.w / 2) / (z.w / 2), v = (y - z.y - z.h / 2) / (z.h / 2);
      return z.shape === 'ellipse' ? u * u + v * v <= 1.05 : Math.abs(u) <= 1.02 && Math.abs(v) <= 1.02;
    });
    for (const h of pth) if (inZone(h.x, h.y)) zoneHits++;
    if (zoneHits) warnings.push(`${zoneHits === 1 ? 'A plated hole sits' : `${zoneHits} plated holes sit`} in an area without metal. Move the area or the hole.`);
  }

  // 7. checks & stats
  for (const L of [top.copper, top.mask, top.silk]) {
    for (let i = L.length - 1; i >= 0; i--) {
      const op = L[i];
      const empty = (op.kind === 'regions' && !op.loops.length) || (op.kind === 'tracks' && !op.paths.length) || (op.kind === 'flashes' && !op.pts.length);
      if (empty) L.splice(i, 1);
    }
  }
  const stats = { ...ctx.stats, ...countOps(top), drills: pth.length + holes.length };
  if (zones.length) { stats.zones = zones.length; stats.zoneArea = zoneArea; }
  const checks = buildChecks(s, ctx.checks, res0, holes, W, H, top, keyring);
  stats.ms = Date.now() - t0;

  return {
    W, H,
    thickness: +s.board.thickness,
    outline,
    top, bottom,
    pth,
    npth: holes,
    histogram: hist,
    tonalThresholds: ctx.tonalThresholds || null,
    stats, checks, warnings,
  };
}

function countOps(layers) {
  let loops = 0, verts = 0, flashes = 0, tracks = 0;
  for (const L of Object.values(layers)) {
    for (const op of L) {
      if (op.kind === 'regions') { loops += op.loops.length; for (const l of op.loops) verts += l.length / 2; }
      else if (op.kind === 'tracks') tracks += op.paths.length;
      else flashes += op.pts.length / 2;
    }
  }
  return { loops, verts, flashes, tracks };
}

function buildChecks(s, c, res0, holes, W, H, top, keyring) {
  const L = FAB_LIMITS;
  const out = [];
  const mode = s.art.mode;
  const minCopper = mode === 'tonal' ? +s.art.tonal.minFeature : c.minCopper;
  if (minCopper != null) {
    out.push({ id: 'copper', label: 'Smallest feature', value: minCopper, limit: L.copper, ok: minCopper >= L.copper - 1e-6, unit: 'mm' });
  }
  if (mode !== 'tonal') {
    if (c.spacing == null) out.push({ id: 'spacing', label: 'Feature spacing', value: null, limit: L.spacing, ok: false, note: 'Dots may touch' });
    else out.push({ id: 'spacing', label: 'Feature spacing', value: c.spacing, limit: L.spacing, ok: c.spacing >= L.spacing - 1e-6, unit: 'mm' });
  }
  const hasSilk = top.silk.some((op) => op.pol === 'D');
  if (hasSilk && (mode === 'tonal' || c.silk != null)) {
    const v = mode === 'tonal' ? +s.art.tonal.minFeature : c.silk;
    out.push({ id: 'silk', label: 'Silkscreen line', value: v, limit: L.silk, ok: v >= L.silk - 1e-6, unit: 'mm' });
  }
  if (c.drill != null) {
    out.push({ id: 'drill', label: 'Smallest drill', value: c.drill, limit: L.drill, ok: c.drill >= L.drill - 1e-6, unit: 'mm' });
    out.push({ id: 'ring', label: 'Via annular ring', value: c.ring, limit: L.ring, ok: c.ring >= L.ring - 1e-6, unit: 'mm' });
  }
  if (s.overlay.outlines) {
    const w = +s.overlay.outlineWidth;
    out.push({ id: 'outline', label: 'Metal outline', value: w, limit: L.copper, ok: w >= L.copper - 1e-6, unit: 'mm' });
  }
  if (keyring) {
    const wall = +s.board.keyringWall;
    out.push({ id: 'keyring', label: 'Board around keyring', value: wall, limit: 1.5, ok: wall >= 1.5 - 1e-6, unit: 'mm' });
  }
  const ec = +s.board.edgeClearance;
  out.push({ id: 'edge', label: 'Copper to edge', value: ec, limit: L.edge, ok: ec >= L.edge - 1e-6, unit: 'mm' });
  out.push({ id: 'size', label: 'Board size', value: `${fmt(W)} × ${fmt(H)}`, ok: W >= 10 && H >= 10, unit: 'mm' });
  void holes; void res0;
  return out;
}

const fmt = (v) => (Math.round(v * 10) / 10).toString();

function silhouette(s, G, A, gw, gh, res, hasAlpha) {
  const b = s.board;
  const n = gw * gh;
  let m = new Uint8Array(n);
  const useAlpha = b.silSource === 'alpha' || (b.silSource === 'auto' && hasAlpha);
  if (useAlpha) {
    for (let i = 0; i < n; i++) m[i] = A[i] > 127 ? 1 : 0;
  } else {
    const th = +b.silThreshold;
    for (let i = 0; i < n; i++) {
      const dark = G[i] < th;
      m[i] = (b.silInvert ? !dark : dark) ? 1 : 0;
    }
  }
  const pad = Math.max(0, +b.silPadding) * res;
  if (pad > 0.5) m = dilate(m, gw, gh, pad);
  const r = Math.max(0.5, +b.silSmooth) * res;
  m = open(close(m, gw, gh, r), gw, gh, r);
  const { mask, found } = largestSolid(m, gw, gh);
  if (!found) return null;
  const cont = traceContours(mask, gw, gh, { style: 'smooth', smoothIter: 4, eps: 0.35 });
  let best = null;
  for (const c of cont) if (c.depth === 1 && (!best || c.area > best.area)) best = c;
  if (!best || best.area < 100) return null;
  return best.pts.map((v) => v / res);
}

export { contoursToOps };
