// Every sheet as a shot of its own: nobody photographs five sheets from the
// very same spot in the very same light. Each sheet's photo is turned and
// framed a little differently, exposed and white-balanced a little apart, now
// and then with the shadow of the hand or phone over it or a flash's glare,
// with its own grain and JPEG quality — as from different phones on different
// days. Only canvas operations (the GPU does them), seeded by the sheet.
import { rng } from '../hand/realism';

export interface Shot {
  angle: number;
  zoom: number;
  dx: number;
  dy: number;
  brightness: number;
  contrast: number;
  saturate: number;
  /** Warm (> 0) or cool (< 0) light, 0..1. */
  warm: number;
  vignette: number;
  shadow: { from: number; depth: number; reach: number; bend: number } | null;
  flash: { x: number; y: number; r: number; a: number } | null;
  grain: number;
  quality: number;
}

export function shotFor(seed: number): Shot {
  const r = rng(seed ^ 0x2545f491);
  const s = () => r() * 2 - 1;
  return {
    angle: s() * 1.3,
    zoom: 1,
    dx: s() * 0.012,
    dy: s() * 0.012,
    brightness: 1 + s() * 0.06,
    contrast: 1 + s() * 0.05,
    saturate: 1 + s() * 0.08,
    warm: s() * 0.6,
    vignette: 0.05 + r() * 0.16,
    shadow: r() < 0.35 ? { from: Math.floor(r() * 4), depth: 0.08 + r() * 0.12, reach: 0.18 + r() * 0.22, bend: s() } : null,
    flash: r() < 0.12 ? { x: 0.3 + r() * 0.4, y: 0.3 + r() * 0.4, r: 0.08 + r() * 0.1, a: 0.18 + r() * 0.2 } : null,
    grain: 0.035 + r() * 0.06,
    quality: 0.82 + r() * 0.11,
  };
}

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

let grainTile: OffscreenCanvas | null = null;
function grain(): OffscreenCanvas {
  if (grainTile) return grainTile;
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d')!;
  const img = g.createImageData(256, 256);
  const r = rng(77);
  for (let i = 0; i < img.data.length; i += 4) {
    // Roughly Gaussian: the sum of three.
    const v = 128 + ((r() + r() + r() - 1.5) / 1.5) * 127;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return (grainTile = c);
}

/** `src` (w × h) drawn into `ctx` (the same size) as the shot `s`. */
/** Enough zoom that the turned and moved picture still fills the frame. */
function shotZoom(s: Shot, w: number, h: number) {
  const a = (s.angle * Math.PI) / 180;
  return Math.max(s.zoom, 1 + Math.abs(Math.sin(a)) * (Math.max(w, h) / Math.min(w, h)) + 2 * Math.max(Math.abs(s.dx), Math.abs(s.dy)) + 0.004);
}

/** Where a point of the photo (px of a w × h frame) is in the shot, and back: the caret and clicks go by it. */
export function shotMap(s: Shot | null, w: number, h: number) {
  if (!s) return { to: (x: number, y: number): [number, number] => [x, y], from: (x: number, y: number): [number, number] => [x, y] };
  const a = (s.angle * Math.PI) / 180;
  const z = shotZoom(s, w, h);
  const [c, n] = [Math.cos(a), Math.sin(a)];
  const [cx, cy, tx, ty] = [w / 2, h / 2, w / 2 + s.dx * w, h / 2 + s.dy * h];
  return {
    to: (x: number, y: number): [number, number] => {
      const [X, Y] = [(x - cx) * z, (y - cy) * z];
      return [tx + X * c - Y * n, ty + X * n + Y * c];
    },
    from: (x: number, y: number): [number, number] => {
      const [X, Y] = [x - tx, y - ty];
      return [cx + (X * c + Y * n) / z, cy + (-X * n + Y * c) / z];
    },
  };
}

export function drawShot(ctx: Ctx, src: CanvasImageSource, w: number, h: number, s: Shot) {
  const a = (s.angle * Math.PI) / 180;
  const zoom = shotZoom(s, w, h);
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.filter = `brightness(${s.brightness.toFixed(3)}) contrast(${s.contrast.toFixed(3)}) saturate(${s.saturate.toFixed(3)})`;
  ctx.translate(w / 2 + s.dx * w, h / 2 + s.dy * h);
  ctx.rotate(a);
  ctx.scale(zoom, zoom);
  ctx.drawImage(src, -w / 2, -h / 2, w, h);
  ctx.restore();

  ctx.save();
  // The light's colour: a warm lamp or a cool window.
  if (Math.abs(s.warm) > 0.05) {
    ctx.globalCompositeOperation = 'multiply';
    const k = Math.abs(s.warm);
    ctx.fillStyle = s.warm > 0 ? `rgb(255 ${Math.round(255 - 14 * k)} ${Math.round(255 - 32 * k)})` : `rgb(${Math.round(255 - 22 * k)} ${Math.round(255 - 8 * k)} 255)`;
    ctx.fillRect(0, 0, w, h);
  }
  // The hand or the phone between the lamp and the sheet.
  if (s.shadow) {
    const { from, depth, reach, bend } = s.shadow;
    ctx.globalCompositeOperation = 'multiply';
    ctx.filter = `blur(${Math.round(Math.min(w, h) * 0.05)}px)`;
    ctx.fillStyle = `rgba(20,22,30,${depth.toFixed(3)})`;
    const m = Math.min(w, h);
    ctx.translate(w / 2, h / 2);
    ctx.rotate((from * Math.PI) / 2);
    const W = from % 2 ? h : w;
    const H = from % 2 ? w : h;
    ctx.beginPath();
    ctx.moveTo(-W / 2 - m * 0.2, H / 2 + m * 0.2);
    ctx.lineTo(-W / 2 - m * 0.2, H / 2 - H * reach * (0.6 + 0.4 * (1 + bend) / 2));
    ctx.bezierCurveTo(-W * 0.1, H / 2 - H * reach * (1.1 + 0.3 * bend), W * 0.15, H / 2 - H * reach * 0.9, W * (0.1 + 0.2 * bend), H / 2 + m * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = 'none';
  }
  // The flash's glare on the paper.
  if (s.flash) {
    const f = s.flash;
    const R = f.r * Math.min(w, h);
    const g = ctx.createRadialGradient(f.x * w, f.y * h, 0, f.x * w, f.y * h, R);
    g.addColorStop(0, `rgba(255,255,255,${f.a.toFixed(3)})`);
    g.addColorStop(0.4, `rgba(255,255,255,${(f.a * 0.45).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  // The lens darker towards the corners.
  const v = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) / 2);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, `rgba(0,0,0,${s.vignette.toFixed(3)})`);
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
  // The sensor's grain.
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = s.grain;
  const p = ctx.createPattern(grain(), 'repeat');
  if (p) {
    ctx.fillStyle = p;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}
