import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource-variable/inter';
import './style.css';

import { buildControls } from './controls';
import { makeDemo } from './demo';
import { gridToText, sample, type Crop, type Grid } from './engine';
import { canEncodeVideo, Cancelled, exportGif, exportLoopVideo } from './exporters';
import { createRenderer, createThumbRenderer, webgpuAvailable, type BackendPref, type Renderer } from './render';
import {
  ASPECTS, captionOf, CHARSETS, charsFor, DEFAULTS, EFFECT_KEYS, matchPreset, PRESETS, presetSettings,
  type Aspect, type CaptionPos, type CaptionStyle, type Settings,
} from './settings';
import { shareUrl, takeSharedLink, type SharedLink } from './share';
import { $, clamp, initTooltips, toast } from './ui';

// ---------------------------------------------------------------- state
const STORE = 'glyphcast:v2';
type Quality = 'auto' | 'high' | 'balanced' | 'low';
type ExportSize = 'screen' | 'hd' | '4k';
interface Prefs {
  backend: BackendPref;
  quality: Quality;
  advanced: boolean;
  exportSize: ExportSize;
  recDur: number;
  loopLen: number;
  fps: number; // 0 = match display
}
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}') as { settings?: Partial<Settings>; prefs?: Partial<Prefs> };
  } catch {
    return {};
  }
})();
const narrow = window.matchMedia('(max-width: 860px)').matches;
const state: Settings = { ...DEFAULTS, ...(narrow ? { columns: 100 } : {}), ...saved.settings };
const PREFS_STORE = 'glyphcast:prefs:v3';
const prefs: Prefs = {
  backend: 'auto', quality: 'auto', advanced: false, exportSize: 'hd', recDur: 5, loopLen: 3, fps: 0,
  ...(() => {
    try {
      return JSON.parse(localStorage.getItem(PREFS_STORE) || '{}') as Partial<Prefs>;
    } catch {
      return {};
    }
  })(),
};

const sharedFromUrl = takeSharedLink(location.hash);
if (sharedFromUrl?.style) Object.assign(state, DEFAULTS, sharedFromUrl.style);

let saveTimer = 0;
const persist = () => {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    localStorage.setItem(STORE, JSON.stringify({ settings: state }));
    localStorage.setItem(PREFS_STORE, JSON.stringify(prefs));
  }, 250);
};

interface Source {
  el: CanvasImageSource;
  w: number;
  h: number;
  live: boolean;
  mirror: boolean;
  video?: HTMLVideoElement;
  stream?: MediaStream;
  url?: string;
  name: string;
}

const stage = $('stage');
const tilt = $('tilt');
const frameEl = $('frame');
const compareCanvas = $<HTMLCanvasElement>('compare');

let renderer!: Renderer;
let source: Source | null = null;
let grid: Grid | null = null;
let paused = false;
let dirty = true;
let needsSample = true;
let clock = 0;
const view = { zoom: 1, cx: 0.5, cy: 0.5 }; // framing inside the source
let pixelRatio = 1;
let forcedSize: [number, number] | null = null; // while recording / exporting
let cssSize: [number, number] = [1, 1];

initTooltips();

// ---------------------------------------------------------------- history (undo / redo)
const history: string[] = [JSON.stringify(state)];
let histIdx = 0;
function commit() {
  const snap = JSON.stringify(state);
  if (snap === history[histIdx]) return;
  history.splice(histIdx + 1);
  history.push(snap);
  if (history.length > 80) history.shift();
  histIdx = history.length - 1;
  paintHistory();
}
function travel(d: number) {
  const i = histIdx + d;
  if (i < 0 || i >= history.length) return;
  histIdx = i;
  const prev = { ...state };
  Object.assign(state, JSON.parse(history[i]));
  afterBulkChange(prev);
  paintHistory();
  toast(d < 0 ? 'Undo' : 'Redo');
}
function paintHistory() {
  $<HTMLButtonElement>('t-undo').disabled = histIdx <= 0;
  $<HTMLButtonElement>('t-redo').disabled = histIdx >= history.length - 1;
}

// ---------------------------------------------------------------- presets / controls
let baseline: Settings = presetSettings(PRESETS.find((p) => p.id === matchPreset(state)) ?? PRESETS[0], state);

const syncControls = buildControls($('simple'), $('controls'), state, {
  onChange: (key) => {
    if (!EFFECT_KEYS.has(key)) needsSample = true;
    if (key === 'tilt' && !state.tilt) tilt.style.transform = '';
    if (key === 'columns') thumbsDirty = true;
    dirty = true;
    paintPresets();
    persist();
  },
  onCommit: commit,
  baseline: () => baseline,
});

/** Called after many settings change at once (preset, undo, shuffle). */
function afterBulkChange(prev?: Settings) {
  syncControls();
  syncCaption();
  paintPresets();
  paintAspects();
  if (!state.tilt) tilt.style.transform = '';
  if (!prev || prev.aspect !== state.aspect || prev.columns !== state.columns) {
    layout();
    thumbsDirty = true;
  }
  needsSample = true;
  dirty = true;
  persist();
}

