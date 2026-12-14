// Bump when a default changes in a way saved settings should pick up.
export const SETTINGS_VERSION = 2;

export const DEFAULTS = {
  version: SETTINGS_VERSION,
  image: {
    fit: 'cover', zoom: 1, panX: 0, panY: 0, rotate: 0, mirror: false,
    channel: 'luma', autoLevels: true, localContrast: 0, localSize: 15,
    brightness: 0, contrast: 0, gamma: 1,
    blur: 0.08, sharpen: 0, invert: false, transparent: 'light',
  },
  art: {
    mode: 'tonal',
    tonal: {
      levels: 4,
      thresholds: [0.3, 0.55, 0.8, 0.92],
      finishes: ['mask_fr4', 'mask_cu', 'exposed', 'silk', 'bare_fr4'],
      edge: 'smooth', minFeature: 0.18, despeckle: 0.12, bleed: 0.05, autoBalance: true,
    },
    halftone: {
      grid: 'hex', shape: 'circle', pitch: 0.9, angle: 30, maxDot: 100, minDot: 0.2,
      gamma: 1, represent: 'light', merge: false, dotFinish: 'exposed', bgFinish: 'mask_fr4',
    },
    lines: {
      path: 'parallel', pitch: 0.8, angle: -25, minWidth: 0.15, maxWidth: 0.65, lineWidth: 0.18,
      freq: 1.4, gamma: 1, centerX: 0, centerY: 0, represent: 'light', lineFinish: 'exposed', bgFinish: 'mask_fr4',
    },
    circuit: {
      pitch: 0.7, traceWidth: 0.25, flow: 'image', angle: 0, flowScale: 3, straight: 3,
      maxLen: 150, minLen: 2, join: true, viaShare: 0.35,
      viaDiameter: 0.6, viaDrill: 0.3, padDiameter: 0.5, tentVias: false,
      traces: ['auto', 'auto', 'auto', 'auto', 'auto'], seed: 7,
    },
  },
  board: {
    width: 100, heightMode: 'auto', height: 70, shape: 'rounded', cornerRadius: 3, thickness: 1.6,
    edgeClearance: 0.4, holes: 'corners', holeDiameter: 3.2, holeInset: 4,
    silSource: 'auto', silThreshold: 0.5, silInvert: false, silSmooth: 1.5, silPadding: 2,
    sides: 6, starPoints: 5, starInner: 0.5,
    keyring: 'none', keyringStyle: 'tab', keyringDiameter: 4, keyringWall: 2, keyringPlated: true, zones: [],
  },
  finish: { mask: 'green', sheen: 'glossy', silk: 'image', surface: 'enig', copper: 1, back: 'mask', maskExpansion: 0.05 },
  overlay: { text: '', textSize: 3, textFont: 'sans', textPos: 'br', textFinish: 'silk', frame: 'none', frameWidth: 0.6, frameInset: 1.5,
    outlines: false, outlineWidth: 0.3, outlineBands: true, outlineEdge: true, outlineHoles: true },
  output: { detail: 10, texRes: 2048, name: 'artpcb', minGap: 0.15 },
};

export const VIEW_DEFAULTS = {
  version: 2,
  env: 'softbox', exposure: 0.9, lightAz: 35, lightEl: 55, lightIntensity: 1.6,
  backdrop: 'page', relief: 1.6, autoRotate: false, tone: 'neutral',
};

export function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

// Settings saved by an older version: take up the defaults that changed since.
export function migrateSettings(merged, saved) {
  const v = saved && typeof saved.version === 'number' ? saved.version : 1;
  if (v < 2) {
    merged.finish.silk = DEFAULTS.finish.silk; // silkscreen now follows the image
    merged.art.circuit = clone(DEFAULTS.art.circuit); // circuit mode was rebuilt
  }
  merged.version = SETTINGS_VERSION;
  return merged;
}

// Deep-merge saved settings over defaults so new keys keep their defaults.
export function mergeDefaults(def, saved) {
  if (Array.isArray(def)) return Array.isArray(saved) ? saved.slice() : def.slice();
  if (def && typeof def === 'object') {
    const out = {};
    for (const k of Object.keys(def)) out[k] = mergeDefaults(def[k], saved ? saved[k] : undefined);
    return out;
  }
  return saved === undefined || typeof saved !== typeof def ? def : saved;
}
