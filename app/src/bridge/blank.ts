// The task as the neural-net bridge sees it: the same shape the bridge had
// in the first version (its marks, prompt and answer code came over as they
// were), made from a task of this version. The sheet is this version's: A4
// the way the task lies, the picture on it as the printer puts it.
import { blankRect as rectOn, blobOf, type BlankAttrs } from '../workspace/blank';
import { MM, type SheetSize } from './page';

export interface BlankMark {
  u: number;
  v: number;
  kind: 'circle' | 'dot' | 'cross' | 'end' | 'free';
}

export interface Blank {
  /** For caching: the picture's own key. */
  id: string;
  name: string;
  image: Blob;
  px: [number, number];
  format: 'a4';
  landscape: boolean;
  white: number;
  marks?: BlankMark[];
}

export const BLANK_FORMATS = { a4: { name: 'A4', mm: [210, 297] as [number, number] } };

const ids = new WeakMap<BlankAttrs, string>();
let next = 1;

/** A task of the document as the bridge's blank. */
export function bridgeBlank(a: BlankAttrs): Blank {
  let id = ids.get(a);
  if (!id) ids.set(a, (id = `b${next++}-${a.src.length}-${a.w}x${a.h}`));
  return { id, name: a.name, image: blobOf(a.src), px: [a.w, a.h], format: 'a4', landscape: a.w > a.h, white: a.white };
}

/** The paper, mm: A4 the way the task lies. */
export const blankPaperMm = (b: Pick<Blank, 'px'>): [number, number] => (b.px[0] > b.px[1] ? [297, 210] : [210, 297]);

export function blankSheet(b: Pick<Blank, 'px'>): SheetSize {
  const [w, h] = blankPaperMm(b);
  return { w: w * MM, h: h * MM };
}

/** Where the picture lies on the sheet, px: as this version prints it («по размеру листа»). */
export function blankRect(b: Pick<Blank, 'px'>, sheet: SheetSize) {
  return rectOn({ w: b.px[0], h: b.px[1] }, sheet.w, sheet.h);
}

const MAX_SIDE = 3500;

export async function pixels(image: Blob): Promise<{ data: Uint8ClampedArray; w: number; h: number; full: [number, number] }> {
  const bitmap = await createImageBitmap(image);
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * k));
    const h = Math.max(1, Math.round(bitmap.height * k));
    const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    return { data: ctx.getImageData(0, 0, w, h).data, w, h, full: [bitmap.width, bitmap.height] };
  } finally {
    bitmap.close();
  }
}

export const lum = (d: Uint8ClampedArray, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** How dark the toner is at a pixel of brightness `l`, 0..1 (1: none). */
export const tonerOf = (l: number, white: number) => Math.min(1, l / (white * 0.94));

const pictures = new Map<string, Promise<{ url: string; dataUrl: string }>>();

/** The task as the printer prints it: grey levels, the paper white. */
export function blankPicture(b: Blank): Promise<{ url: string; dataUrl: string }> {
  const key = `${b.id}|${b.white}`;
  let hit = pictures.get(key);
  if (!hit) {
    hit = (async () => {
      const { data, w, h } = await pixels(b.image);
      const out = new ImageData(w, h);
      for (let i = 0; i < data.length; i += 4) {
        const g = Math.round(255 * tonerOf(lum(data, i), b.white));
        out.data[i] = out.data[i + 1] = out.data[i + 2] = g;
        out.data[i + 3] = 255;
      }
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d')!.putImageData(out, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      return { url: URL.createObjectURL(blob), dataUrl };
    })();
    pictures.set(key, hit);
    if (pictures.size > 4) pictures.delete(pictures.keys().next().value!);
  }
  return hit;
}
