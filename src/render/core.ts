import { buildAsciiCaption, drawCleanCaption, type AsciiCaption } from '../caption';
import type { Grid } from '../engine';
import type { CaptionSpec, Settings } from '../settings';

/*
 * Renderer architecture
 * ---------------------
 * CPU (this file, per *cell*, ~15k items/frame): choose the glyph + colour of every cell and
 * animate flicker / rain / spotlight / reveal / glitch timing. Output is two tiny cols×rows
 * RGBA buffers (cells + glow) and a handful of uniforms.
 * GPU (backends, per *pixel*): glyph lookup in a mipmapped atlas, wave + glitch offsets,
 * RGB split, bloom, scanlines, vignette, grain, caption overlay — one full-screen pass.
 *
 * All animation is a pure function of time `t`. When rendering a loop of length L every
 * rate is snapped to a whole number of cycles per L, so frame L == frame 0 (seamless loops).
 */

export type BackendKind = 'webgpu' | 'webgl2';

export interface AtlasInfo {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

export interface FrameParams {
  cols: number;
  rows: number;
  cells: Uint8Array<ArrayBuffer>;
  glow: Uint8Array<ArrayBuffer> | null;
  bg: [number, number, number];
  time: number;
  wave: number;
  waveSpd: [number, number];
  barSpd: number;
  split: number;
  glowAmt: number;
  scan: number;
  vig: number;
  grain: number;
  scale: number;
  bands: Float32Array; // 8 × (r0, r1, offset)
  bandCount: number;
  atlasSize: [number, number];
  glyph: [number, number];
  pad: number;
  atlasCols: number;
  caption: HTMLCanvasElement | null;
  captionVersion: number;
  /** cursor lens: x, y (0..1), radius (fraction of width), strength */
  lens: [number, number, number, number];
  /** up to 4 ripples × (x, y, age seconds, amplitude) */
  ripples: Float32Array;
}

export interface RenderOpts {
  /** freeze interaction-driven state (thumbnails) */
  still?: boolean;
  /** render as a seamless loop of this many seconds; `t` must be in [0, loop) */
  loop?: number;
}

type RGB = [number, number, number];
export const hex = (h: string): RGB => {
  const v = h.replace('#', '');
  const f = v.length === 3 ? v.split('').map((c) => c + c).join('') : v;
  const n = parseInt(f, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function hsl(h: number, s: number, l: number, out: number[]) {
  h = ((h % 360) + 360) % 360 / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  out[0] = f(h + 1 / 3) * 255;
  out[1] = f(h) * 255;
  out[2] = f(h - 1 / 3) * 255;
}

/** fast integer hash → uint32 */
const hash = (a: number) => {
  a = Math.imul(a ^ (a >>> 16), 0x45d9f3b);
  a = Math.imul(a ^ (a >>> 16), 0x45d9f3b);
  return (a ^ (a >>> 16)) >>> 0;
};
const hash01 = (a: number) => hash(a) / 4294967296;
const TAU = Math.PI * 2;
const mod = (a: number, b: number) => ((a % b) + b) % b;

export const ATLAS_FONT = 56;
export const PAD = 4;
export const ATLAS_COLS = 16;
const FLICKER_RATE = 6; // character changes per cell per second (max)
const NO_RIPPLES = new Float32Array(16);

export abstract class Renderer {
  abstract readonly kind: BackendKind;
  readonly canvas: HTMLCanvasElement;

  private atlasKey = '';
  private atlasSize: [number, number] = [1, 1];
  private chars: string[] = [];
  private blank: boolean[] = [];
  private dense: number[] = [];
  private density: number[] = [];
  private blankSlot = 0;
  glyphW = 34;
  glyphH = 56;

  /** device pixels per css pixel of the displayed canvas (for scanline sizing) */
  pixelScale = 1;
  /** where the pointer is, in grid cells (null when it is away); the effect eases towards it */
  pointer: { x: number; y: number } | null = null;
  private ptr = { x: 0, y: 0 };
  private presence = 0;
  private trail: { x: number; y: number }[] = [];
  private ripples: { x: number; y: number; t0: number; amp: number }[] = [];
  private lastEmit = { x: -1e9, y: -1e9, t: 0 };
  private wall = 0;
  private lens: [number, number, number, number] = [0, 0, 0, 0];
  private rippleU = new Float32Array(16);

  private grid: Grid | null = null;
  private boost = new Float32Array(0);
  private force = new Int16Array(0);
  private rnd = new Float32Array(0);
  private cells: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private glowData: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private colSpeed = new Float32Array(0);
  private colLen = new Float32Array(0);
  private colOff = new Float32Array(0);

  private revealStart = -1;
  private glitchUntil = 0;
  private nextGlitchPick = 0;
  private bands = new Float32Array(24);
  private bandCount = 0;
  private split = 0;

  private caption: CaptionSpec | null = null;
  private asciiCap: AsciiCaption | null = null;
  private asciiKey = '';
  private cleanCanvas = document.createElement('canvas');
  private cleanKey = '';
  private cleanVersion = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  protected abstract uploadAtlas(atlas: AtlasInfo): void;
  protected abstract allocGrid(cols: number, rows: number): void;
  protected abstract draw(p: FrameParams): void;
  abstract destroy(): void;

  /** Characters + colours of the last rendered frame (for text/HTML export). */
  snapshot(): { cols: number; rows: number; text: string[][]; rgb: Uint8Array } | null {
    if (!this.grid) return null;
    const { cols, rows } = this.grid;
    const text: string[][] = [];
    for (let y = 0; y < rows; y++) {
      const line: string[] = [];
      for (let x = 0; x < cols; x++) line.push(this.chars[this.cells[(y * cols + x) * 4 + 3]] ?? ' ');
      text.push(line);
    }
    return { cols, rows, text, rgb: this.cells };
  }

  get cellAspect() {
    return this.glyphW / this.glyphH;
  }

  get revealing() {
    return this.revealStart >= 0;
  }

  /** True while a cursor effect is still animating (so the app keeps drawing when paused). */
  get interacting() {
    return this.presence > 0 || this.ripples.length > 0;
  }

  /** Send out a ripple from a grid position (click / tap). */
  poke(x: number, y: number, amp = 1) {
    this.ripples.push({ x, y, t0: this.wall || performance.now() / 1000, amp });
    if (this.ripples.length > 4) this.ripples.shift();
  }

  replayReveal(now: number) {
    this.revealStart = now;
  }

  setCaption(spec: CaptionSpec | null) {
    this.caption = spec;
  }

  setSize(w: number, h: number) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** Rebuild glyph atlas if font or charset changed. */
  configure(s: Settings, chars: string[]) {
    const key = [s.lineHeight, s.bold, chars.join('')].join('|');
    if (key === this.atlasKey) return;
    this.atlasKey = key;
    this.chars = chars;
    this.blank = chars.map((c) => c.trim() === '');
    this.dense = chars.map((_, i) => i).filter((i) => !this.blank[i]);
    if (!this.dense.length) this.dense = [chars.length - 1];
    this.blankSlot = chars.length;

    const c = document.createElement('canvas');
    const x = c.getContext('2d', { willReadFrequently: true })!;
    const font = `${s.bold ? 700 : 400} ${ATLAS_FONT}px "JetBrains Mono", ui-monospace, monospace`;
    x.font = font;
    this.glyphW = Math.round(x.measureText('M').width);
    this.glyphH = Math.round(ATLAS_FONT * s.lineHeight);
    const sw = this.glyphW + PAD * 2, sh = this.glyphH + PAD * 2;
    c.width = ATLAS_COLS * sw;
    c.height = Math.ceil((chars.length + 1) / ATLAS_COLS) * sh;
    x.font = font;
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    const dens: number[] = [];
    chars.forEach((ch, i) => {
      const ox = (i % ATLAS_COLS) * sw, oy = Math.floor(i / ATLAS_COLS) * sh;
      x.save();
      x.beginPath();
      x.rect(ox, oy, sw, sh);
      x.clip();
      x.fillText(ch, ox + PAD + this.glyphW / 2, oy + PAD + this.glyphH / 2 + ATLAS_FONT * 0.04);
      x.restore();
      const d = x.getImageData(ox + PAD, oy + PAD, this.glyphW, this.glyphH).data;
      let sum = 0;
      for (let k = 3; k < d.length; k += 4) sum += d[k];
      dens.push(sum / (255 * this.glyphW * this.glyphH));
    });
    const maxD = Math.max(...dens, 0);
    this.density = dens.map((d) => (maxD ? 0.25 + (0.75 * d) / maxD : 1));
    // dense chars sorted by ink coverage, so captions can pick "how solid" a cell is
    this.dense.sort((a, b) => dens[a] - dens[b]);
    this.atlasSize = [c.width, c.height];
    this.asciiKey = '';
    this.uploadAtlas({ canvas: c, width: c.width, height: c.height });
  }

  setGrid(grid: Grid) {
    const same = this.grid && this.grid.cols === grid.cols && this.grid.rows === grid.rows;
    this.grid = grid;
    if (same) return;
    const { cols, rows } = grid;
    const n = cols * rows;
    this.force = new Int16Array(n);
    this.boost = new Float32Array(n);
    this.rnd = new Float32Array(n);
    for (let i = 0; i < n; i++) this.rnd[i] = Math.random();
    this.colSpeed = new Float32Array(cols);
    this.colLen = new Float32Array(cols);
    this.colOff = new Float32Array(cols);
    for (let x = 0; x < cols; x++) {
      this.colSpeed[x] = (0.25 + Math.random() * 0.75) * Math.max(12, rows / 3);
      this.colLen[x] = 5 + Math.random() * rows * 0.35;
      this.colOff[x] = Math.random();
    }
    this.cells = new Uint8Array(n * 4);
    this.glowData = new Uint8Array(n * 4);
    this.asciiKey = '';
    this.allocGrid(cols, rows);
  }

  /** Draw a frame at time `t` (seconds). */
  render(s: Settings, t: number, _dt: number, opts: RenderOpts = {}) {
    const grid = this.grid;
    if (!grid || !this.chars.length) return;
    const { cols, rows } = grid;
    const nc = this.chars.length;
    const L = opts.loop ?? 0;
    const still = !!opts.still;
    const interactive = !still && !L;
    const fx = s.intensity;
    const flicker = Math.min(1, s.flicker * fx);
    const rain = Math.min(1, s.rain * fx);
    const glitch = Math.min(1, s.glitch * fx);
    const force = this.force, boost = this.boost, rnd = this.rnd;
    const dense = this.dense;
    const randDense = () => dense[(Math.random() * dense.length) | 0];
    /** snap an angular speed to whole cycles per loop */
    const snap = (w: number, period = TAU) => (L ? (period * Math.max(1, Math.round((w * L) / period))) / L : w);

    force.fill(-1);
    boost.fill(0);

    // digital rain — each column is a periodic function of time
    if (rain > 0) {
      for (let x = 0; x < cols; x++) {
        if (rnd[x] > rain) continue;
        const len = this.colLen[x];
        const C = rows + len;
        const v = L ? (Math.max(1, Math.round((L * this.colSpeed[x]) / C)) * C) / L : this.colSpeed[x];
        const head = Math.floor(mod(t * v / C + this.colOff[x], 1) * C);
        for (let k = 0; k < len; k++) {
          const y = head - k;
          if (y < 0 || y >= rows) continue;
          const i = y * cols + x;
          const f = 1 - k / len;
          if (k === 0) {
            let hs = Math.floor(t * 20);
            if (L) hs = mod(hs, Math.round(L * 20));
            force[i] = dense[hash(i * 31 + hs) % dense.length];
            boost[i] += 2.2;
          } else {
            boost[i] += f * 1.1 * rain;
            if (this.blank[grid.idx[i]] && f > 0.15) {
              let slot = Math.floor(t * 4 + rnd[i] * 9);
              if (L) slot = mod(slot, Math.round(L * 4));
              force[i] = dense[hash(i * 7 + slot * 1013) % dense.length];
              boost[i] -= 0.55;
            }
          }
        }
      }
    }

    if (interactive) this.pointerFx(s, cols, rows, randDense);

    // reveal sweep
    let revealP = 2;
    if (this.revealStart >= 0 && interactive) {
      revealP = (t - this.revealStart) / 1.8;
      if (revealP > 1.25) this.revealStart = -1;
    }

    // ascii caption mask
    const cap = this.caption?.style === 'ascii' ? this.asciiCaption(cols, rows) : null;
    const capTitle = hex('#ffffff'), capAccent = hex(this.caption?.color ?? '#ffffff');

    // colours
    const fg = hex(s.fg), ga = hex(s.gradA), gb = hex(s.gradB);
    const cd = this.cells, gd = this.glowData;
    const tmp = [0, 0, 0];
    const sat = s.saturation;
    const blankSlot = this.blankSlot;
    const flickP = flicker * 0.55;
    const flickPeriod = L ? Math.round(L * FLICKER_RATE) : 0;
    const hueRate = L ? snap(70, 360) : 70;

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const o = i * 4;
        let ci = grid.idx[i];
        let bst = boost[i];
        let l = grid.lum[i];

        // living-code flicker (deterministic: hash of cell + time slot)
        let flickOff = 0;
        if (flickP > 0) {
          let slot = Math.floor(t * FLICKER_RATE + rnd[i] * FLICKER_RATE);
          if (flickPeriod) slot = mod(slot, flickPeriod);
          const h = hash(Math.imul(i, 73856093) ^ Math.imul(slot + 1, 19349663));
          if ((h & 0xffff) / 65536 < flickP) {
            const r = (h >>> 16) & 3;
            flickOff = r < 2 ? r - 2 : r - 1;
          }
        }
        if (force[i] >= 0) ci = force[i];
        else if (flickOff && !this.blank[ci]) ci = Math.max(1, Math.min(nc - 1, ci + flickOff));

        if (revealP < 2) {
          const v = (y / rows) * 0.85 + rnd[i] * 0.15;
          if (v > revealP) { this.hide(o, blankSlot); continue; }
          if (revealP - v < 0.07) {
            if (!this.blank[ci] || Math.random() < 0.3) ci = randDense();
            bst += 1.6;
          }
        }

        let R: number, G: number, B: number;
        if (cap && cap.text[i] > 0.28) {
          // caption glyph: denser char where coverage is higher
          const cov = Math.min(1, (cap.text[i] - 0.28) / 0.6);
          let k = Math.round(cov * (dense.length - 1));
          if (flickOff) k = Math.max(0, Math.min(dense.length - 1, k + flickOff));
          ci = dense[k];
          const c = cap.accent[i] ? capAccent : capTitle;
          R = c[0]; G = c[1]; B = c[2];
          l = 1;
        } else if (cap && cap.halo[i] > 0.12) {
          this.hide(o, blankSlot);
          continue;
        } else {
          if (this.blank[ci]) { this.hide(o, blankSlot); continue; }
          if (force[i] >= 0 && this.blank[grid.idx[i]]) l = Math.max(l, 0.55);

          switch (s.colorMode) {
            case 'original': {
              const gr = (grid.r[i] + grid.g[i] + grid.b[i]) / 3;
              R = (gr + (grid.r[i] - gr) * sat) * 1.25;
              G = (gr + (grid.g[i] - gr) * sat) * 1.25;
              B = (gr + (grid.b[i] - gr) * sat) * 1.25;
              if (s.invert) { R = 255 - R; G = 255 - G; B = 255 - B; }
              const lift = 70 / Math.max(R, G, B, 1);
              if (lift > 1) { R *= lift; G *= lift; B *= lift; }
              break;
            }
            case 'mono':
              R = fg[0]; G = fg[1]; B = fg[2];
              break;
            case 'gradient':
              R = ga[0] + (gb[0] - ga[0]) * l;
              G = ga[1] + (gb[1] - ga[1]) * l;
              B = ga[2] + (gb[2] - ga[2]) * l;
              break;
            case 'matrix':
              R = 20 + 120 * l * l; G = 90 + 165 * l; B = 40 + 90 * l * l;
              break;
            case 'amber':
              R = 120 + 135 * l; G = 60 + 130 * l; B = 10 + 40 * l * l;
              break;
            default:
              hsl(x * (360 / cols) * 0.8 + y * 1.5 - t * hueRate, Math.min(1, 0.6 * sat), 0.35 + l * 0.35, tmp);
              R = tmp[0]; G = tmp[1]; B = tmp[2];
          }
        }

        if (bst > 0) {
          const w = Math.min(1, bst * 0.45);
          const mul = 1 + bst * 0.4;
          R = R * mul + (255 - R) * w;
          G = G * mul + (255 - G) * w;
          B = B * mul + (255 - B) * w;
        } else if (bst < 0) {
          const mul = Math.max(0.15, 1 + bst);
          R *= mul; G *= mul; B *= mul;
        }
        cd[o] = R > 255 ? 255 : R;
        cd[o + 1] = G > 255 ? 255 : G;
        cd[o + 2] = B > 255 ? 255 : B;
        cd[o + 3] = ci;
        const dd = this.density[ci] * (bst > 0 ? 1 + bst * 0.5 : 1);
        gd[o] = Math.min(255, cd[o] * dd);
        gd[o + 1] = Math.min(255, cd[o + 1] * dd);
        gd[o + 2] = Math.min(255, cd[o + 2] * dd);
      }
    }

    if (L) this.loopGlitch(glitch, t, L, rows, cols);
    else if (!still) this.updateGlitch(glitch, t, rows, cols);
    else this.bandCount = 0;

    const glowAmt = s.glow * Math.min(1.5, 0.4 + 0.6 * fx);
    const bg = hex(s.bg);
    const clean = this.caption?.style === 'clean' ? this.cleanCaption() : null;
    this.draw({
      cols, rows,
      cells: cd,
      glow: glowAmt > 0 ? gd : null,
      bg: [bg[0] / 255, bg[1] / 255, bg[2] / 255],
      time: t,
      wave: still ? 0 : Math.min(1.5, s.wave * fx),
      waveSpd: [snap(2.4), snap(0.7)],
      barSpd: L ? snap(0.18, 1.3) : 0.18,
      split: this.bandCount ? this.split : 0,
      glowAmt: glowAmt * 0.9,
      scan: s.scanlines,
      vig: s.vignette,
      grain: s.grain,
      scale: this.pixelScale,
      bands: this.bands,
      bandCount: this.bandCount,
      atlasSize: this.atlasSize,
      glyph: [this.glyphW, this.glyphH],
      pad: PAD,
      atlasCols: ATLAS_COLS,
      caption: clean,
      captionVersion: this.cleanVersion,
      lens: interactive ? this.lens : [0, 0, 0, 0],
      ripples: interactive ? this.rippleU : NO_RIPPLES,
    });
  }

  /** Visit cells within `rad` (in cell widths) of a grid point. */
  private around(cx: number, cy: number, rad: number, fn: (i: number, dist: number) => void) {
    const grid = this.grid!;
    const A = this.cellAspect;
    const y0 = Math.max(0, Math.floor(cy - rad * A)), y1 = Math.min(grid.rows, Math.ceil(cy + rad * A));
    const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(grid.cols, Math.ceil(cx + rad));
    for (let y = y0; y < y1; y++) {
      const dy = (y - cy) / A;
      for (let x = x0; x < x1; x++) {
        const dx = x - cx;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < rad) fn(y * grid.cols + x, dist);
      }
    }
  }

