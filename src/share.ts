import { DEFAULTS, type Settings } from './settings';

// Share links carry everything in the URL hash, so nothing is uploaded:
//   #s=<base64url JSON of settings that differ from the defaults>
//   &i=<base64url of a small WebP/JPEG of the framed photo>

export interface SharedLink {
  style: Partial<Settings> | null;
  image: Uint8Array | null;
}

export function toB64u(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(code: string): Uint8Array {
  const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function encodeStyle(state: Settings): string {
  const diff: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) if (state[k] !== DEFAULTS[k]) diff[k] = state[k];
  return toB64u(new TextEncoder().encode(JSON.stringify(diff)));
}

function decodeStyle(code: string): Partial<Settings> | null {
  try {
    const obj = JSON.parse(new TextDecoder().decode(fromB64u(code))) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      // only accept known keys with the right type
      if (k in DEFAULTS && typeof v === typeof DEFAULTS[k as keyof Settings]) out[k] = v;
    }
    return out as Partial<Settings>;
  } catch {
    return null;
  }
}

/** Reads a share link from the hash and removes it from the address bar. */
export function takeSharedLink(hash: string): SharedLink | null {
  const s = hash.match(/[#&]s=([\w-]+)/);
  const i = hash.match(/[#&]i=([\w-]+)/);
  if (!s && !i) return null;
  window.history.replaceState(null, '', location.pathname + location.search);
  let image: Uint8Array | null = null;
  try {
    image = i ? fromB64u(i[1]) : null;
  } catch {
    image = null;
  }
  return { style: s ? decodeStyle(s[1]) : null, image };
}

export function shareUrl(state: Settings, image: Uint8Array | null): string {
  return `${location.origin}${location.pathname}#s=${encodeStyle(state)}${image ? `&i=${toB64u(image)}` : ''}`;
}
