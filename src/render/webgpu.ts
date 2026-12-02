import { Renderer, type AtlasInfo, type FrameParams } from './core';

const WGSL = /* wgsl */ `
struct U {
  grid: vec2f, res: vec2f,
  atlasSize: vec2f, glyph: vec2f,
  bg: vec4f,
  pad: f32, atlasCols: f32, time: f32, wave: f32,
  split: f32, glowAmt: f32, scan: f32, vig: f32,
  grain: f32, scale: f32, bandCount: f32, barSpd: f32,
  waveSpd: vec2f, hasCaption: f32, _p: f32,
  bands: array<vec4f, 8>,
  lens: vec4f,
  ripples: array<vec4f, 4>,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var cellsT: texture_2d<f32>;
@group(0) @binding(2) var glowT: texture_2d<f32>;
@group(0) @binding(3) var atlasT: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;
@group(0) @binding(5) var captionT: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

fn glyph(p: vec2f, gdx: vec2f, gdy: vec2f, col: ptr<function, vec3f>) -> f32 {
  let g = p * u.grid;
  let cell = clamp(floor(g), vec2f(0.0), u.grid - 1.0);
  let inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
  let c = textureLoad(cellsT, vec2i(cell), 0);
  let slot = floor(c.a * 255.0 + 0.5);
  let a = vec2f(slot - u.atlasCols * floor(slot / u.atlasCols), floor(slot / u.atlasCols));
  let f = clamp(g - cell, vec2f(0.0), vec2f(1.0));
  let px = a * (u.glyph + 2.0 * u.pad) + u.pad + f * u.glyph;
  let m = textureSampleGrad(atlasT, samp, px / u.atlasSize, gdx, gdy).a;
  *col = c.rgb;
  return m * inside;
}

fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var p = pos.xy / u.res;
  let p0 = p;
  let px = pos.xy;

  // cursor lens: magnify around the pointer
  if (u.lens.w > 0.0) {
    let c = u.lens.xy * u.res;
    let d = px - c;
    let r = length(d) / (u.lens.z * u.res.x);
    if (r < 1.0) {
      let k = 1.0 - u.lens.w * 0.45 * (1.0 - r * r) * (1.0 - r * r);
      p = (c + d * k) / u.res;
    }
  }
  // ripples: push pixels along the ring
  for (var i = 0; i < 4; i++) {
    let rp = u.ripples[i];
    if (rp.w <= 0.0) { continue; }
    let d = px - rp.xy * u.res;
    let dist = length(d);
    let w = 0.025 * u.res.x;
    let x = (dist - rp.z * 0.45 * u.res.x) / w;
    let a = rp.w * exp(-x * x) * sin(x * 2.5) * w * 0.5;
    p += d / max(dist, 1.0) * a / u.res;
  }

  let gdx = dpdx(p) * u.grid * u.glyph / u.atlasSize;
  let gdy = dpdy(p) * u.grid * u.glyph / u.atlasSize;

  let row = floor(p.y * u.grid.y);
  var off = 0.0;
  if (u.wave > 0.0) {
    off += sin(row * 0.18 + u.time * u.waveSpd.x) * (0.6 + 0.4 * sin(u.time * u.waveSpd.y + row * 0.03)) * u.wave * 3.0 / u.grid.x;
  }
  for (var i = 0; i < 8; i++) {
    if (f32(i) >= u.bandCount) { break; }
    let b = u.bands[i];
    if (row >= b.x && row < b.y) { off += b.z; }
  }
  p.x -= off;

  var cc: vec3f;
  let m = glyph(p, gdx, gdy, &cc);
  var col = mix(u.bg.rgb, cc, m);

  if (u.split > 0.0) {
    var c1: vec3f;
    var c2: vec3f;
    let m1 = glyph(p + vec2f(u.split, 0.0), gdx, gdy, &c1);
    let m2 = glyph(p - vec2f(u.split, 0.0), gdx, gdy, &c2);
    col.r = mix(u.bg.r, max(c1.r, 0.6 * m1), m1);
    col.b = mix(u.bg.b, max(c2.b, 0.6 * m2), m2);
  }

  if (u.glowAmt > 0.0) {
    let g = textureSampleLevel(glowT, samp, p, 0.8).rgb * 0.45
          + textureSampleLevel(glowT, samp, p, 2.2).rgb * 0.45
          + textureSampleLevel(glowT, samp, p, 3.8).rgb * 0.35;
    col += g * u.glowAmt;
  }

  if (u.scan > 0.0) {
    let period = max(2.0, 3.0 * u.scale);
    let s = 0.5 + 0.5 * cos(pos.y * 6.2831853 / period);
    col *= 1.0 - u.scan * 0.45 * s;
    let bar = (u.time * u.barSpd) % 1.3 - 0.15;
    col += vec3f(u.scan * 0.05 * smoothstep(0.09, 0.0, abs(p.y - bar)));
  }

  if (u.vig > 0.0) {
    let d = length(pos.xy / u.res - 0.5);
    col *= 1.0 - u.vig * 0.9 * smoothstep(0.3, 0.85, d);
  }

  if (u.hasCaption > 0.5) {
    let cap = textureSampleLevel(captionT, samp, p0, 0.0);
    col = mix(col, cap.rgb, cap.a);
  }

  if (u.grain > 0.0) {
    col += vec3f((hash(pos.xy + fract(u.time) * 91.0) - 0.5) * u.grain * 0.12);
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const GLOW_LEVELS = 6;
const mipCount = (w: number, h: number) => Math.floor(Math.log2(Math.max(w, h))) + 1;

/** Box-downsample an RGBA8 buffer by 2 (clamped edges). */
function downsample(src: Uint8Array<ArrayBuffer>, w: number, h: number): [Uint8Array<ArrayBuffer>, number, number] {
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = Math.min(w - 1, x * 2), x1 = Math.min(w - 1, x * 2 + 1);
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
      const o = (y * nw + x) * 4;
      for (let k = 0; k < 4; k++) out[o + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
    }
  }
  return [out, nw, nh];
}

export class WebGPURenderer extends Renderer {
  readonly kind = 'webgpu' as const;
  private device!: GPUDevice;
  private ctx!: GPUCanvasContext;
  private pipeline!: GPURenderPipeline;
  private ubuf!: GPUBuffer;
  private sampler!: GPUSampler;
  private texCells: GPUTexture | null = null;
  private texGlow: GPUTexture | null = null;
  private texAtlas: GPUTexture | null = null;
  private bind: GPUBindGroup | null = null;
  private uniforms = new Float32Array(80);
  private texCaption: GPUTexture | null = null;
  private captionVersion = -1;
  private glowLevels = 1;
  lost = false;

  static supported() {
    return typeof navigator !== 'undefined' && 'gpu' in navigator;
  }

  static async create(canvas: HTMLCanvasElement): Promise<WebGPURenderer> {
    if (!WebGPURenderer.supported()) throw new Error('WebGPU not available');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter');
    const device = await adapter.requestDevice();
    const r = new WebGPURenderer(canvas);
    r.init(device);
    return r;
  }

  private init(device: GPUDevice) {
    this.device = device;
    device.lost.then(() => (this.lost = true));
    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) throw new Error('Could not get a WebGPU canvas context');
    this.ctx = ctx;
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });

    const module = device.createShaderModule({ code: WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.ubuf = device.createBuffer({ size: this.uniforms.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.texCaption = this.makeCaptionTexture(1, 1);
    this.sampler = device.createSampler({
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    });
  }

  private makeCaptionTexture(w: number, h: number) {
    return this.device.createTexture({
      size: [w, h], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  protected uploadAtlas(a: AtlasInfo) {
    const levels = mipCount(a.width, a.height);
    this.texAtlas?.destroy();
    const tex = this.device.createTexture({
      size: [a.width, a.height],
      format: 'rgba8unorm',
      mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    // Build the mip chain with progressive 2D downscales.
    let src: HTMLCanvasElement = a.canvas;
    let w = a.width, h = a.height;
    for (let level = 0; level < levels; level++) {
      if (level > 0) {
        const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
        const c = document.createElement('canvas');
        c.width = nw;
        c.height = nh;
        const x = c.getContext('2d')!;
        x.imageSmoothingQuality = 'high';
        x.drawImage(src, 0, 0, nw, nh);
        src = c;
        w = nw;
        h = nh;
      }
      this.device.queue.copyExternalImageToTexture({ source: src }, { texture: tex, mipLevel: level }, [w, h]);
    }
    this.texAtlas = tex;
    this.bind = null;
  }

  protected allocGrid(cols: number, rows: number) {
    this.texCells?.destroy();
    this.texGlow?.destroy();
    this.texCells = this.device.createTexture({
      size: [cols, rows], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.glowLevels = Math.min(GLOW_LEVELS, mipCount(cols, rows));
    this.texGlow = this.device.createTexture({
      size: [cols, rows], format: 'rgba8unorm', mipLevelCount: this.glowLevels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.bind = null;
  }

  protected draw(p: FrameParams) {
    if (this.lost || !this.texCells || !this.texGlow || !this.texAtlas) return;
    const dev = this.device;
    const q = dev.queue;
    q.writeTexture({ texture: this.texCells }, p.cells, { bytesPerRow: p.cols * 4 }, [p.cols, p.rows]);
    if (p.glow) {
      let buf = p.glow, w = p.cols, h = p.rows;
      for (let level = 0; level < this.glowLevels; level++) {
        if (level > 0) [buf, w, h] = downsample(buf, w, h);
        q.writeTexture({ texture: this.texGlow, mipLevel: level }, buf, { bytesPerRow: w * 4 }, [w, h]);
      }
    }

    if (p.caption && p.captionVersion !== this.captionVersion) {
      this.captionVersion = p.captionVersion;
      const { width: w, height: h } = p.caption;
      if (!this.texCaption || this.texCaption.width !== w || this.texCaption.height !== h) {
        this.texCaption?.destroy();
        this.texCaption = this.makeCaptionTexture(w, h);
        this.bind = null;
      }
      q.copyExternalImageToTexture({ source: p.caption }, { texture: this.texCaption }, [w, h]);
    }

    if (!this.bind) {
      this.bind = dev.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.ubuf } },
          { binding: 1, resource: this.texCells.createView() },
          { binding: 2, resource: this.texGlow.createView() },
          { binding: 3, resource: this.texAtlas.createView() },
          { binding: 4, resource: this.sampler },
          { binding: 5, resource: this.texCaption!.createView() },
        ],
      });
    }

    const U = this.uniforms;
    U.set([p.cols, p.rows, this.canvas.width, this.canvas.height, p.atlasSize[0], p.atlasSize[1], p.glyph[0], p.glyph[1]], 0);
    U.set([p.bg[0], p.bg[1], p.bg[2], 1], 8);
    U.set([p.pad, p.atlasCols, p.time, p.wave, p.split, p.glow ? p.glowAmt : 0, p.scan, p.vig, p.grain, p.scale, p.bandCount, p.barSpd], 12);
    U.set([p.waveSpd[0], p.waveSpd[1], p.caption ? 1 : 0, 0], 24);
    for (let k = 0; k < 8; k++) U.set([p.bands[k * 3], p.bands[k * 3 + 1], p.bands[k * 3 + 2], 0], 28 + k * 4);
    U.set(p.lens, 60);
    U.set(p.ripples, 64);
    q.writeBuffer(this.ubuf, 0, U);

    const enc = dev.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: this.ctx.getCurrentTexture().createView(),
        loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.draw(3);
    pass.end();
    q.submit([enc.finish()]);
  }

  destroy() {
    this.texCells?.destroy();
    this.texGlow?.destroy();
    this.texAtlas?.destroy();
    this.texCaption?.destroy();
    this.ctx?.unconfigure();
    this.device?.destroy();
  }
}