const presetGrid = $('presets');
const thumbCanvases = new Map<string, HTMLCanvasElement>();
PRESETS.forEach((p) => {
  const b = document.createElement('button');
  b.className = 'preset';
  b.dataset.id = p.id;
  b.innerHTML = `<canvas></canvas><span>${p.label}</span>`;
  thumbCanvases.set(p.id, b.querySelector('canvas')!);
  b.onclick = () => applyPreset(p.id);
  presetGrid.appendChild(b);
});
function paintPresets() {
  const active = matchPreset(state);
  presetGrid.querySelectorAll<HTMLElement>('.preset').forEach((b) => {
    b.classList.toggle('active', b.dataset.id === active);
    b.classList.toggle('base', !active && b.dataset.id === baselineId);
  });
  const advCount = (Object.keys(baseline) as (keyof Settings)[]).filter(
    (k) => !['aspect', 'columns', 'intensity'].includes(k) && state[k] !== baseline[k],
  ).length;
  const badge = $('adv-count');
  badge.hidden = advCount === 0;
  badge.textContent = `${advCount} tweak${advCount === 1 ? '' : 's'}`;
}
let baselineId = matchPreset(state) || 'living';
function applyPreset(id: string) {
  const p = PRESETS.find((x) => x.id === id)!;
  const prev = { ...state };
  baseline = presetSettings(p, state);
  baselineId = id;
  Object.assign(state, baseline);
  afterBulkChange(prev);
  commit();
  if (state.reveal) renderer?.replayReveal(clock);
}
$('btn-reset').onclick = () => applyPreset(baselineId);

function shuffle() {
  const p = PRESETS[(Math.random() * PRESETS.length) | 0];
  const prev = { ...state };
  const r = Math.random;
  const pick = <T,>(a: T[]) => a[(r() * a.length) | 0];
  const hue = () => `#${[0, 0, 0].map(() => ((r() * 200 + 55) | 0).toString(16).padStart(2, '0')).join('')}`;
  baseline = presetSettings(p, state);
  baselineId = p.id;
  Object.assign(state, baseline, {
    charset: pick(Object.keys(CHARSETS).filter((k) => k !== 'custom')),
    colorMode: pick(['original', 'gradient', 'matrix', 'amber', 'rainbow', 'original'] as const),
    gradA: hue(),
    gradB: hue(),
    flicker: +(r() * 0.6).toFixed(2),
    glitch: r() < 0.4 ? +(r() * 0.6).toFixed(2) : 0,
    wave: r() < 0.3 ? +(r() * 0.4).toFixed(2) : 0,
    rain: r() < 0.25 ? +(0.3 + r() * 0.5).toFixed(2) : 0,
    glow: +(0.2 + r() * 0.9).toFixed(2),
    scanlines: +(r() * 0.5).toFixed(2),
    edges: r() < 0.2 ? 0.6 : 0,
    invert: false,
  } satisfies Partial<Settings>);
  afterBulkChange(prev);
  commit();
  toast(`Shuffled from “${p.label}”`);
}

// aspect chips
const aspectGrid = $('aspects');
ASPECTS.forEach((a) => {
  const b = document.createElement('button');
  b.className = 'aspect';
  b.dataset.id = a.id;
  const r = a.ratio ?? 0.8;
  const w = r >= 1 ? 18 : 18 * r, h = r >= 1 ? 18 / r : 18;
  b.innerHTML = `<i style="width:${w}px;height:${h}px" class="${a.ratio ? '' : 'dashed'}"></i><b>${a.label}</b><small>${a.hint}</small>`;
  b.onclick = () => setAspect(a.id);
  aspectGrid.appendChild(b);
});
function paintAspects() {
  aspectGrid.querySelectorAll<HTMLElement>('.aspect').forEach((b) => b.classList.toggle('active', b.dataset.id === state.aspect));
}
function setAspect(a: Aspect) {
  if (state.aspect === a) return;
  const prev = { ...state };
  state.aspect = a;
  afterBulkChange(prev);
  commit();
}

// advanced toggle
const advBtn = $('adv-toggle');
const advEl = $('advanced');
function paintAdvanced() {
  advEl.hidden = !prefs.advanced;
  advBtn.setAttribute('aria-expanded', String(prefs.advanced));
  advBtn.classList.toggle('open', prefs.advanced);
}
advBtn.onclick = () => {
  prefs.advanced = !prefs.advanced;
  paintAdvanced();
  persist();
  if (prefs.advanced) advEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

// ---------------------------------------------------------------- sources
function stopSource() {
  if (!source) return;
  source.stream?.getTracks().forEach((t) => t.stop());
  source.video?.pause();
  if (source.url) URL.revokeObjectURL(source.url);
  source = null;
}
const uploadCta = $('upload-cta');
uploadCta.onclick = () => $<HTMLInputElement>('file').click();
if (matchMedia('(pointer: coarse)').matches) $('cta-sub').textContent = 'Pick from gallery or take one';

function setSource(s: Source) {
  stopSource();
  source = s;
  uploadCta.hidden = s.name !== 'demo';
  Object.assign(view, { zoom: 1, cx: 0.5, cy: 0.5 });
  $('btn-webcam').classList.toggle('live', Boolean(s.stream));
  layout();
  needsSample = true;
  thumbsDirty = true;
  dirty = true;
  if (state.reveal && !s.live) renderer?.replayReveal(clock);
}
function loadDemo() {
  const c = makeDemo();
  setSource({ el: c, w: c.width, h: c.height, live: false, mirror: false, name: 'demo' });
}
async function loadSharedImage(bytes: Uint8Array): Promise<boolean> {
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes[0] === 0x89 ? 'image/png' : 'image/webp';
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return false;
  }
  setSource({ el: img, w: img.naturalWidth, h: img.naturalHeight, live: false, mirror: false, url, name: 'shared photo' });
  return true;
}