  /**
   * Cursor effects run on the wall clock (not the animation clock) so they stay smooth
   * while the art is paused. The pointer is eased and fades in/out instead of popping.
   */
  private pointerFx(s: Settings, cols: number, rows: number, randDense: () => number) {
    const boost = this.boost, force = this.force;
    const now = performance.now() / 1000;
    const dt = this.wall ? Math.min(0.05, now - this.wall) : 0;
    this.wall = now;

    const target = s.spotlight ? this.pointer : null;
    if (target) {
      if (this.presence === 0) {
        this.ptr = { ...target };
        this.trail = [];
      }
      const k = 1 - Math.exp(-dt * 16);
      this.ptr.x += (target.x - this.ptr.x) * k;
      this.ptr.y += (target.y - this.ptr.y) * k;
    }
    this.presence += ((target ? 1 : 0) - this.presence) * (1 - Math.exp(-dt * (target ? 10 : 5)));
    if (this.presence < 0.003) this.presence = 0;
    this.trail.push({ ...this.ptr });
    if (this.trail.length > 10) this.trail.shift();

    const R = Math.max(5, cols * 0.08);
    const pres = this.presence;
    const { x: px, y: py } = this.ptr;
    this.lens = [0, 0, 0, 0];

    if (pres > 0) {
      if (s.cursorFx === 'lens') {
        // magnifying glass (done in the shader) plus a soft light under it
        this.lens = [px / cols, py / rows, R / cols, pres];
        this.around(px, py, R, (i, d) => {
          const f = 1 - d / R;
          boost[i] += f * f * 0.7 * pres;
        });
      } else if (s.cursorFx === 'scramble') {
        // characters churn along a fading comet trail
        this.trail.forEach((p, j) => {
          const w = (j + 1) / this.trail.length;
          const r = R * (0.4 + 0.6 * w);
          this.around(p.x, p.y, r, (i, d) => {
            const f = (1 - d / r) * w * pres;
            boost[i] = Math.max(boost[i], f * f * 1.6);
            if (Math.random() < f * 0.3) force[i] = randDense();
          });
        });
      } else {
        // ripple: small waves trail behind the pointer as it moves
        const moved = Math.hypot(px - this.lastEmit.x, (py - this.lastEmit.y) / this.cellAspect);
        if (moved > R * 0.35 && now - this.lastEmit.t > 0.07) {
          this.poke(px, py, 0.4 * pres);
          this.lastEmit = { x: px, y: py, t: now };
        }
        this.around(px, py, R * 0.6, (i, d) => {
          const f = 1 - d / (R * 0.6);
          boost[i] += f * f * 0.6 * pres;
        });
      }
    }

    // expanding rings from clicks / taps / ripple mode
    const SPEED = cols * 0.45, W = Math.max(1.5, cols * 0.025), LIFE = 1.3;
    this.ripples = this.ripples.filter((r) => now - r.t0 < LIFE);
    this.rippleU.fill(0);
    this.ripples.forEach((r, k) => {
      const age = now - r.t0;
      const amp = r.amp * (1 - age / LIFE);
      const front = age * SPEED;
      this.rippleU.set([r.x / cols, r.y / rows, age, amp], k * 4);
      this.around(r.x, r.y, front + W * 1.5, (i, d) => {
        const x = Math.abs(d - front) / (W * 1.5);
        if (x >= 1) return;
        const f = (1 - x) * amp;
        boost[i] += f * 1.2;
        if (Math.random() < f * 0.35) force[i] = randDense();
      });
    });
  }

