# Glyphcast

Turn a photo, video or webcam feed into animated ASCII art, in the browser.

Pick a style, choose a frame size, add a caption and export a PNG, a looping MP4/GIF, or a link
that opens the same piece for someone else. Everything runs client-side; nothing is uploaded.

## Features

- **Sources**: upload, drag and drop or paste an image; load a video; use the webcam.
- **Styles**: 8 presets (Living Code, Matrix, Amber CRT, Neon, Glitch, Paper, Sketch, Pixel) with
  live previews of your photo, plus a shuffle button.
- **Frames**: original, 9:16, 4:5, 1:1, 3:4, 16:9. Drag to pan, scroll or pinch to zoom.
- **Captions**: title and subtitle, either as plain text over the art or drawn with characters.
- **Advanced settings**: character sets (including custom), brightness, contrast, gamma, edge
  detection, dithering, colour modes, flicker, digital rain, glitch, wave, glow, scanlines,
  vignette, grain.
- **Export**: PNG up to 4K, seamless MP4 and GIF loops, live recording, plain text, coloured HTML.
- **Share links**: the style and a small copy of the photo are stored in the URL hash.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Pause / play |
| `C` (hold) | Show the original photo |
| `X` | Shuffle style |
| `1`–`8` | Presets |
| `S` | Save PNG |
| `G` / `M` | Export loop as GIF / MP4 |
| `V` | Start / stop live recording |
| `R` | Replay intro |
| `F` | Fullscreen |
| `O` | Open file |
| `Cmd/Ctrl+Z`, `Shift+Cmd/Ctrl+Z` | Undo / redo |

## Development

Requires Node 20+.

```bash
npm install
npm run dev
```

`npm run build` type-checks and writes the static site to `dist/`.

## Deploying to Cloudflare Workers

The app is a static site served with [Workers static assets](https://developers.cloudflare.com/workers/static-assets/).
Configuration is in `wrangler.jsonc`.

```bash
npx wrangler login
npm run deploy
```

## How it works

- `src/engine.ts` crops and downsamples the source to one pixel per character cell and maps
  brightness to a character.
- `src/render/core.ts` decides the character and colour of every cell each frame (flicker, rain,
  captions, cursor spotlight) and packs them into two small textures.
- A single fragment shader draws the glyphs from a pre-rendered atlas and applies wave, glitch,
  glow, scanlines, vignette and grain. There is a WebGPU backend (`src/render/webgpu.ts`) and a
  WebGL 2 fallback (`src/render/webgl.ts`); the app picks WebGPU when it is available.
- Animation is a function of time only. Loop exports snap every effect to a whole number of
  cycles per loop, so the last frame runs into the first without a jump.
- MP4 loops are encoded with WebCodecs and [mp4-muxer](https://github.com/Vanilagy/mp4-muxer);
  GIFs with [gifenc](https://github.com/mattdesl/gifenc).

## Browser support

Recent Chrome, Edge, Safari and Firefox. WebGL 2 is required. MP4 loop export needs WebCodecs
(Chrome, Edge, Safari 17+, Firefox 130+).