async function loadFile(file: File) {
  const url = URL.createObjectURL(file);
  if (file.type.startsWith('video/')) {
    const v = document.createElement('video');
    v.src = url;
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    await v.play().catch(() => {});
    await new Promise((r) => (v.readyState >= 2 ? r(0) : v.addEventListener('loadeddata', r, { once: true })));
    setSource({ el: v, w: v.videoWidth, h: v.videoHeight, live: true, mirror: false, video: v, url, name: file.name });
    toast(`Loaded video · ${file.name}`);
  } else if (file.type.startsWith('image/')) {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      toast('Could not read that image');
      return;
    }
    setSource({ el: img, w: img.naturalWidth, h: img.naturalHeight, live: false, mirror: false, url, name: file.name });
    toast(`Loaded ${file.name}`);
  } else {
    toast('Please use an image or video file');
  }
}
async function toggleWebcam() {
  if (source?.stream) {
    loadDemo();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720, facingMode: 'user' }, audio: false });
    const v = document.createElement('video');
    v.srcObject = stream;
    v.muted = true;
    v.playsInline = true;
    await v.play();
    setSource({ el: v, w: v.videoWidth, h: v.videoHeight, live: true, mirror: true, video: v, stream, name: 'webcam' });
    toast('Webcam on — move around!');
  } catch {
    toast('Webcam unavailable or permission denied');
  }
}

const fileInput = $<HTMLInputElement>('file');
$('btn-upload').onclick = () => fileInput.click();
fileInput.onchange = () => {
  const f = fileInput.files?.[0];
  if (f) loadFile(f);
  fileInput.value = '';
};
$('btn-webcam').onclick = toggleWebcam;

const drop = $('drop');
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  drop.classList.add('show');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) drop.classList.remove('show');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  drop.classList.remove('show');
  const f = e.dataTransfer?.files?.[0];
  if (f) loadFile(f);
});
window.addEventListener('paste', (e) => {
  const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith('image/'));
  if (f) loadFile(f);
});

// ---------------------------------------------------------------- framing
function srcSize(): [number, number] {
  if (!source) return [1, 1];
  return source.video ? [source.video.videoWidth || source.w, source.video.videoHeight || source.h] : [source.w, source.h];
}
function outAspect(): number {
  const a = ASPECTS.find((x) => x.id === state.aspect)?.ratio;
  if (a) return a;
  const [w, h] = srcSize();
  return w / h;
}
function cropRect(): Crop {
  const [sw, sh] = srcSize();
  const A = outAspect();
  let w = sw / view.zoom, h = w / A;
  if (h > sh / view.zoom) {
    h = sh / view.zoom;
    w = h * A;
  }
  // a mirrored source pans the other way visually
  const cx = source?.mirror ? 1 - view.cx : view.cx;
  const x = clamp(cx * sw - w / 2, 0, sw - w);
  const y = clamp(view.cy * sh - h / 2, 0, sh - h);
  view.cx = source?.mirror ? 1 - (x + w / 2) / sw : (x + w / 2) / sw;
  view.cy = (y + h / 2) / sh;
  return { x, y, w, h };
}
const canPan = () => {
  const [sw, sh] = srcSize();
  return view.zoom > 1.001 || Math.abs(sw / sh - outAspect()) > 0.01;
};

/** Fit the canvas to the stage and choose its pixel size. */
function layout() {
  if (!renderer) return;
  // clientWidth/Height ignore the 3D tilt transform, so the size never depends on the tilt angle
  const A = outAspect();
  const w = Math.max(50, Math.min(tilt.clientWidth, tilt.clientHeight * A));
  const h = w / A;
  cssSize = [w, h];
  frameEl.style.width = `${w}px`;
  frameEl.style.height = `${h}px`;
  const [pw, ph] = forcedSize ?? [w * pixelRatio, h * pixelRatio];
  renderer.setSize(pw, ph);
  renderer.pixelScale = pw / w;
  frameEl.classList.toggle('pannable', canPan());
  updateExportDims();
  dirty = true;
}
let stageSize = '';
new ResizeObserver(() => {
  const key = `${stage.clientWidth}x${stage.clientHeight}`;
  if (key === stageSize) return;
  stageSize = key;
  layout();
}).observe(stage);