  private hide(o: number, slot: number) {
    const cd = this.cells, gd = this.glowData;
    cd[o] = cd[o + 1] = cd[o + 2] = 0;
    cd[o + 3] = slot;
    gd[o] = gd[o + 1] = gd[o + 2] = 0;
  }

  private asciiCaption(cols: number, rows: number): AsciiCaption | null {
    const spec = this.caption;
    if (!spec) return null;
    const key = JSON.stringify([spec, cols, rows, this.cellAspect]);
    if (key !== this.asciiKey) {
      this.asciiKey = key;
      this.asciiCap = buildAsciiCaption(spec, cols, rows, this.cellAspect);
    }
    return this.asciiCap;
  }

  private cleanCaption(): HTMLCanvasElement | null {
    const spec = this.caption;
    if (!spec) return null;
    const { width: W, height: H } = this.canvas;
    const key = JSON.stringify([spec, W, H]);
    if (key !== this.cleanKey) {
      this.cleanKey = key;
      drawCleanCaption(this.cleanCanvas, spec, W, H);
      this.cleanVersion++;
    }
    return this.cleanCanvas;
  }

  /** Random glitch bursts for live playback. */
  private updateGlitch(glitch: number, t: number, rows: number, cols: number) {
    if (glitch <= 0) { this.bandCount = 0; return; }
    if (t > this.glitchUntil && Math.random() < glitch * 0.04) {
      this.glitchUntil = t + 0.08 + Math.random() * 0.25 * (0.5 + glitch);
      this.nextGlitchPick = 0;
    }
    if (t > this.glitchUntil) { this.bandCount = 0; return; }
    if (t >= this.nextGlitchPick) {
      this.nextGlitchPick = t + 0.04 + Math.random() * 0.05;
      this.pickBands(glitch, rows, cols, Math.random);
    }
  }

