export type ColorMode = 'original' | 'mono' | 'gradient' | 'matrix' | 'amber' | 'rainbow';
export type Aspect = 'original' | '1:1' | '4:5' | '9:16' | '16:9' | '3:4';
export type CaptionPos = 'top' | 'center' | 'bottom';
export type CaptionStyle = 'clean' | 'ascii';
export type CursorFx = 'lens' | 'ripple' | 'scramble';

export interface Settings {
  // frame
  aspect: Aspect;
  columns: number;
  intensity: number;
  // characters
  lineHeight: number;
  bold: boolean;
  charset: string;
  customChars: string;
  invert: boolean;
  // image
  brightness: number;
  contrast: number;
  gamma: number;
  edges: number;
  threshold: number;
  dither: boolean;
  // color
  colorMode: ColorMode;
  saturation: number;
  fg: string;
  bg: string;
  gradA: string;
  gradB: string;
  // effects
  flicker: number;
  rain: number;
  glitch: number;
  wave: number;
  glow: number;
  scanlines: number;
  vignette: number;
  grain: number;
  spotlight: boolean;
  cursorFx: CursorFx;
  tilt: boolean;
  reveal: boolean;
  // caption
  captionTitle: string;
  captionSub: string;
  captionPos: CaptionPos;
  captionStyle: CaptionStyle;
  captionColor: string;
  captionSize: number;
}

export const ASPECTS: { id: Aspect; label: string; hint: string; ratio: number | null }[] = [
  { id: 'original', label: 'Original', hint: 'Keep photo shape', ratio: null },
  { id: '9:16', label: '9:16', hint: 'Story / Reel', ratio: 9 / 16 },
  { id: '4:5', label: '4:5', hint: 'Portrait post', ratio: 4 / 5 },
  { id: '1:1', label: '1:1', hint: 'Square', ratio: 1 },
  { id: '3:4', label: '3:4', hint: 'Classic portrait', ratio: 3 / 4 },
  { id: '16:9', label: '16:9', hint: 'Widescreen', ratio: 16 / 9 },
];

// Ordered from darkest (index 0) to brightest.
const RAMP =
  '$@B%8&WM#*oahkbdpqwmZO0QLCJUYXzcvunxrjft/\\|()1{}[]?-_+~<>i!lI;:,"^`\'. ';

export const CHARSETS: Record<string, { label: string; chars: string }> = {
  living: { label: 'Living code', chars: ' .-:+=!?*71354296#80' },
  standard: { label: 'Standard', chars: ' .:-=+*#%@' },
  detailed: { label: 'Detailed (70)', chars: RAMP.split('').reverse().join('') },
  blocks: { label: 'Blocks', chars: ' ░▒▓█' },
  binary: { label: 'Binary', chars: ' 01' },
  dots: { label: 'Dots', chars: ' ·•●' },
  hex: { label: 'Hex', chars: ' 0123456789ABCDEF' },
  lines: { label: 'Lines', chars: ' .,-~:;=!*/|\\#' },
  custom: { label: 'Custom…', chars: '' },
};

export function charsFor(s: Settings): string[] {
  const raw = s.charset === 'custom' ? s.customChars : CHARSETS[s.charset]?.chars;
  const chars = Array.from(raw && raw.length ? raw : CHARSETS.standard.chars).slice(0, 250);
  return chars.length >= 2 ? chars : [' ', ...chars];
}

export const DEFAULTS: Settings = {
  aspect: 'original',
  columns: 140,
  intensity: 1,
  lineHeight: 1,
  bold: false,
  charset: 'living',
  customChars: ' .:oO0@',
  invert: false,
  brightness: 0,
  contrast: 1.15,
  gamma: 1,
  edges: 0,
  threshold: 0.04,
  dither: false,
  colorMode: 'original',
  saturation: 1.3,
  fg: '#e8ffe0',
  bg: '#050506',
  gradA: '#ff2bd6',
  gradB: '#2bf6ff',
  flicker: 0.35,
  rain: 0,
  glitch: 0.08,
  wave: 0,
  glow: 0.5,
  scanlines: 0.15,
  vignette: 0.35,
  grain: 0.15,
  spotlight: true,
  cursorFx: 'lens',
  tilt: true,
  reveal: true,
  captionTitle: '',
  captionSub: '',
  captionPos: 'top',
  captionStyle: 'clean',
  captionColor: '#c8ff3d',
  captionSize: 1,
};