// pointer: spotlight, pan, pinch-zoom, tilt
const pointers = new Map<number, { x: number; y: number }>();
let pinchStart = 0;
let pinchZoom = 1;
let moved = false;
function gridPoint(e: PointerEvent) {
  const t = e.target as HTMLElement;
  return grid ? { x: (e.offsetX / t.clientWidth) * grid.cols, y: (e.offsetY / t.clientHeight) * grid.rows } : null;
}
let downAt = { x: 0, y: 0 };
frameEl.addEventListener('pointerdown', (e) => {
  frameEl.setPointerCapture(e.pointerId);
  downAt = { x: e.clientX, y: e.clientY };
  if (renderer) renderer.pointer = gridPoint(e);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  moved = false;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
    pinchZoom = view.zoom;
  }
  frameEl.classList.add('grabbing');
});
frameEl.addEventListener('pointermove', (e) => {
  if (grid) {
    const t = e.target as HTMLElement;
    renderer.pointer = {
      x: (e.offsetX / t.clientWidth) * grid.cols,
      y: (e.offsetY / t.clientHeight) * grid.rows,
    };
    dirty = true;
  }
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    view.zoom = clamp((pinchZoom * d) / pinchStart, 1, 6);
    reframe();
  } else if (canPan()) {
    if (Math.abs(dx) + Math.abs(dy) > 0) moved = true;
    const c = cropRect();
    const [sw, sh] = srcSize();
    view.cx -= ((dx / cssSize[0]) * c.w / sw) * (source?.mirror ? -1 : 1);
    view.cy -= (dy / cssSize[1]) * c.h / sh;
    reframe();
  }
});
const endPointer = (e: PointerEvent) => {
  // a click or tap without dragging sends out a ripple
  const tap = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 8;
  if (e.type === 'pointerup' && tap && pointers.size === 1 && renderer && state.spotlight) {
    const g = gridPoint(e);
    if (g) renderer.poke(g.x, g.y);
  }
  // touch has no hover: let the effect fade once the finger lifts
  if (e.pointerType !== 'mouse' && renderer) renderer.pointer = null;
  pointers.delete(e.pointerId);
  if (!pointers.size) frameEl.classList.remove('grabbing');
  if (moved) thumbsDirty = true;
};
frameEl.addEventListener('pointerup', endPointer);
frameEl.addEventListener('pointercancel', endPointer);
frameEl.addEventListener('pointerleave', () => {
  if (renderer) renderer.pointer = null;
  dirty = true;
});
frameEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const before = view.zoom;
  const t = frameEl.getBoundingClientRect();
  const fx = (e.clientX - t.left) / t.width - 0.5, fy = (e.clientY - t.top) / t.height - 0.5;
  const mf = source?.mirror ? -fx : fx;
  const c = cropRect();
  const [sw, sh] = srcSize();
  const sx = c.x + (mf + 0.5) * c.w, sy = c.y + (fy + 0.5) * c.h;
  view.zoom = clamp(view.zoom * Math.exp(-e.deltaY * 0.0015), 1, 6);
  // keep the point under the cursor fixed while zooming
  const w2 = (c.w * before) / view.zoom, h2 = (c.h * before) / view.zoom;
  const ncx = (sx - mf * w2) / sw;
  view.cx = source?.mirror ? 1 - ncx : ncx;
  view.cy = (sy - fy * h2) / sh;
  reframe();
}, { passive: false });
frameEl.addEventListener('dblclick', () => {
  Object.assign(view, { zoom: 1, cx: 0.5, cy: 0.5 });
  reframe();
  thumbsDirty = true;
  toast('Framing reset');
});
let reframeThumbTimer = 0;
function reframe() {
  needsSample = true;
  frameEl.classList.toggle('pannable', canPan());
  clearTimeout(reframeThumbTimer);
  reframeThumbTimer = window.setTimeout(() => (thumbsDirty = true), 400);
}

let tiltTarget = { x: 0, y: 0 };
const tiltNow = { x: 0, y: 0 };
stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const r = stage.getBoundingClientRect();
  tiltTarget = { x: (e.clientX - r.left) / r.width - 0.5, y: (e.clientY - r.top) / r.height - 0.5 };
});
stage.addEventListener('pointerleave', () => (tiltTarget = { x: 0, y: 0 }));
function updateTilt() {
  if (!state.tilt || forcedSize) return;
  const tx = pointers.size ? tiltNow.x : tiltTarget.x, ty = pointers.size ? tiltNow.y : tiltTarget.y;
  tiltNow.x += (tx - tiltNow.x) * 0.08;
  tiltNow.y += (ty - tiltNow.y) * 0.08;
  const ry = -9 + tiltNow.x * 16;
  const rx = 4 - tiltNow.y * 10;
  tilt.style.transform = `perspective(1600px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(0.95)`;
}

// compare (hold)
let comparing = false;
function setCompare(on: boolean) {
  if (comparing === on || !source) return;
  comparing = on;
  frameEl.classList.toggle('comparing', on);
  $('t-compare').classList.toggle('on', on);
  if (on) drawCompare();
}
function drawCompare() {
  if (!source) return;
  const c = cropRect();
  compareCanvas.width = Math.round(cssSize[0] * Math.min(2, devicePixelRatio));
  compareCanvas.height = Math.round(cssSize[1] * Math.min(2, devicePixelRatio));
  const x = compareCanvas.getContext('2d')!;
  x.save();
  if (source.mirror) {
    x.translate(compareCanvas.width, 0);
    x.scale(-1, 1);
  }
  x.drawImage(source.el, c.x, c.y, c.w, c.h, 0, 0, compareCanvas.width, compareCanvas.height);
  x.restore();
}
const cmpBtn = $('t-compare');
cmpBtn.addEventListener('pointerdown', () => setCompare(true));
cmpBtn.addEventListener('pointerup', () => setCompare(false));
cmpBtn.addEventListener('pointerleave', () => setCompare(false));

// ---------------------------------------------------------------- toolbar
const playBtn = $('t-play');
function setPaused(p: boolean) {
  paused = p;
  playBtn.classList.toggle('paused', p);
  playBtn.dataset.tip = p ? 'Play' : 'Pause';
  dirty = true;
}
playBtn.onclick = () => setPaused(!paused);
$('t-replay').onclick = () => {
  renderer.replayReveal(clock);
  if (paused) setPaused(false);
};
$('t-shuffle').onclick = shuffle;
$('t-undo').onclick = () => travel(-1);
$('t-redo').onclick = () => travel(1);
$('t-full').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else stage.requestFullscreen?.();
};

// ---------------------------------------------------------------- export
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportDims(size: ExportSize): [number, number] {
  const A = outAspect();
  if (size === 'screen') return [Math.round(cssSize[0] * pixelRatio), Math.round(cssSize[1] * pixelRatio)];
  const short = size === 'hd' ? 1080 : 2160;
  const [w, h] = A >= 1 ? [short * A, short] : [short, short / A];
  return [Math.round(w / 2) * 2, Math.round(h / 2) * 2];
}
function updateExportDims() {
  const [w, h] = exportDims(prefs.exportSize);
  $('export-dims').textContent = `${w} × ${h} px · ${ASPECTS.find((a) => a.id === state.aspect)?.label}`;
}

