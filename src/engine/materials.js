// Physical finishes and their appearance. Shared by the generator, the
// texture composer, the 2D layer view and the settings panel.

// Which fabrication layers a finish turns on.
export const FINISHES = {
  mask_fr4: { cu: 0, open: 0, silk: 0, label: 'Soldermask' },
  mask_cu: { cu: 1, open: 0, silk: 0, label: 'Soldermask over copper' },
  exposed: { cu: 1, open: 1, silk: 0, label: 'Exposed metal' },
  bare_fr4: { cu: 0, open: 1, silk: 0, label: 'Bare substrate' },
  silk: { cu: 0, open: 0, silk: 1, label: 'Silkscreen' },
};

export const FINISH_ORDER = ['mask_fr4', 'mask_cu', 'exposed', 'bare_fr4', 'silk'];

// Soldermask albedo over bare laminate and over copper (sRGB 0-255).
export const MASKS = {
  green: { name: 'Green', fr4: [18, 78, 42], cu: [62, 134, 58] },
  black: { name: 'Black', fr4: [17, 18, 18], cu: [36, 36, 34] },
  blue: { name: 'Blue', fr4: [14, 44, 104], cu: [40, 86, 150] },
  red: { name: 'Red', fr4: [126, 20, 18], cu: [176, 56, 36] },
  purple: { name: 'Purple', fr4: [58, 26, 88], cu: [100, 58, 130] },
  white: { name: 'White', fr4: [236, 236, 230], cu: [226, 218, 196] },
  yellow: { name: 'Yellow', fr4: [204, 164, 24], cu: [218, 182, 64] },
};

export const SURFACES = {
  enig: { name: 'Gold (ENIG)', color: [242, 200, 122], rough: 0.2 },
  hasl: { name: 'Silver (HASL)', color: [214, 216, 220], rough: 0.3 },
  osp: { name: 'Bare copper', color: [236, 152, 112], rough: 0.24 },
};

// 'image' prints each spot in the image's own colour (full-colour UV silkscreen);
// its colour here stands in where no image colour is available.
export const SILKS = {
  image: { name: 'From image (full colour)', color: [236, 232, 224] },
  white: { name: 'White', color: [240, 240, 236] },
  black: { name: 'Black', color: [24, 24, 24] },
};

export const FR4 = [196, 182, 128];
export const FR4_EDGE = [176, 166, 120];

export function finishColor(fin, f) {
  const mask = MASKS[f.mask] || MASKS.green;
  switch (fin) {
    case 'mask_fr4': return mask.fr4;
    case 'mask_cu': return mask.cu;
    case 'exposed': return (SURFACES[f.surface] || SURFACES.enig).color;
    case 'bare_fr4': return FR4;
    case 'silk': return (SILKS[f.silk] || SILKS.white).color;
    default: return [128, 128, 128];
  }
}

export function finishLabel(fin, f) {
  if (fin === 'exposed') return (SURFACES[f.surface] || SURFACES.enig).name;
  return FINISHES[fin].label;
}

export const rgbCss = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
