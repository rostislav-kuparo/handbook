// What the photo tells about itself: where the sheet is, how blurred and
// noisy the picture is, where the lamp glares. The work is in desk-core.
import type { Bow } from './bow';
import type { Pt } from './homography';
import type { Photo } from './photo';
import type { AnalysisOp } from './worker';

export interface Found {
  corners: Pt[];
  confidence: number;
  snapped: boolean[];
  /** A scan: the sheet fills the whole frame (no perspective, no edges). */
  scan: boolean;
}
export interface Noise {
  a: number[];
  b: number[];
  rho: number;
  smooth: number;
  tiles: number;
}
export interface Measure {
  sides: (number | null)[];
  sigma: number | null;
  sharpen: number;
  noise: Noise | null;
  reliable: boolean;
}
export interface Specular {
  width: number;
  height: number;
  rgba: Uint8Array;
}
export interface ObjectMask {
  width: number;
  height: number;
  objects: number;
  data: Uint8Array;
}
export interface Curved {
  corners: Pt[];
  bows: Bow[];
  max: number;
  fitted: boolean[];
}

let worker: Worker | null = null;
let next = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function call<T>(req: AnalysisOp, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (e.data.ok) p?.resolve(e.data.result);
      else p?.reject(new Error(e.data.error));
    };
  }
  const id = next++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, req }, transfer);
  });
}

export interface Analysis {
  found: Found | null;
  curved: Curved | null;
  measure: Measure | null;
  specular: Specular | null;
}

function hand(photo: Photo) {
  const ctx = new OffscreenCanvas(photo.width, photo.height).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(photo.bitmap, 0, 0);
  const rgba = new Uint8Array(ctx.getImageData(0, 0, photo.width, photo.height).data.buffer);
  return call<void>({ op: 'setPhoto', rgba, width: photo.width, height: photo.height }, [rgba.buffer]);
}

/** The lamp's glare on a sheet already found (when a kept desk is opened again). */
export async function glareOf(photo: Photo, corners: Pt[]): Promise<Specular | null> {
  await hand(photo);
  return call<Specular | null>({ op: 'specular', corners, scale: 4 });
}

/** Everything the desk needs from a photo, in one go. */
export async function analyse(photo: Photo): Promise<Analysis> {
  await hand(photo);
  const found = await call<Found | null>({ op: 'findSheet' });
  if (!found) return { found: null, curved: null, measure: null, specular: null };
  const [curved, measure, specular] = await Promise.all([
    found.scan ? Promise.resolve(null) : call<Curved>({ op: 'curvedSides', corners: found.corners }).catch(() => null),
    call<Measure>({ op: 'measure', corners: found.corners, sides: found.snapped }).catch(() => null),
    call<Specular | null>({ op: 'specular', corners: found.corners, scale: 4 }).catch(() => null),
  ]);
  return { found, curved, measure, specular };
}
