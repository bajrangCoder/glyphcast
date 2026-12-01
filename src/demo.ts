/** Procedural demo image so the app has something to show before an upload. */
export function makeDemo(): HTMLCanvasElement {
  const W = 1200, H = 1200;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = c.getContext('2d')!;

  const bg = x.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b0620');
  bg.addColorStop(1, '#02010a');
  x.fillStyle = bg;
  x.fillRect(0, 0, W, H);

  // soft back light
  const halo = x.createRadialGradient(W * 0.5, H * 0.42, 50, W * 0.5, H * 0.42, W * 0.6);
  halo.addColorStop(0, 'rgba(90,60,255,0.55)');
  halo.addColorStop(1, 'rgba(90,60,255,0)');
  x.fillStyle = halo;
  x.fillRect(0, 0, W, H);

  // ring
  x.save();
  x.translate(W / 2, H * 0.46);
  x.rotate(-0.35);
  x.scale(1, 0.28);
  x.lineWidth = 46;
  const rg = x.createLinearGradient(-500, 0, 500, 0);
  rg.addColorStop(0, '#29e7ff');
  rg.addColorStop(1, '#ff3ca6');
  x.strokeStyle = rg;
  x.beginPath();
  x.arc(0, 0, 470, Math.PI, Math.PI * 2);
  x.stroke();
  x.restore();

  // planet
  const r = 300;
  const sp = x.createRadialGradient(W / 2 - 110, H * 0.46 - 130, 20, W / 2, H * 0.46, r);
  sp.addColorStop(0, '#fff3c4');
  sp.addColorStop(0.25, '#ffb347');
  sp.addColorStop(0.65, '#e0306e');
  sp.addColorStop(1, '#2a0a3d');
  x.fillStyle = sp;
  x.beginPath();
  x.arc(W / 2, H * 0.46, r, 0, Math.PI * 2);
  x.fill();

  // ring front half
  x.save();
  x.translate(W / 2, H * 0.46);
  x.rotate(-0.35);
  x.scale(1, 0.28);
  x.lineWidth = 46;
  x.strokeStyle = rg;
  x.beginPath();
  x.arc(0, 0, 470, 0, Math.PI);
  x.stroke();
  x.restore();

  // stars
  for (let i = 0; i < 140; i++) {
    x.fillStyle = `rgba(255,255,255,${Math.random() * 0.9})`;
    const s = Math.random() * 5 + 1;
    x.fillRect(Math.random() * W, Math.random() * H, s, s);
  }

  x.fillStyle = '#ffffff';
  x.font = '900 150px "Inter Variable", system-ui, sans-serif';
  x.textAlign = 'center';
  x.fillText('DROP A', W / 2, H * 0.86);
  x.fillStyle = '#c8ff3d';
  x.fillText('PHOTO', W / 2, H * 0.98);
  return c;
}
