// Builds PBR textures (albedo, clearcoat/roughness/metalness, normal) for one
// side of the board from rasterised fabrication layers.
import { MASKS, SURFACES, SILKS, FR4 } from './materials.js';

function hash2(ix, iy) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function blurInPlace(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * inv;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) {
        src[y * w + x] = acc * inv;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
  }
  return src;
}

// m: { cu, open, silk, board } Uint8Arrays (0..255), size tw x th
export function composeTextures(m, tw, th, texelMM, finish) {
  const n = tw * th;
  const albedo = new Uint8Array(n * 4);
  const pbr = new Uint8Array(n * 4);
  const normal = new Uint8Array(n * 4);
  const height = new Float32Array(n);
  const mask = MASKS[finish.mask] || MASKS.green;
  const surf = SURFACES[finish.surface] || SURFACES.enig;
  const silk = (SILKS[finish.silk] || SILKS.white).color;
  // full-colour silkscreen takes each texel's colour from the image
  const silkMap = finish.silk === 'image' && m.color ? m.color : null;
  const glossy = finish.sheen !== 'matte';
  const maskRough = glossy ? 0.4 : 0.74;
  const cc = glossy ? 1 : 0.28;
  const hCu = 0.035 * (+finish.copper || 1), hMask = 0.02, hSilk = 0.016;
  const hasl = finish.surface === 'hasl';
  const weaveP = (2 * Math.PI) / 0.5;
  const mfr = mask.fr4, mcu = mask.cu, sc = surf.color;

  for (let y = 0; y < th; y++) {
    const ymm = (y + 0.5) * texelMM;
    const wy = Math.sin(ymm * weaveP);
    for (let x = 0; x < tw; x++) {
      const i = y * tw + x;
      const c = m.cu[i] / 255, o = m.open[i] / 255, s = (m.silk[i] / 255) * (1 - o);
      const xmm = (x + 0.5) * texelMM;
      const weave = Math.sin(xmm * weaveP) * wy;
      // glass weave faintly visible through translucent mask on bare laminate
      const wm = 1 + 0.06 * weave * (1 - c);
      let r = (mfr[0] * wm) * (1 - c) + mcu[0] * c;
      let g = (mfr[1] * wm) * (1 - c) + mcu[1] * c;
      let b = (mfr[2] * wm) * (1 - c) + mcu[2] * c;
      let rough = maskRough;
      let hNoise = 0;
      if (o > 0) {
        let mr = sc[0], mg = sc[1], mb = sc[2], srough = surf.rough;
        if (hasl && c > 0) {
          const nz = vnoise(xmm * 7, ymm * 7) * 0.65 + vnoise(xmm * 19, ymm * 19) * 0.35;
          const k = 0.9 + 0.16 * nz;
          mr *= k; mg *= k; mb *= k;
          srough = 0.22 + 0.2 * nz;
          hNoise += c * o * 0.006 * nz;
        }
        const fw = 1 + 0.1 * weave;
        const er = FR4[0] * fw * (1 - c) + mr * c;
        const eg = FR4[1] * fw * (1 - c) + mg * c;
        const eb = FR4[2] * fw * (1 - c) + mb * c;
        r = r * (1 - o) + er * o;
        g = g * (1 - o) + eg * o;
        b = b * (1 - o) + eb * o;
        rough = maskRough * (1 - o) + (0.72 * (1 - c) + srough * c) * o;
      }
      if (s > 0) {
        const q = i * 4;
        const sr = silkMap ? silkMap[q] : silk[0], sg = silkMap ? silkMap[q + 1] : silk[1], sb = silkMap ? silkMap[q + 2] : silk[2];
        r = r * (1 - s) + sr * s;
        g = g * (1 - s) + sg * s;
        b = b * (1 - s) + sb * s;
        rough = rough * (1 - s) + 0.86 * s;
      }
      if (o < 1) hNoise += (1 - o) * 0.0012 * vnoise(xmm * 4, ymm * 4); // orange peel
      const metal = c * o * (1 - s);
      const clear = (1 - o) * (1 - s) * cc;
      height[i] = c * hCu + (1 - o) * hMask + s * hSilk + hNoise;
      const k = i * 4;
      albedo[k] = r > 255 ? 255 : r;
      albedo[k + 1] = g > 255 ? 255 : g;
      albedo[k + 2] = b > 255 ? 255 : b;
      albedo[k + 3] = m.board[i];
      pbr[k] = clear * 255;
      pbr[k + 1] = rough * 255;
      pbr[k + 2] = metal * 255;
      pbr[k + 3] = 255;
    }
  }
  // soft, conformal edges: mask and silk round over copper steps
  const br = Math.max(1, Math.round(0.03 / texelMM));
  blurInPlace(height, tw, th, br);
  const inv2 = 1 / (2 * texelMM);
  for (let y = 0; y < th; y++) {
    const ya = Math.max(0, y - 1) * tw, yb = Math.min(th - 1, y + 1) * tw;
    for (let x = 0; x < tw; x++) {
      const i = y * tw + x;
      const xa = Math.max(0, x - 1), xb = Math.min(tw - 1, x + 1);
      const dx = (height[y * tw + xb] - height[y * tw + xa]) * inv2;
      const dy = (height[yb + x] - height[ya + x]) * inv2;
      const L = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const k = i * 4;
      normal[k] = (-dx * L * 0.5 + 0.5) * 255;
      normal[k + 1] = (-dy * L * 0.5 + 0.5) * 255;
      normal[k + 2] = (L * 0.5 + 0.5) * 255;
      normal[k + 3] = 255;
    }
  }
  return { w: tw, h: th, albedo, pbr, normal };
}