const menu = $('export-menu');
const exportBtn = $('btn-export');
function setMenu(open: boolean) {
  menu.hidden = !open;
  exportBtn.setAttribute('aria-expanded', String(open));
}
exportBtn.onclick = (e) => {
  e.stopPropagation();
  setMenu(menu.hidden);
};
document.addEventListener('click', (e) => {
  if (!menu.hidden && !menu.contains(e.target as Node)) setMenu(false);
});
function bindSeg(id: string, get: () => string, set: (v: string) => void) {
  const el = $(id);
  const paint = () => el.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('active', b.dataset.v === get()));
  el.querySelectorAll<HTMLElement>('button').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      set(b.dataset.v!);
      paint();
      persist();
    }),
  );
  paint();
}
bindSeg('export-size', () => prefs.exportSize, (v) => {
  prefs.exportSize = v as ExportSize;
  updateExportDims();
});
bindSeg('rec-dur', () => String(prefs.recDur), (v) => (prefs.recDur = +v));

function savePng() {
  if (!grid || job) return;
  const [w, h] = exportDims(prefs.exportSize);
  const prevPointer = renderer.pointer;
  const prevForced = forcedSize;
  renderer.pointer = null;
  forcedSize = [w, h];
  layout();
  renderer.render(state, clock, 0);
  renderer.canvas.toBlob((b) => {
    if (b) {
      const name = `glyphcast-${stamp()}.png`;
      download(b, name);
      toast(`Saved PNG · ${w}×${h}`, shareAction(b, name));
    } else toast('Export failed');
  }, 'image/png');
  forcedSize = prevForced;
  renderer.pointer = prevPointer;
  layout();
  setMenu(false);
}
$('m-png').onclick = savePng;
$('t-png').onclick = savePng;

const asText = () => (grid ? gridToText(grid, charsFor(state)) : '');
$('m-copy').onclick = async () => {
  setMenu(false);
  try {
    await navigator.clipboard.writeText(asText());
    toast('ASCII copied to clipboard');
  } catch {
    toast('Clipboard blocked by the browser');
  }
};
$('m-txt').onclick = () => {
  setMenu(false);
  download(new Blob([asText()], { type: 'text/plain' }), `glyphcast-${stamp()}.txt`);
};
$('m-html').onclick = () => {
  setMenu(false);
  const snap = renderer.snapshot();
  if (!snap) return;
  const esc = (c: string) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c);
  let body = '';
  for (let y = 0; y < snap.rows; y++) {
    let run = '', runColor = '';
    for (let x = 0; x < snap.cols; x++) {
      const o = (y * snap.cols + x) * 4;
      const col = `#${[0, 1, 2].map((k) => (snap.rgb[o + k] & 0xf8).toString(16).padStart(2, '0')).join('')}`;
      const ch = snap.text[y][x];
      if (col !== runColor && run) {
        body += `<span style="color:${runColor}">${run}</span>`;
        run = '';
      }
      runColor = col;
      run += esc(ch);
    }
    if (run) body += `<span style="color:${runColor}">${run}</span>`;
    body += '\n';
  }
  const html = `<!doctype html><meta charset="utf-8"><title>Glyphcast</title><body style="margin:0;background:${state.bg};display:grid;place-items:center;min-height:100vh"><pre style="font:10px/${state.lineHeight} 'JetBrains Mono',ui-monospace,monospace;margin:0">${body}</pre>`;
  download(new Blob([html], { type: 'text/html' }), `glyphcast-${stamp()}.html`);
  toast('Saved coloured HTML');
};

// recording
let recorder: MediaRecorder | null = null;
let recStart = 0;
let recTimer = 0;
const recPill = $('rec-pill');
function toggleRecording() {
  setMenu(false);
  if (job) return;
  if (recorder) {
    recorder.stop();
    return;
  }
  const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
  if (!mime || !renderer.canvas.captureStream) {
    toast('Recording is not supported in this browser');
    return;
  }
  const size = prefs.exportSize === 'screen' ? null : exportDims(prefs.exportSize === '4k' ? 'hd' : prefs.exportSize);
  forcedSize = size;
  layout();
  const chunks: Blob[] = [];
  const rec = new MediaRecorder(renderer.canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 16_000_000 });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    recorder = null;
    clearTimeout(recTimer);
    forcedSize = null;
    layout();
    recPill.hidden = true;
    $('m-rec-label').textContent = 'Record live';
    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mime });
    const name = `glyphcast-${stamp()}.${ext}`;
    download(blob, name);
    toast(`Video saved (.${ext})`, shareAction(blob, name));
  };
  rec.start(250);
  recorder = rec;
  recStart = performance.now();
  recPill.hidden = false;
  $('m-rec-label').textContent = 'Stop recording';
  if (paused) setPaused(false);
  if (state.reveal && source && !source.live) renderer.replayReveal(clock);
  if (prefs.recDur > 0) recTimer = window.setTimeout(() => recorder?.stop(), prefs.recDur * 1000);
}
$('m-rec').onclick = toggleRecording;
$('rec-stop').onclick = () => recorder?.stop();

