import { CHARSETS, type Settings } from './settings';

type Key = keyof Settings;
type Show = (s: Settings) => boolean;

export type Control =
  | { type: 'range'; key: Key; label: string; min: number; max: number; step: number; fmt?: (v: number) => string; show?: Show; hint?: string }
  | { type: 'toggle'; key: Key; label: string; show?: Show; hint?: string }
  | { type: 'select'; key: Key; label: string; options: [string, string][]; show?: Show; hint?: string }
  | { type: 'color'; key: Key; label: string; show?: Show; hint?: string }
  | { type: 'text'; key: Key; label: string; placeholder?: string; show?: Show; hint?: string };

export interface Section {
  title: string;
  icon: string;
  controls: Control[];
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export const SIMPLE: Control[] = [
  { type: 'range', key: 'columns', label: 'Detail', min: 40, max: 280, step: 2, fmt: (v) => `${v} cols`, hint: 'More columns = finer image, smaller characters' },
  { type: 'range', key: 'intensity', label: 'Effect intensity', min: 0, max: 2, step: 0.01, fmt: pct, hint: 'Scales flicker, glitch, rain, wave and glow together' },
];

export const ADVANCED: Section[] = [
  {
    title: 'Characters',
    icon: 'Aa',
    controls: [
      { type: 'select', key: 'charset', label: 'Charset', options: Object.entries(CHARSETS).map(([k, v]) => [k, v.label]) },
      { type: 'text', key: 'customChars', label: 'Custom (dark → bright)', placeholder: ' .:oO0@', show: (s) => s.charset === 'custom' },
      { type: 'range', key: 'lineHeight', label: 'Line height', min: 0.8, max: 1.6, step: 0.05, fmt: (v) => v.toFixed(2) },
      { type: 'toggle', key: 'bold', label: 'Bold glyphs' },
      { type: 'toggle', key: 'invert', label: 'Invert' },
    ],
  },
  {
    title: 'Image',
    icon: '◐',
    controls: [
      { type: 'range', key: 'brightness', label: 'Brightness', min: -0.5, max: 0.5, step: 0.01, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(2) },
      { type: 'range', key: 'contrast', label: 'Contrast', min: 0.3, max: 3, step: 0.05, fmt: (v) => v.toFixed(2) },
      { type: 'range', key: 'gamma', label: 'Gamma', min: 0.3, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2) },
      { type: 'range', key: 'edges', label: 'Edge detect', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'threshold', label: 'Black cut-off', min: 0, max: 0.6, step: 0.01, fmt: pct },
      { type: 'toggle', key: 'dither', label: 'Dithering' },
    ],
  },
  {
    title: 'Color',
    icon: '●',
    controls: [
      {
        type: 'select', key: 'colorMode', label: 'Mode',
        options: [['original', 'Original'], ['mono', 'Mono'], ['gradient', 'Gradient'], ['matrix', 'Matrix green'], ['amber', 'Amber'], ['rainbow', 'Rainbow']],
      },
      { type: 'range', key: 'saturation', label: 'Saturation', min: 0, max: 2.5, step: 0.05, fmt: (v) => v.toFixed(2), show: (s) => s.colorMode === 'original' || s.colorMode === 'rainbow' },
      { type: 'color', key: 'fg', label: 'Glyph color', show: (s) => s.colorMode === 'mono' },
      { type: 'color', key: 'gradA', label: 'Shadows', show: (s) => s.colorMode === 'gradient' },
      { type: 'color', key: 'gradB', label: 'Highlights', show: (s) => s.colorMode === 'gradient' },
      { type: 'color', key: 'bg', label: 'Background' },
    ],
  },
  {
    title: 'Effects',
    icon: '✦',
    controls: [
      { type: 'range', key: 'flicker', label: 'Living code', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'rain', label: 'Digital rain', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'glitch', label: 'Glitch', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'wave', label: 'Wave', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'glow', label: 'Glow', min: 0, max: 1.5, step: 0.01, fmt: pct },
      { type: 'range', key: 'scanlines', label: 'Scanlines', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'range', key: 'grain', label: 'Film grain', min: 0, max: 1, step: 0.01, fmt: pct },
      { type: 'toggle', key: 'spotlight', label: 'Cursor effect' },
      {
        type: 'select', key: 'cursorFx', label: 'Cursor style', show: (s) => s.spotlight,
        options: [['lens', 'Lens (magnify)'], ['ripple', 'Ripple'], ['scramble', 'Scramble']],
      },
      { type: 'toggle', key: 'tilt', label: '3D tilt' },
      { type: 'toggle', key: 'reveal', label: 'Reveal on load' },
    ],
  },
];

export interface ControlHooks {
  /** fires on every input event */
  onChange: (k: Key) => void;
  /** fires when an interaction is finished (for undo history) */
  onCommit: () => void;
  /** values a control resets to (the active preset) */
  baseline: () => Settings;
}

