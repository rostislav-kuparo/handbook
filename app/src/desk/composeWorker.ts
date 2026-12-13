/// <reference lib="webworker" />
// The desk's compositor off the main thread: the GPU work, the sheet's traces
// (graphite, needle holes, creases), the toner and the shot's look all happen
// here, so the window never stops while a sheet is laid onto the photo. The
// picture goes straight to the canvas on screen (handed over to this worker).
import { DeskRenderer, type InkLook, type Placement, type PhotoLook } from './compose';
import type { Specular } from './analysis';
import type { Photo } from './photo';
import { printerLook } from './printer';
import { reliefOf } from './relief';
import { drawShot, type Shot } from './shot';
import { WEAR_SCALE, wearCanvas, type WearSettings, type WorkMap } from './wear';

export interface DrawJob {
  photoId: string;
  ink: ImageBitmap;
  toner: ImageBitmap | null;
  placement: Placement;
  wear: WearSettings;
  /** Whether a task is printed on the sheet (the printer's look). */
  printed: boolean;
  seed: number;
  size: { w: number; h: number };
  work: WorkMap;
  light: { x: number; y: number };
  ink_: InkLook;
  photo: Omit<PhotoLook, 'specular'>;
  docInk: string;
  shot: Shot | null;
}

export type ComposeOp =
  | { op: 'init'; canvas: OffscreenCanvas }
  | { op: 'photo'; id: string; bitmap: ImageBitmap; width: number; height: number; glare: Specular | null }
  | { op: 'draw'; job: DrawJob }
  | { op: 'jpeg'; quality: number };

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, t);

let screen: OffscreenCanvasRenderingContext2D | null = null;
let renderer: DeskRenderer | null = null;
let current: string | null = null;
let lastShot: Shot | null = null;
const photos = new Map<string, { photo: Photo; glare: Specular | null }>();
const noPen = new OffscreenCanvas(1, 1);

/** A bitmap as a canvas: WebGL takes a canvas's alpha the way it is told (a bitmap's, as it was made). */
function canvasOf(b: ImageBitmap): OffscreenCanvas {
  const c = new OffscreenCanvas(b.width, b.height);
  c.getContext('2d')!.drawImage(b, 0, 0);
  b.close();
  return c;
}

/** Grey toner (white paper) → how much toner lies where, as the compositor's printer reads it. */
function coverage(b: ImageBitmap): OffscreenCanvas {
  const c = canvasOf(b);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    d[i] = d[i + 1] = d[i + 2] = 0;
    d[i + 3] = Math.round(255 * (1 - g));
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function draw(job: DrawJob) {
  const r = renderer!;
  const p = photos.get(job.photoId);
  if (!p) throw new Error('фото стола не загружено');
  if (current !== job.photoId) {
    r.setPhoto(p.photo);
    current = job.photoId;
    screen!.canvas.width = p.photo.width;
    screen!.canvas.height = p.photo.height;
  }
  const w = job.wear;
  const relief = w.folds > 0 || (w.on && w.holes) ? reliefOf(job.size, w, job.seed, job.work.pivots, job.light) : null;
  const rubbed = w.on ? wearCanvas(job.work, job.size, WEAR_SCALE, w, job.seed, job.light) : null;
  r.setToner(job.toner ? coverage(job.toner) : null);
  r.setLayers(null, rubbed);
  r.setRelief(relief);
  r.setPrinter(job.printed ? printerLook(w.printer, w.printerSeed) : null);
  r.setInk(canvasOf(job.ink), noPen, job.placement);
  r.render(job.ink_, { ...job.photo, specular: p.glare }, job.docInk);
  // Onto the screen: as it is, or as a shot of its own.
  const { width, height } = screen!.canvas;
  lastShot = job.shot;
  if (job.shot) drawShot(screen!, r.canvas as OffscreenCanvas, width, height, job.shot);
  else {
    screen!.clearRect(0, 0, width, height);
    screen!.drawImage(r.canvas as OffscreenCanvas, 0, 0);
  }
}

self.onmessage = async (e: MessageEvent<{ id: number; req: ComposeOp }>) => {
  const { id, req } = e.data;
  try {
    let result: unknown = null;
    switch (req.op) {
      case 'init':
        screen = req.canvas.getContext('2d')!;
        renderer = new DeskRenderer(new OffscreenCanvas(1, 1));
        result = { maxTexture: renderer.maxTexture };
        break;
      case 'photo': {
        const old = photos.get(req.id);
        old?.photo.bitmap.close();
        photos.set(req.id, { photo: { bitmap: req.bitmap, width: req.width, height: req.height, name: req.id }, glare: req.glare });
        if (current === req.id) current = null;
        // A few desks kept (each sheet may have its own); the oldest go.
        while (photos.size > 4) {
          const [k, v] = photos.entries().next().value!;
          if (k === current) break;
          v.photo.bitmap.close();
          photos.delete(k);
        }
        break;
      }
      case 'draw':
        draw(req.job);
        break;
      case 'jpeg':
        result = await screen!.canvas.convertToBlob({ type: 'image/jpeg', quality: lastShot?.quality ?? req.quality });
        break;
    }
    post({ id, ok: true, result });
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