// ---------------------------------------------------------------- caption
const capTitle = $<HTMLInputElement>('cap-title');
const capSub = $<HTMLInputElement>('cap-sub');
const capColor = $<HTMLInputElement>('cap-color');
const capSize = $<HTMLInputElement>('cap-size');
function syncCaption() {
  if (document.activeElement !== capTitle) capTitle.value = state.captionTitle;
  if (document.activeElement !== capSub) capSub.value = state.captionSub;
  capColor.value = state.captionColor;
  capSize.value = String(state.captionSize);
  capSize.style.setProperty('--p', `${((state.captionSize - 0.5) / 1.5) * 100}%`);
  $('cap-size-out').textContent = `${Math.round(state.captionSize * 100)}%`;
  $('cap-pos').querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('active', b.dataset.v === state.captionPos));
  $('cap-style').querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('active', b.dataset.v === state.captionStyle));
  const has = Boolean(captionOf(state));
  $('cap-opts').classList.toggle('off', !has);
  $('cap-size-row').classList.toggle('off', !has);
}
function captionChanged(commitNow = false) {
  dirty = true;
  persist();
  syncCaption();
  if (commitNow) commit();
}
capTitle.addEventListener('input', () => { state.captionTitle = capTitle.value; captionChanged(); });
capSub.addEventListener('input', () => { state.captionSub = capSub.value; captionChanged(); });
capTitle.addEventListener('change', () => commit());
capSub.addEventListener('change', () => commit());
capColor.addEventListener('input', () => { state.captionColor = capColor.value; captionChanged(); });
capColor.addEventListener('change', () => commit());
capSize.addEventListener('input', () => { state.captionSize = +capSize.value; captionChanged(); });
capSize.addEventListener('change', () => commit());
capSize.addEventListener('dblclick', () => { state.captionSize = 1; captionChanged(true); });
$('cap-pos').querySelectorAll<HTMLElement>('button').forEach((b) =>
  b.addEventListener('click', () => { state.captionPos = b.dataset.v as CaptionPos; captionChanged(true); }),
);
$('cap-style').querySelectorAll<HTMLElement>('button').forEach((b) =>
  b.addEventListener('click', () => { state.captionStyle = b.dataset.v as CaptionStyle; captionChanged(true); }),
);
syncCaption();

// ---------------------------------------------------------------- seamless loops (GIF / MP4)
let job: { cancelled: boolean } | null = null;
const jobPill = $('job-pill');
bindSeg('loop-len', () => String(prefs.loopLen), (v) => (prefs.loopLen = +v));
$('job-cancel').onclick = () => {
  if (job) job.cancelled = true;
};

async function runLoopExport(kind: 'gif' | 'mp4') {
  setMenu(false);
  if (job || !grid) return;
  if (recorder) return toast('Stop the live recording first');
  if (kind === 'mp4' && !canEncodeVideo()) return toast("This browser can't encode MP4 — use Record live instead");
  const L = prefs.loopLen;
  let [w, h] = exportDims(prefs.exportSize);
  if (kind === 'gif') {
    // GIFs get huge fast: cap the short side at 540px
    const k = Math.min(1, 540 / Math.min(w, h));
    w = Math.round((w * k) / 2) * 2;
    h = Math.round((h * k) / 2) * 2;
  }
  const fps = kind === 'gif' ? 15 : 30;
  const current = { cancelled: false };
  job = current;
  const label = kind === 'gif' ? 'GIF' : 'MP4';
  $('job-label').textContent = `Rendering ${label}… 0%`;
  $('job-progress').style.width = '0%';
  jobPill.hidden = false;
  const prevPointer = renderer.pointer;
  const prevForced = forcedSize;
  renderer.pointer = null;
  forcedSize = [w, h];
  layout();
  renderer.setCaption(captionOf(state));
  try {
    const opts = {
      renderer,
      // film grain is random noise: it bloats GIFs, so leave it out there
      state: kind === 'gif' ? { ...state, grain: 0 } : { ...state },
      seconds: L,
      fps,
      cancelled: () => current.cancelled,
      onProgress: (p: number) => {
        $('job-label').textContent = `Rendering ${label}… ${Math.round(p * 100)}%`;
        $('job-progress').style.width = `${p * 100}%`;
      },
    };
    // Instagram wants >= 3s, so very short loops are written twice into the MP4
    const blob = kind === 'gif' ? await exportGif(opts) : await exportLoopVideo(opts, L < 3 ? 2 : 1);
    const name = `glyphcast-loop-${stamp()}.${kind}`;
    download(blob, name);
    toast(`Saved ${label} · ${w}×${h} · ${(blob.size / 1e6).toFixed(1)} MB`, shareAction(blob, name));
  } catch (e) {
    if (e instanceof Cancelled) toast('Export cancelled');
    else {
      console.error(e);
      toast(`Export failed: ${(e as Error).message}`);
    }
  } finally {
    job = null;
    jobPill.hidden = true;
    forcedSize = prevForced;
    renderer.pointer = prevPointer;
    layout();
    dirty = true;
  }
}
$('m-gif').onclick = () => runLoopExport('gif');
$('m-mp4').onclick = () => runLoopExport('mp4');

// ---------------------------------------------------------------- sharing
/** "Share" button for a toast when the system share sheet can take files (phones, Safari, Edge…). */
function shareAction(blob: Blob, name: string) {
  const file = new File([blob], name, { type: blob.type });
  if (!navigator.canShare?.({ files: [file] })) return undefined;
  return {
    label: 'Share',
    run: () => {
      navigator.share({ files: [file], title: 'Made with Glyphcast' }).catch((e: Error) => {
        if (e.name !== 'AbortError') toast('Sharing was blocked — the file is in your downloads');
      });
    },
  };
}

