import { Renderer, type AtlasInfo, type FrameParams } from './core';

const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D uCells;   // rgb = colour, a = atlas slot / 255
uniform sampler2D uGlow;    // rgb = colour * glyph density (mipmapped)
uniform sampler2D uAtlas;   // white glyphs, coverage in alpha
uniform vec2 uGrid;         // cols, rows
uniform vec2 uRes;          // canvas px
uniform vec2 uAtlasSize;    // atlas px
uniform vec2 uGlyph;        // glyph box px in atlas
uniform float uPad;
uniform float uAtlasCols;
uniform vec3 uBg;
uniform float uTime, uWave, uSplit, uGlowAmt, uScan, uVig, uGrain, uScale, uBarSpd, uHasCaption;
uniform vec2 uWaveSpd;
uniform vec4 uLens;         // x, y, radius (fraction of width), strength
uniform vec4 uRipples[4];   // x, y, age, amplitude
uniform sampler2D uCaption;
uniform vec3 uBands[8];
uniform int uBandCount;
out vec4 outColor;

float glyph(vec2 p, vec2 gdx, vec2 gdy, out vec3 col) {
  vec2 g = p * uGrid;
  vec2 cell = clamp(floor(g), vec2(0.0), uGrid - 1.0);
  float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
  vec4 c = texelFetch(uCells, ivec2(cell), 0);
  float slot = floor(c.a * 255.0 + 0.5);
  vec2 a = vec2(mod(slot, uAtlasCols), floor(slot / uAtlasCols));
  vec2 f = clamp(g - cell, 0.0, 1.0);
  vec2 px = a * (uGlyph + 2.0 * uPad) + uPad + f * uGlyph;
  float m = textureGrad(uAtlas, px / uAtlasSize, gdx, gdy).a;
  col = c.rgb;
  return m * inside;
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uRes;
  vec2 p0 = p;
  vec2 px = p * uRes;

  // cursor lens: magnify around the pointer
  if (uLens.w > 0.0) {
    vec2 c = uLens.xy * uRes;
    vec2 d = px - c;
    float r = length(d) / (uLens.z * uRes.x);
    if (r < 1.0) {
      float k = 1.0 - uLens.w * 0.45 * (1.0 - r * r) * (1.0 - r * r);
      p = (c + d * k) / uRes;
    }
  }
  // ripples: push pixels along the ring
  for (int i = 0; i < 4; i++) {
    vec4 rp = uRipples[i];
    if (rp.w <= 0.0) continue;
    vec2 d = px - rp.xy * uRes;
    float dist = length(d);
    float w = 0.025 * uRes.x;
    float x = (dist - rp.z * 0.45 * uRes.x) / w;
    float a = rp.w * exp(-x * x) * sin(x * 2.5) * w * 0.5;
    p += d / max(dist, 1.0) * a / uRes;
  }

  vec2 gdx = dFdx(p) * uGrid * uGlyph / uAtlasSize;
  vec2 gdy = dFdy(p) * uGrid * uGlyph / uAtlasSize;

  float row = floor(p.y * uGrid.y);
  float off = 0.0;
  if (uWave > 0.0) {
    off += sin(row * 0.18 + uTime * uWaveSpd.x) * (0.6 + 0.4 * sin(uTime * uWaveSpd.y + row * 0.03)) * uWave * 3.0 / uGrid.x;
  }
  for (int i = 0; i < 8; i++) {
    if (i >= uBandCount) break;
    vec3 b = uBands[i];
    if (row >= b.x && row < b.y) off += b.z;
  }
  p.x -= off;

  vec3 cc;
  float m = glyph(p, gdx, gdy, cc);
  vec3 col = mix(uBg, cc, m);

  if (uSplit > 0.0) {
    vec3 c1, c2;
    float m1 = glyph(p + vec2(uSplit, 0.0), gdx, gdy, c1);
    float m2 = glyph(p - vec2(uSplit, 0.0), gdx, gdy, c2);
    col.r = mix(uBg.r, max(c1.r, 0.6 * m1), m1);
    col.b = mix(uBg.b, max(c2.b, 0.6 * m2), m2);
  }

  if (uGlowAmt > 0.0) {
    vec3 g = textureLod(uGlow, p, 0.8).rgb * 0.45
           + textureLod(uGlow, p, 2.2).rgb * 0.45
           + textureLod(uGlow, p, 3.8).rgb * 0.35;
    col += g * uGlowAmt;
  }

  if (uScan > 0.0) {
    float period = max(2.0, 3.0 * uScale);
    float s = 0.5 + 0.5 * cos(gl_FragCoord.y * 6.2831853 / period);
    col *= 1.0 - uScan * 0.45 * s;
    float bar = mod(uTime * uBarSpd, 1.3) - 0.15;
    col += uScan * 0.05 * smoothstep(0.09, 0.0, abs(p.y - bar));
  }

  if (uVig > 0.0) {
    vec2 q = gl_FragCoord.xy / uRes - 0.5;
    float d = length(q);
    col *= 1.0 - uVig * 0.9 * smoothstep(0.3, 0.85, d);
  }

  if (uHasCaption > 0.5) {
    vec4 cap = textureLod(uCaption, p0, 0.0);
    col = mix(col, cap.rgb, cap.a);
  }

  if (uGrain > 0.0) {
    col += (hash(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) * uGrain * 0.12;
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export class WebGLRenderer extends Renderer {
  readonly kind = 'webgl2' as const;
  private gl: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private texCells: WebGLTexture;
  private texGlow: WebGLTexture;
  private texAtlas: WebGLTexture;
  private texCaption: WebGLTexture;
  private captionVersion = -1;

  constructor(canvas: HTMLCanvasElement, opts: { preserve?: boolean } = {}) {
    super(canvas);
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: opts.preserve ?? false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not supported on this device.');
    this.gl = gl;

    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    for (const n of ['uCells', 'uGlow', 'uAtlas', 'uGrid', 'uRes', 'uAtlasSize', 'uGlyph', 'uPad', 'uAtlasCols', 'uBg',
      'uTime', 'uWave', 'uSplit', 'uGlowAmt', 'uScan', 'uVig', 'uGrain', 'uScale', 'uBands', 'uBandCount',
      'uWaveSpd', 'uBarSpd', 'uHasCaption', 'uCaption', 'uLens', 'uRipples']) {
      this.u[n] = gl.getUniformLocation(prog, n);
    }

    const mkTex = (unit: number, filter: number, minFilter = filter) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texCells = mkTex(0, gl.NEAREST);
    this.texGlow = mkTex(1, gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
    this.texAtlas = mkTex(2, gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
    this.texCaption = mkTex(3, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.uniform1i(this.u.uCaption, 3);
    gl.uniform1i(this.u.uCells, 0);
    gl.uniform1i(this.u.uGlow, 1);
    gl.uniform1i(this.u.uAtlas, 2);
  }

  protected uploadAtlas(a: AtlasInfo) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texAtlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a.canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  protected allocGrid(cols: number, rows: number) {
    const gl = this.gl;
    for (const [unit, tex] of [[0, this.texCells], [1, this.texGlow]] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }

  protected draw(p: FrameParams) {
    const gl = this.gl;
    const u = this.u;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texCells);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, p.cols, p.rows, gl.RGBA, gl.UNSIGNED_BYTE, p.cells);
    if (p.glow) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texGlow);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, p.cols, p.rows, gl.RGBA, gl.UNSIGNED_BYTE, p.glow);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    if (p.caption && p.captionVersion !== this.captionVersion) {
      this.captionVersion = p.captionVersion;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.texCaption);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.caption);
    }
    gl.uniform1f(u.uHasCaption, p.caption ? 1 : 0);
    gl.uniform2f(u.uWaveSpd, p.waveSpd[0], p.waveSpd[1]);
    gl.uniform1f(u.uBarSpd, p.barSpd);
    gl.uniform4f(u.uLens, p.lens[0], p.lens[1], p.lens[2], p.lens[3]);
    gl.uniform4fv(u.uRipples, p.ripples);
    gl.uniform2f(u.uGrid, p.cols, p.rows);
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform2f(u.uAtlasSize, p.atlasSize[0], p.atlasSize[1]);
    gl.uniform2f(u.uGlyph, p.glyph[0], p.glyph[1]);
    gl.uniform1f(u.uPad, p.pad);
    gl.uniform1f(u.uAtlasCols, p.atlasCols);
    gl.uniform3f(u.uBg, p.bg[0], p.bg[1], p.bg[2]);
    gl.uniform1f(u.uTime, p.time);
    gl.uniform1f(u.uWave, p.wave);
    gl.uniform1f(u.uSplit, p.split);
    gl.uniform1f(u.uGlowAmt, p.glow ? p.glowAmt : 0);
    gl.uniform1f(u.uScan, p.scan);
    gl.uniform1f(u.uVig, p.vig);
    gl.uniform1f(u.uGrain, p.grain);
    gl.uniform1f(u.uScale, p.scale);
    gl.uniform3fv(u.uBands, p.bands);
    gl.uniform1i(u.uBandCount, p.bandCount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
