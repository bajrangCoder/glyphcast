import type { Settings } from './settings';

/** A sampled image: one entry per character cell. */
export interface Grid {
  cols: number;
  rows: number;
  /** processed luminance 0..1 (after invert) */
  lum: Float32Array;
  r: Uint8ClampedArray;
  g: Uint8ClampedArray;
  b: Uint8ClampedArray;
  /** index into the charset */
  idx: Uint16Array;
}

const pre = document.createElement('canvas');
const prectx = pre.getContext('2d')!;
const sc = document.createElement('canvas');
const sctx = sc.getContext('2d', { willReadFrequently: true })!;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface Crop { x: number; y: number; w: number; h: number }

/**
 * Downsample a cropped region of a source into a cols x rows grid of cells.
 */
export function sample(
  src: CanvasImageSource,
  crop: Crop,
  cols: number,
  rows: number,
  s: Settings,
  nChars: number,
  mirror: boolean,
): Grid {
  // Two-step downscale for smoother averaging of large photos.
  let from: CanvasImageSource = src;
  let { x: fx, y: fy, w: fw, h: fh } = crop;
  if (crop.w > cols * 4) {
    pre.width = cols * 4;
    pre.height = rows * 4;
    prectx.imageSmoothingEnabled = true;
    prectx.imageSmoothingQuality = 'high';
    prectx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, pre.width, pre.height);
    from = pre;
    fx = 0; fy = 0; fw = pre.width; fh = pre.height;
  }

  if (sc.width !== cols || sc.height !== rows) {
    sc.width = cols;
    sc.height = rows;
  }
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.save();
  if (mirror) {
    sctx.translate(cols, 0);
    sctx.scale(-1, 1);
  }
  sctx.clearRect(0, 0, cols, rows);
  sctx.drawImage(from, fx, fy, fw, fh, 0, 0, cols, rows);
  sctx.restore();
  const data = sctx.getImageData(0, 0, cols, rows).data;

  const n = cols * rows;
  const r = new Uint8ClampedArray(n);
  const g = new Uint8ClampedArray(n);
  const b = new Uint8ClampedArray(n);
  const lum = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const R = data[i * 4], G = data[i * 4 + 1], B = data[i * 4 + 2], A = data[i * 4 + 3] / 255;
    r[i] = R * A; g[i] = G * A; b[i] = B * A;
    let l = ((0.2126 * R + 0.7152 * G + 0.0722 * B) / 255) * A;
    l = (l - 0.5) * s.contrast + 0.5 + s.brightness;
    l = Math.pow(clamp01(l), s.gamma);
    lum[i] = l;
  }

  if (s.edges > 0) {
    const e = new Float32Array(n);
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const i = y * cols + x;
        const tl = lum[i - cols - 1], t = lum[i - cols], tr = lum[i - cols + 1];
        const l = lum[i - 1], rr = lum[i + 1];
        const bl = lum[i + cols - 1], bm = lum[i + cols], br = lum[i + cols + 1];
        const gx = -tl - 2 * l - bl + tr + 2 * rr + br;
        const gy = -tl - 2 * t - tr + bl + 2 * bm + br;
        e[i] = clamp01(Math.sqrt(gx * gx + gy * gy) * 1.6);
      }
    }
    for (let i = 0; i < n; i++) lum[i] = lum[i] * (1 - s.edges) + e[i] * s.edges;
  }

  for (let i = 0; i < n; i++) {
    let l = s.invert ? 1 - lum[i] : lum[i];
    if (l < s.threshold) l = 0;
    lum[i] = l;
  }

  const idx = new Uint16Array(n);
  const max = nChars - 1;
  if (s.dither) {
    const w = Float32Array.from(lum);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const old = clamp01(w[i]);
        const q = Math.round(old * max);
        idx[i] = q;
        const err = old - q / max;
        if (x + 1 < cols) w[i + 1] += (err * 7) / 16;
        if (y + 1 < rows) {
          if (x > 0) w[i + cols - 1] += (err * 3) / 16;
          w[i + cols] += (err * 5) / 16;
          if (x + 1 < cols) w[i + cols + 1] += err / 16;
        }
      }
    }
  } else {
    for (let i = 0; i < n; i++) idx[i] = Math.round(lum[i] * max);
  }

  return { cols, rows, lum, r, g, b, idx };
}

export function gridToText(grid: Grid, chars: string[]): string {
  const lines: string[] = [];
  for (let y = 0; y < grid.rows; y++) {
    let line = '';
    for (let x = 0; x < grid.cols; x++) line += chars[grid.idx[y * grid.cols + x]] ?? ' ';
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}