/** Tiny copy of the framed photo for the link (the art only needs grid-sized input). */
async function encodeSourceImage(): Promise<Uint8Array | null> {
  if (!source || source.name === 'demo') return null;
  const c = cropRect();
  const A = outAspect();
  const base = Math.min(Math.round(c.w), clamp(Math.round(state.columns * 2.2), 160, 340));
  const cv = document.createElement('canvas');
  const x = cv.getContext('2d')!;
  const toBlob = (type: string, q: number) => new Promise<Blob | null>((r) => cv.toBlob(r, type, q));
  let best: Blob | null = null;
  for (const [scale, q] of [[1, 0.8], [0.85, 0.72], [0.7, 0.66], [0.55, 0.6]] as const) {
    cv.width = Math.max(16, Math.round(base * scale));
    cv.height = Math.max(16, Math.round(cv.width / A));
    x.save();
    if (source.mirror) {
      x.translate(cv.width, 0);
      x.scale(-1, 1);
    }
    x.imageSmoothingQuality = 'high';
    x.drawImage(source.el, c.x, c.y, c.w, c.h, 0, 0, cv.width, cv.height);
    x.restore();
    let b = await toBlob('image/webp', q);
    if (!b || b.type !== 'image/webp') b = await toBlob('image/jpeg', q); // Safari can't encode WebP
    if (!b) continue;
    best = b;
    if (b.size <= 22_000) break;
  }
  return best ? new Uint8Array(await best.arrayBuffer()) : null;
}

async function applySharedLink(link: SharedLink) {
  const prev = { ...state };
  if (link.style) Object.assign(state, DEFAULTS, link.style);
  afterBulkChange(prev);
  commit();
  const hasImg = link.image ? await loadSharedImage(link.image) : false;
  if (link.image && !hasImg) toast('The photo in that link could not be read');
  else toast(hasImg ? 'Opened shared piece — tweak it or export your own' : 'Style loaded — drop a photo to apply it');
}

window.addEventListener('hashchange', () => {
  const link = takeSharedLink(location.hash);
  if (link) applySharedLink(link);
});

$('m-share').onclick = async () => {
  setMenu(false);
  const img = await encodeSourceImage();
  const url = shareUrl(state, img);
  const what = img ? `with your photo, ${Math.round(url.length / 1024)} KB` : 'style only — load a photo to include it';
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: 'Glyphcast', url });
      return;
    } catch {
      /* fall through to clipboard */
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(`Link copied (${what})`);
  } catch {
    window.prompt('Copy this link', url);
  }
};

// ---------------------------------------------------------------- keyboard
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t instanceof HTMLElement && t.matches('input[type=text], textarea, select')) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    travel(e.shiftKey ? 1 : -1);
    return;
  }
  if (mod || e.altKey) return;
  if (e.code === 'Space') {
    e.preventDefault();
    setPaused(!paused);
  } else if (e.key === 'Escape') setMenu(false);
  else if (e.key === 'r') $('t-replay').click();
  else if (e.key === 's') savePng();
  else if (e.key === 'f') $('t-full').click();
  else if (e.key === 'x') shuffle();
  else if (e.key === 'v') toggleRecording();
  else if (e.key === 'g') runLoopExport('gif');
  else if (e.key === 'm') runLoopExport('mp4');
  else if (e.key === 'o') fileInput.click();
  else if (e.key === 'c' && !e.repeat) setCompare(true);
  else if (/^[1-8]$/.test(e.key)) applyPreset(PRESETS[+e.key - 1].id);
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'c') setCompare(false);
});

// ---------------------------------------------------------------- performance prefs
const RATIOS = [2, 1.5, 1.25, 1, 0.75];
const maxRatio = () => Math.min(2, window.devicePixelRatio || 1);
function initialRatio() {
  return { auto: maxRatio(), high: maxRatio(), balanced: Math.min(1.5, maxRatio()), low: 1 }[prefs.quality];
}
pixelRatio = initialRatio();

const backendSel = $<HTMLSelectElement>('pref-backend');
const qualitySel = $<HTMLSelectElement>('pref-quality');
if (!webgpuAvailable()) {
  backendSel.querySelector<HTMLOptionElement>('option[value=webgpu]')!.disabled = true;
  backendSel.querySelector<HTMLOptionElement>('option[value=webgpu]')!.textContent = 'WebGPU (not supported here)';
}
backendSel.value = prefs.backend;
qualitySel.value = prefs.quality;
const fpsSel = $<HTMLSelectElement>('pref-fps');
fpsSel.value = String(prefs.fps);
fpsSel.onchange = () => {
  prefs.fps = +fpsSel.value;
  persist();
  paintPerf();
};
backendSel.onchange = async () => {
  prefs.backend = backendSel.value as BackendPref;
  persist();
  await initRenderer();
};
qualitySel.onchange = () => {
  prefs.quality = qualitySel.value as Quality;
  pixelRatio = initialRatio();
  persist();
  layout();
  paintPerf();
};
function paintPerf() {
  const name = renderer?.kind === 'webgpu' ? 'WebGPU' : 'WebGL 2';
  $('stat-backend').textContent = name;
  backendSel.querySelector<HTMLOptionElement>('option[value=auto]')!.textContent = `Auto (${webgpuAvailable() ? 'WebGPU' : 'WebGL 2'})`;
  const cap = prefs.fps ? `capped at ${prefs.fps} fps` : 'frame rate follows your display';
  $('perf-note').textContent = `Running on ${name} · ${pixelRatio}× pixel density${prefs.quality === 'auto' ? ' (adaptive)' : ''} · ${cap}`;
}