  /** Deterministic glitch schedule for loops: half-second slots, each may hold one burst. */
  private loopGlitch(glitch: number, t: number, L: number, rows: number, cols: number) {
    this.bandCount = 0;
    if (glitch <= 0) return;
    const SLOT = 0.5;
    const j = Math.floor(t / SLOT) % Math.max(1, Math.round(L / SLOT));
    if (hash01(j * 7 + 1013) > glitch * 0.55) return;
    const dur = 0.08 + hash01(j * 7 + 99) * 0.2 * (0.5 + glitch);
    const start = j * SLOT + hash01(j * 7 + 77) * (SLOT - dur);
    if (t < start || t > start + dur) return;
    let seed = j * 131 + Math.floor((t - start) / 0.05) * 7919;
    this.pickBands(glitch, rows, cols, () => hash01(seed++));
  }

  private pickBands(glitch: number, rows: number, cols: number, rand: () => number) {
    this.bandCount = Math.min(8, 2 + ((rand() * 6 * glitch) | 0));
    for (let k = 0; k < this.bandCount; k++) {
      const r0 = (rand() * rows) | 0;
      this.bands[k * 3] = r0;
      this.bands[k * 3 + 1] = Math.min(rows, r0 + 1 + ((rand() * rows * 0.12) | 0));
      this.bands[k * 3 + 2] = (rand() - 0.5) * 0.12 * glitch;
    }
    this.split = (0.3 + rand() * 1.2 * glitch) / cols;
  }
}