function buildControl(c: Control, state: Settings, hooks: ControlHooks, refreshAll: () => void) {
  const row = document.createElement('label');
  row.className = `ctl ctl-${c.type}`;
  if (c.hint) row.title = c.hint;
  const set = (v: unknown, commit = true) => {
    (state as unknown as Record<string, unknown>)[c.key] = v;
    hooks.onChange(c.key);
    refreshAll();
    if (commit) hooks.onCommit();
  };
  let sync: () => void;

  if (c.type === 'range') {
    row.innerHTML = `<div class="ctl-head"><span>${c.label}</span><output title="Double-click the slider to reset"></output></div><input type="range" min="${c.min}" max="${c.max}" step="${c.step}">`;
    const input = row.querySelector('input')!;
    const out = row.querySelector('output')!;
    const paint = () => {
      const v = +input.value;
      out.textContent = c.fmt ? c.fmt(v) : String(v);
      input.style.setProperty('--p', `${((v - c.min) / (c.max - c.min)) * 100}%`);
      const def = hooks.baseline()[c.key] as number;
      row.classList.toggle('modified', Math.abs(v - def) > 1e-6);
    };
    input.addEventListener('input', () => { paint(); set(+input.value, false); });
    input.addEventListener('change', () => hooks.onCommit());
    input.addEventListener('dblclick', () => {
      input.value = String(hooks.baseline()[c.key]);
      paint();
      set(+input.value);
    });
    // fine-grained keyboard nudging with shift = 10x
    input.addEventListener('keydown', (e) => {
      if (!e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      const d = (e.key === 'ArrowRight' ? 1 : -1) * c.step * 10;
      input.value = String(Math.min(c.max, Math.max(c.min, +input.value + d)));
      paint();
      set(+input.value);
    });
    sync = () => { input.value = String(state[c.key]); paint(); };
  } else if (c.type === 'toggle') {
    row.innerHTML = `<span>${c.label}</span><input type="checkbox" class="switch">`;
    const input = row.querySelector('input')!;
    input.addEventListener('change', () => set(input.checked));
    sync = () => { input.checked = Boolean(state[c.key]); };
  } else if (c.type === 'select') {
    row.innerHTML = `<span>${c.label}</span><div class="select-wrap"><select>${c.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>`;
    const input = row.querySelector('select')!;
    input.addEventListener('change', () => set(input.value));
    sync = () => { input.value = String(state[c.key]); };
  } else if (c.type === 'color') {
    row.innerHTML = `<span>${c.label}</span><div class="color-wrap"><code></code><input type="color"></div>`;
    const input = row.querySelector('input')!;
    const code = row.querySelector('code')!;
    input.addEventListener('input', () => { code.textContent = input.value; set(input.value, false); });
    input.addEventListener('change', () => hooks.onCommit());
    sync = () => { input.value = String(state[c.key]); code.textContent = input.value; };
  } else {
    row.innerHTML = `<span>${c.label}</span><input type="text" spellcheck="false" placeholder="${c.placeholder ?? ''}">`;
    const input = row.querySelector('input')!;
    input.addEventListener('input', () => set(input.value, false));
    input.addEventListener('change', () => hooks.onCommit());
    sync = () => { if (document.activeElement !== input) input.value = String(state[c.key]); };
  }

  const show = c.show;
  return {
    row,
    sync: () => {
      sync();
      row.hidden = show ? !show(state) : false;
    },
  };
}

/** Builds controls; returns a sync() to refresh values from state. */
export function buildControls(
  simpleRoot: HTMLElement,
  advancedRoot: HTMLElement,
  state: Settings,
  hooks: ControlHooks,
) {
  const syncers: (() => void)[] = [];
  const refreshAll = () => syncers.forEach((f) => f());

  for (const c of SIMPLE) {
    const { row, sync } = buildControl(c, state, hooks, refreshAll);
    syncers.push(sync);
    simpleRoot.appendChild(row);
  }

  ADVANCED.forEach((sec) => {
    const det = document.createElement('details');
    det.className = 'section';
    det.innerHTML = `<summary><span class="sec-icon">${sec.icon}</span>${sec.title}<span class="mod-dot" title="Changed from default"></span><svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></summary>`;
    const body = document.createElement('div');
    body.className = 'section-body';
    det.appendChild(body);
    const keys = sec.controls.map((c) => c.key);
    for (const c of sec.controls) {
      const { row, sync } = buildControl(c, state, hooks, refreshAll);
      syncers.push(sync);
      body.appendChild(row);
    }
    syncers.push(() => {
      det.classList.toggle('modified', keys.some((k) => state[k] !== hooks.baseline()[k]));
    });
    advancedRoot.appendChild(det);
  });

  refreshAll();
  return refreshAll;
}
