export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export interface ToastAction {
  label: string;
  run: () => void;
}

let toastTimer = 0;

export function toast(msg: string, action?: ToastAction) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('has-action', Boolean(action));
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => {
      el.classList.remove('show');
      action.run();
    };
    el.appendChild(b);
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), action ? 6000 : 2200);
}

/** Hover tooltips for any element with data-tip (and optional data-key shortcut). */
export function initTooltips() {
  const tip = $('tooltip');
  let timer = 0;
  document.addEventListener('pointerover', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
    clearTimeout(timer);
    if (!el || e.pointerType === 'touch') {
      tip.classList.remove('show');
      return;
    }
    timer = window.setTimeout(() => {
      tip.textContent = el.dataset.tip ?? '';
      if (el.dataset.key) {
        const kbd = document.createElement('kbd');
        kbd.textContent = el.dataset.key;
        tip.appendChild(kbd);
      }
      const r = el.getBoundingClientRect();
      tip.classList.add('show');
      const tr = tip.getBoundingClientRect();
      const below = r.top < 80;
      tip.style.left = `${clamp(r.left + r.width / 2 - tr.width / 2, 8, innerWidth - tr.width - 8)}px`;
      tip.style.top = `${below ? r.bottom + 8 : r.top - tr.height - 8}px`;
    }, 350);
  });
  document.addEventListener('pointerdown', () => {
    clearTimeout(timer);
    tip.classList.remove('show');
  });
}
