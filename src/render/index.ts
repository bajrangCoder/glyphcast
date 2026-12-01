import type { BackendKind, Renderer } from './core';
import { WebGLRenderer } from './webgl';
import { WebGPURenderer } from './webgpu';

export type { Renderer, BackendKind } from './core';
export type BackendPref = 'auto' | BackendKind;

export const webgpuAvailable = () => WebGPURenderer.supported();

/**
 * Create a renderer on a fresh canvas. A canvas can only ever hold one context type,
 * so every attempt gets its own element. Falls back WebGPU → WebGL2.
 */
export async function createRenderer(pref: BackendPref): Promise<{ renderer: Renderer; fellBack: boolean }> {
  const want: BackendKind = pref === 'webgl2' ? 'webgl2' : webgpuAvailable() ? 'webgpu' : 'webgl2';
  if (want === 'webgpu') {
    try {
      return { renderer: await WebGPURenderer.create(document.createElement('canvas')), fellBack: false };
    } catch (e) {
      console.warn('[glyphcast] WebGPU init failed, using WebGL2', e);
      return { renderer: new WebGLRenderer(document.createElement('canvas')), fellBack: pref === 'webgpu' };
    }
  }
  return { renderer: new WebGLRenderer(document.createElement('canvas')), fellBack: pref === 'webgpu' };
}

/** Small preserved-buffer renderer for preset thumbnails. */
export function createThumbRenderer(): Renderer | null {
  try {
    return new WebGLRenderer(document.createElement('canvas'), { preserve: true });
  } catch {
    return null;
  }
}
