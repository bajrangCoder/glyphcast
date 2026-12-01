import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { Renderer } from './render';
import type { Settings } from './settings';

export interface LoopJob {
  renderer: Renderer;
  state: Settings;
  seconds: number;
  fps: number;
  onProgress: (p: number) => void;
  cancelled: () => boolean;
}

export class Cancelled extends Error {}

const yieldUI = () => new Promise((r) => setTimeout(r, 0));

/** Copy of the GPU canvas we can read pixels from. */
function grabber(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  return { canvas: c, ctx };
}

function renderFrame(job: LoopJob, i: number) {
  job.renderer.render(job.state, i / job.fps, 1 / job.fps, { loop: job.seconds });
}

/** Seamless looping GIF. The canvas must already be sized to the output resolution. */
export async function exportGif(job: LoopJob): Promise<Blob> {
  const { width: w, height: h } = job.renderer.canvas;
  const frames = Math.round(job.seconds * job.fps);
  const g = grabber(w, h);

  // Shared palette from a few frames spread over the loop -> no palette flicker.
  const samples: Uint8ClampedArray[] = [];
  for (const k of [0, 0.33, 0.66]) {
    renderFrame(job, Math.floor(k * frames));
    g.ctx.drawImage(job.renderer.canvas, 0, 0);
    samples.push(g.ctx.getImageData(0, 0, w, h).data);
  }
  const step = 4 * 3; // subsample pixels for speed
  const pool = new Uint8ClampedArray(Math.ceil((samples.length * w * h * 4) / step) * 4);
  let o = 0;
  for (const d of samples) for (let i = 0; i < d.length; i += step * 4) {
    pool[o++] = d[i]; pool[o++] = d[i + 1]; pool[o++] = d[i + 2]; pool[o++] = 255;
  }
  const palette = quantize(pool.subarray(0, o), 256);

  const gif = GIFEncoder();
  const delay = Math.round(1000 / job.fps);
  for (let i = 0; i < frames; i++) {
    if (job.cancelled()) throw new Cancelled();
    renderFrame(job, i);
    g.ctx.drawImage(job.renderer.canvas, 0, 0);
    const rgba = g.ctx.getImageData(0, 0, w, h).data;
    const index = applyPalette(rgba, palette);
    gif.writeFrame(index, w, h, i === 0 ? { palette, delay, repeat: 0 } : { delay });
    job.onProgress((i + 1) / frames);
    await yieldUI();
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

export const canEncodeVideo = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

async function pickCodec(w: number, h: number, bitrate: number, fps: number) {
  const options: { codec: string; mux: 'avc' | 'vp9' }[] = [
    { codec: 'avc1.640034', mux: 'avc' },
    { codec: 'avc1.640033', mux: 'avc' },
    { codec: 'avc1.640028', mux: 'avc' },
    { codec: 'avc1.4d0028', mux: 'avc' },
    { codec: 'vp09.00.40.08', mux: 'vp9' },
    { codec: 'vp09.00.10.08', mux: 'vp9' },
  ];
  for (const o of options) {
    const config: VideoEncoderConfig = { codec: o.codec, width: w, height: h, bitrate, framerate: fps };
    try {
      const r = await VideoEncoder.isConfigSupported(config);
      if (r.supported) return { config, mux: o.mux };
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Seamless looping MP4, encoded frame-by-frame with WebCodecs (not real-time). */
export async function exportLoopVideo(job: LoopJob, loops = 1): Promise<Blob> {
  const { width: w, height: h } = job.renderer.canvas;
  const perLoop = Math.round(job.seconds * job.fps);
  const frames = perLoop * loops;
  const bitrate = Math.min(60_000_000, Math.round(w * h * job.fps * 0.25));
  const picked = await pickCodec(w, h, bitrate, job.fps);
  if (!picked) throw new Error('No supported video codec for this size');

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: picked.mux, width: w, height: h, frameRate: job.fps },
    fastStart: 'in-memory',
  });
  let failure: unknown = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (failure = e),
  });
  enc.configure(picked.config);

  const g = grabber(w, h);
  const dur = 1e6 / job.fps;
  for (let i = 0; i < frames; i++) {
    if (job.cancelled()) {
      enc.close();
      throw new Cancelled();
    }
    if (failure) throw failure;
    renderFrame(job, i % perLoop);
    g.ctx.drawImage(job.renderer.canvas, 0, 0);
    const frame = new VideoFrame(g.canvas, { timestamp: Math.round(i * dur), duration: Math.round(dur) });
    enc.encode(frame, { keyFrame: i % (job.fps * 2) === 0 });
    frame.close();
    job.onProgress((i + 1) / frames);
    while (enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
    if (i % 2 === 0) await yieldUI();
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  muxer.finalize();
  return new Blob([target.buffer], { type: 'video/mp4' });
}