/** Keys a preset never touches: they describe the user's framing and caption, not the look. */
export const FRAME_KEYS: (keyof Settings)[] = [
  'aspect', 'columns', 'intensity',
  'captionTitle', 'captionSub', 'captionPos', 'captionStyle', 'captionColor', 'captionSize',
];

export interface Preset {
  id: string;
  label: string;
  settings: Partial<Settings>;
}

export const PRESETS: Preset[] = [
  { id: 'living', label: 'Living Code', settings: {} },
  {
    id: 'matrix',
    label: 'Matrix',
    settings: {
      charset: 'binary', colorMode: 'matrix', rain: 0.65, flicker: 0.25, glow: 0.8,
      glitch: 0, scanlines: 0.2, contrast: 1.3, threshold: 0.02, bg: '#010402',
    },
  },
  {
    id: 'amber',
    label: 'Amber CRT',
    settings: {
      charset: 'standard', colorMode: 'amber', flicker: 0.1, glow: 0.7, scanlines: 0.6,
      vignette: 0.75, glitch: 0.05, wave: 0.08, grain: 0.3, bg: '#0a0600',
    },
  },
  {
    id: 'neon',
    label: 'Neon',
    settings: {
      charset: 'dots', colorMode: 'gradient', gradA: '#ff2bd6', gradB: '#2bf6ff', glow: 1.1,
      flicker: 0.15, scanlines: 0.1, bg: '#07020c',
    },
  },
  {
    id: 'glitch',
    label: 'Glitch',
    settings: {
      charset: 'detailed', colorMode: 'rainbow', glitch: 0.7, wave: 0.35, flicker: 0.5,
      glow: 0.4, scanlines: 0.3, saturation: 1.6,
    },
  },
  {
    id: 'print',
    label: 'Paper',
    settings: {
      charset: 'detailed', colorMode: 'mono', fg: '#1b1a17', bg: '#f3efe6', invert: true,
      flicker: 0, glitch: 0, wave: 0, glow: 0, scanlines: 0, vignette: 0, rain: 0, grain: 0.25,
      tilt: false, contrast: 1.25, threshold: 0,
    },
  },
  {
    id: 'sketch',
    label: 'Sketch',
    settings: {
      charset: 'lines', colorMode: 'mono', fg: '#f2f2f2', edges: 0.75, contrast: 1.4,
      flicker: 0.1, glow: 0.3, glitch: 0, scanlines: 0, vignette: 0.3, threshold: 0.12,
    },
  },
  {
    id: 'blocks',
    label: 'Pixel',
    settings: {
      charset: 'blocks', colorMode: 'original', saturation: 1.5, flicker: 0.05, glow: 0.35,
      glitch: 0, scanlines: 0.25, vignette: 0.4, threshold: 0, contrast: 1.05,
    },
  },
];

export function presetSettings(p: Preset, keep: Settings): Settings {
  const next = { ...DEFAULTS, ...p.settings } as Settings;
  for (const k of FRAME_KEYS) (next as unknown as Record<string, unknown>)[k] = keep[k];
  return next;
}

/** Which preset (if any) the current settings match. */
export function matchPreset(s: Settings): string {
  for (const p of PRESETS) {
    const ref = presetSettings(p, s);
    if ((Object.keys(ref) as (keyof Settings)[]).every((k) => ref[k] === s[k])) return p.id;
  }
  return '';
}

// Settings that only affect per-frame effects (no resample needed).
export const EFFECT_KEYS = new Set<keyof Settings>([
  'colorMode', 'saturation', 'fg', 'bg', 'gradA', 'gradB', 'flicker', 'rain', 'glitch', 'intensity',
  'wave', 'glow', 'scanlines', 'vignette', 'grain', 'spotlight', 'cursorFx', 'tilt', 'reveal',
  'captionTitle', 'captionSub', 'captionPos', 'captionStyle', 'captionColor', 'captionSize',
]);

export interface CaptionSpec {
  title: string;
  sub: string;
  pos: CaptionPos;
  style: CaptionStyle;
  color: string;
  size: number;
}

export function captionOf(s: Settings): CaptionSpec | null {
  if (!s.captionTitle.trim() && !s.captionSub.trim()) return null;
  return {
    title: s.captionTitle, sub: s.captionSub, pos: s.captionPos,
    style: s.captionStyle, color: s.captionColor, size: s.captionSize,
  };
}