/** Adaptive resolution: step pixel density down when frames are slow, up when there is headroom. */
let perfAcc = 0;
let perfFrames = 0;
let perfCooldown = 0;
function adapt(frameMs: number) {
  if (prefs.quality !== 'auto' || forcedSize || paused) return;
  perfAcc += frameMs;
  perfFrames++;
  if (perfFrames < 45) return;
  const avg = perfAcc / perfFrames;
  perfAcc = 0;
  perfFrames = 0;
  if (performance.now() < perfCooldown) return;
  const options = RATIOS.filter((r) => r <= maxRatio());
  const i = options.indexOf(pixelRatio);
  if (avg > 24 && i < options.length - 1) pixelRatio = options[i + 1];
  else if (avg < 14 && i > 0) pixelRatio = options[i - 1];
  else return;
  perfCooldown = performance.now() + 3000;
  layout();
  paintPerf();
}

// ---------------------------------------------------------------- thumbnails
const thumbR = createThumbRenderer();
let thumbsDirty = true;
let thumbsAt = 0;
function renderThumbs() {
  if (!thumbR || !source) return;
  const [sw, sh] = srcSize();
  if (!sw || !sh) return;
  const A = outAspect();
  const crop = cropRect();
  const tw = 220, th = Math.round(tw / A);
  for (const p of PRESETS) {
    const s = { ...presetSettings(p, state), columns: Math.min(state.columns, 72) };
    const chars = charsFor(s);
    thumbR.configure(s, chars);
    const rows = Math.max(4, Math.round((s.columns * thumbR.cellAspect) / A));
    const g = sample(source.el, crop, s.columns, rows, s, chars.length, source.mirror);
    thumbR.setCaption(null);
    thumbR.setGrid(g);
    thumbR.setSize(tw, th);
    thumbR.pixelScale = 1;
    thumbR.render(s, 1.3, 0, { still: true });
    const c = thumbCanvases.get(p.id)!;
    c.width = tw;
    c.height = th;
    c.getContext('2d')!.drawImage(thumbR.canvas, 0, 0);
  }
}

// ---------------------------------------------------------------- main loop
function resample() {
  if (!source || !renderer) return;
  const chars = charsFor(state);
  renderer.configure(state, chars);
  const [w, h] = srcSize();
  if (!w || !h) return;
  const A = outAspect();
  const cols = Math.round(state.columns);
  const rows = Math.max(4, Math.round((cols * renderer.cellAspect) / A));
  grid = sample(source.el, cropRect(), cols, rows, state, chars.length, source.mirror);
  renderer.setGrid(grid);
  $('stat-dim').textContent = `${grid.cols}×${grid.rows} · ${(grid.cols * grid.rows).toLocaleString()} glyphs`;
}

let last = performance.now();
let fpsAcc = 0;
let fpsFrames = 0;
let lastVideoTime = -1;
const fpsEl = $('stat-fps');
let running = false;

function frame(now: number) {
  requestAnimationFrame(frame);
  if (prefs.fps && now - last < 1000 / prefs.fps - 2) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!renderer || job) return;
  renderer.setCaption(captionOf(state));
  if (!paused) clock += dt;

  const t0 = performance.now();
  if (source?.video && !paused && source.video.currentTime !== lastVideoTime) {
    lastVideoTime = source.video.currentTime;
    needsSample = true;
    if (comparing) drawCompare();
  }
  if (needsSample) {
    needsSample = false;
    resample();
    dirty = true;
    if (comparing) drawCompare();
  }
  const animating = !paused || renderer.revealing || renderer.interacting;
  if (animating || dirty) {
    renderer.render(state, clock, paused ? 0 : dt);
    dirty = false;
  }
  updateTilt();

  if (thumbsDirty && now - thumbsAt > 250) {
    thumbsDirty = false;
    thumbsAt = now;
    renderThumbs();
  }
  if (recorder) $('rec-time').textContent = `${((now - recStart) / 1000).toFixed(1)}s`;

  adapt(Math.max(dt * 1000, performance.now() - t0));
  fpsAcc += dt;
  fpsFrames++;
  if (fpsAcc > 0.5) {
    fpsEl.textContent = paused ? 'paused' : `${Math.round(fpsFrames / fpsAcc)} fps`;
    fpsAcc = 0;
    fpsFrames = 0;
  }
}

async function initRenderer() {
  const { renderer: r, fellBack } = await createRenderer(prefs.backend);
  if (renderer) {
    renderer.canvas.remove();
    renderer.destroy();
  }
  renderer = r;
  r.canvas.id = 'out';
  frameEl.prepend(r.canvas);
  grid = null;
  needsSample = true;
  layout();
  paintPerf();
  if (fellBack) toast('WebGPU unavailable — using WebGL 2');
  if (!running) {
    running = true;
    requestAnimationFrame(frame);
  }
}

// ---------------------------------------------------------------- boot
paintAspects();
paintPresets();
paintAdvanced();
paintHistory();
Promise.all([
  document.fonts.load('400 16px "JetBrains Mono"'),
  document.fonts.load('700 16px "JetBrains Mono"'),
  document.fonts.load('900 16px "Inter Variable"'),
])
  .catch(() => {})
  .then(async () => {
    try {
      await initRenderer();
    } catch (e) {
      stage.innerHTML = `<div class="fatal">Your browser can't run the GPU renderer.<small>${(e as Error).message}</small></div>`;
      return;
    }
    if (sharedFromUrl?.image && (await loadSharedImage(sharedFromUrl.image))) {
      toast('Opened shared piece — tweak it or export your own');
    } else {
      loadDemo();
      if (sharedFromUrl) toast('Style loaded — drop a photo to apply it');
    }
  });
