import type { CaptionSpec } from './settings';

/*
 * Captions come in two styles:
 *  - clean: crisp typography composited over the ASCII (like a reel title card)
 *  - ascii: the text is rasterised into the character grid itself, with a dark halo
 */

const FONT = '"Inter Variable", system-ui, sans-serif';

interface Line { text: string; px: number; y: number; accent: boolean }

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) {
        out.push(line);
        line = word;
      } else line = test;
    }
    out.push(line);
  }
  return out.filter((l, i, a) => l || (i > 0 && i < a.length - 1));
}

/** Lays out title + subtitle lines for a W×H frame. */
function layout(
  ctx: CanvasRenderingContext2D,
  spec: CaptionSpec,
  W: number,
  H: number,
  ascii: boolean,
): { lines: Line[]; top: number; bottom: number } {
  const base = Math.min(W, H * 0.8);
  const titlePx = base * (ascii ? 0.13 : 0.095) * spec.size;
  const subPx = titlePx * (ascii ? 0.55 : 0.46);
  const maxW = W * 0.86;
  const lines: Line[] = [];
  let h = 0;
  if (spec.title.trim()) {
    ctx.font = `${ascii ? 900 : 800} ${titlePx}px ${FONT}`;
    for (const t of wrap(ctx, spec.title, maxW)) {
      lines.push({ text: t, px: titlePx, y: h, accent: false });
      h += titlePx * 1.02;
    }
  }
  if (spec.sub.trim()) {
    if (lines.length) h += subPx * 0.25;
    ctx.font = `${ascii ? 800 : 700} ${subPx}px ${FONT}`;
    for (const t of wrap(ctx, spec.sub, maxW)) {
      lines.push({ text: t, px: subPx, y: h, accent: true });
      h += subPx * 1.2;
    }
  }
  const top = spec.pos === 'top' ? H * 0.08 : spec.pos === 'center' ? (H - h) / 2 : H * 0.92 - h;
  for (const l of lines) l.y += top;
  return { lines, top, bottom: top + h };
}

function setFont(ctx: CanvasRenderingContext2D, l: Line, ascii: boolean) {
  ctx.font = `${l.accent ? (ascii ? 800 : 700) : ascii ? 900 : 800} ${l.px}px ${FONT}`;
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = l.accent ? '0px' : `${-l.px * 0.025}px`;
}

/** Draws the clean caption layer (transparent background) at output resolution. */
export function drawCleanCaption(canvas: HTMLCanvasElement, spec: CaptionSpec, W: number, H: number) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  const { lines, top, bottom } = layout(ctx, spec, W, H, false);
  if (!lines.length) return;

  // soft scrim for legibility
  const pad = (bottom - top) * 0.6 + H * 0.04;
  const g = ctx.createLinearGradient(0, top - pad, 0, bottom + pad);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.5, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, top - pad, W, bottom - top + pad * 2);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const l of lines) {
    setFont(ctx, l, false);
    ctx.shadowColor = l.accent ? spec.color : 'rgba(0,0,0,0.8)';
    ctx.shadowBlur = l.accent ? l.px * 0.5 : l.px * 0.25;
    ctx.fillStyle = l.accent ? spec.color : '#ffffff';
    ctx.fillText(l.text, W / 2, l.y);
  }
  ctx.shadowBlur = 0;
}

export interface AsciiCaption {
  /** text coverage per cell, 0..1 */
  text: Float32Array;
  /** halo coverage per cell, 0..1 (cells to clear around the text) */
  halo: Float32Array;
  /** 1 when the cell belongs to the subtitle */
  accent: Uint8Array;
}

const maskCanvas = document.createElement('canvas');

/** Rasterises the caption into the character grid. */
export function buildAsciiCaption(spec: CaptionSpec, cols: number, rows: number, cellAspect: number): AsciiCaption {
  const S = 4; // mask px per cell horizontally
  const cellH = S / cellAspect;
  const W = cols * S;
  const H = Math.round(rows * cellH);
  maskCanvas.width = W;
  maskCanvas.height = H;
  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true })!;
  const { lines } = layout(ctx, spec, W, H, true);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  // pass 1: halo (thick stroke) in blue channel
  ctx.clearRect(0, 0, W, H);
  ctx.lineJoin = 'round';
  for (const l of lines) {
    setFont(ctx, l, true);
    ctx.strokeStyle = '#0000ff';
    ctx.lineWidth = Math.max(S * 2.2, l.px * 0.22);
    ctx.strokeText(l.text, W / 2, l.y);
  }
  const haloData = ctx.getImageData(0, 0, W, H).data;

  // pass 2: text — title in red, subtitle in green
  ctx.clearRect(0, 0, W, H);
  for (const l of lines) {
    setFont(ctx, l, true);
    ctx.fillStyle = l.accent ? '#00ff00' : '#ff0000';
    ctx.fillText(l.text, W / 2, l.y);
  }
  const textData = ctx.getImageData(0, 0, W, H).data;

  const n = cols * rows;
  const text = new Float32Array(n);
  const halo = new Float32Array(n);
  const accent = new Uint8Array(n);
  for (let y = 0; y < rows; y++) {
    const y0 = Math.floor(y * cellH), y1 = Math.max(y0 + 1, Math.floor((y + 1) * cellH));
    for (let x = 0; x < cols; x++) {
      let t = 0, h = 0, g = 0, cnt = 0;
      for (let my = y0; my < y1 && my < H; my++) {
        for (let mx = x * S; mx < (x + 1) * S; mx++) {
          const o = (my * W + mx) * 4;
          const a = textData[o + 3] / 255;
          t += a;
          g += a * (textData[o + 1] > textData[o] ? 1 : 0);
          h += haloData[o + 3] / 255;
          cnt++;
        }
      }
      const i = y * cols + x;
      text[i] = cnt ? t / cnt : 0;
      halo[i] = cnt ? h / cnt : 0;
      accent[i] = t > 0 && g / t > 0.5 ? 1 : 0;
    }
  }
  return { text, halo, accent };
}
