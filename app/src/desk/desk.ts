// The desk: a photo of a sheet lying on a table, found and measured once.
// Kept next to the program as desks/<id>.jpg + desks/<id>.json.
import { useSyncExternalStore } from 'react';
import { platform } from '../platform';
import { getSettings, setSettings } from '../settings';
import type { Orientation } from '../workspace/pages';
import { analyse, glareOf, type Analysis, type Measure, type Specular } from './analysis';
import type { Bow } from './bow';
import type { Pt } from './homography';
import { loadPhoto, type Photo } from './photo';
import { homography } from './homography';

export interface SavedDesk {
  format: 'handbook2-desk';
  id: string;
  name: string;
  width: number;
  height: number;
  corners: Pt[];
  bows: Bow[] | null;
  /** Long side across: the document is laid on a landscape sheet. */
  orientation: Orientation;
  measure: Measure | null;
  scan: boolean;
  createdAt: number;
}

interface State {
  desk: SavedDesk | null;
  photo: Photo | null;
  glare: Specular | null;
  busy: string | null;
  /** Grows when the gallery or a sheet's own desk changes. */
  tick: number;
}
let state: State = { desk: null, photo: null, glare: null, busy: null, tick: 0 };
const ls = new Set<() => void>();
function set(p: Partial<State>) {
  state = { ...state, ...p };
  ls.forEach((l) => l());
}
export const getDesk = () => state;
export const useDesk = () =>
  useSyncExternalStore(
    (l) => (ls.add(l), () => ls.delete(l)),
    () => state,
  );

const side = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/**
 * The corners turned so the sheet's top edge is the one that runs most nearly
 * left-to-right in the photo: the text then stands upright in the picture,
 * whichever way the sheet lies. (desk-core gives them for a portrait sheet.)
 */
function upright(c: Pt[]): <U>(xs: U[]) => U[] {
  let best = 0;
  let bestDx = -Infinity;
  for (let k = 0; k < 4; k++) {
    const [a, b] = [c[k], c[(k + 1) % 4]];
    const dx = (b[0] - a[0]) / (side(a, b) || 1);
    if (dx > bestDx) [best, bestDx] = [k, dx];
  }
  return <U>(xs: U[]) => xs.map((_, i) => xs[(i + best) % 4]);
}

/** Landscape when the sheet's top and bottom edges are longer than its sides (as photographed). */
function orientationOf(c: Pt[]): Orientation {
  const across = side(c[0], c[1]) + side(c[3], c[2]);
  const down = side(c[1], c[2]) + side(c[0], c[3]);
  return across > down * 1.05 ? 'landscape' : 'portrait';
}

async function photoFrom(bytes: Uint8Array, name: string): Promise<Photo> {
  return loadPhoto(new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' }));
}

export async function loadDesk() {
  const id = getSettings().deskId;
  if (!id) return;
  try {
    const json = await platform.store.read(`desks/${id}.json`);
    const bytes = await platform.store.readBin(`desks/${id}.jpg`);
    if (!json || !bytes) return;
    const desk = JSON.parse(json) as SavedDesk;
    const photo = await photoFrom(bytes, `${desk.name}.jpg`);
    set({ desk, photo });
    const glare = await glareOf(photo, desk.corners).catch(() => null);
    set({ glare });
    loaded.set(id, { desk, photo, glare });
    await remember(desk);
  } catch (err) {
    console.error(err);
  }
}

export interface Added {
  desk: SavedDesk;
  /** What the program decided, to be told. */
  notes: string[];
}

export interface Looked {
  photo: Photo;
  a: Analysis;
}

/** What the picture is: a sheet lying somewhere (a desk), or the frame filled by a page (a scan, a screenshot). */
export async function look(bytes: Uint8Array, fileName: string): Promise<Looked> {
  set({ busy: 'Смотрю на картинку…' });
  try {
    const photo = await loadPhoto(new File([new Uint8Array(bytes)], fileName));
    return { photo, a: await analyse(photo) };
  } finally {
    set({ busy: null });
  }
}

/** A new desk from a photo file: find the sheet, measure the photo, keep both. */
export async function addDesk(bytes: Uint8Array, fileName: string, looked?: Looked, main = true): Promise<Added> {
  set({ busy: 'Смотрю на фото…' });
  try {
    const photo = looked?.photo ?? (await loadPhoto(new File([new Uint8Array(bytes)], fileName)));
    const a = looked?.a ?? (await analyse(photo));
    if (!a.found) throw new Error('На фото не нашёлся лист бумаги');
    // Sides go with their corners: side k runs from corner k to corner k + 1.
    const found = a.curved?.corners ?? a.found.corners;
    const turn = upright(found);
    const corners = turn(found);
    const bows = a.curved && a.curved.max > 1.5 ? turn(a.curved.bows) : null;
    const measure = a.measure && { ...a.measure, sides: turn(a.measure.sides) };
    const desk: SavedDesk = {
      format: 'handbook2-desk',
      id: crypto.randomUUID(),
      name: photo.name,
      width: photo.width,
      height: photo.height,
      corners,
      bows,
      orientation: orientationOf(corners),
      measure,
      scan: a.found.scan,
      createdAt: Date.now(),
    };
    // The working copy goes to disk as JPEG (phones' originals are far bigger than needed).
    const c = new OffscreenCanvas(photo.width, photo.height);
    c.getContext('2d')!.drawImage(photo.bitmap, 0, 0);
    const jpg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
    await platform.store.writeBin(`desks/${desk.id}.jpg`, jpg);
    await platform.store.write(`desks/${desk.id}.json`, JSON.stringify(desk));
    await platform.store.writeBin(`desks/${desk.id}.thumb.jpg`, await thumbOf(photo));
    loaded.set(desk.id, { desk, photo, glare: a.specular });
    await remember(desk);
    if (main) {
      setSettings({ deskId: desk.id });
      set({ desk, photo, glare: a.specular });
    } else set({ tick: state.tick + 1 });
    const notes = [desk.orientation === 'landscape' ? 'Альбомный лист — по фото' : 'Книжный лист — по фото'];
    if (desk.scan) notes.push('Похоже на скан: лист во весь кадр');
    if (desk.bows) notes.push('Лист изогнут — учтено');
    return { desk, notes };
  } finally {
    set({ busy: null });
  }
}

/**
 * The sheet lying in the photo, straightened onto a flat page (PNG): its
 * light evened out, as a scanner app would give it. The top is the edge that
 * runs most nearly left-to-right in the photo.
 */
export async function straighten(looked: Looked): Promise<Uint8Array> {
  const found = looked.a.curved?.corners ?? looked.a.found!.corners;
  const c = upright(found)(found);
  const [w0, w1, h0, h1] = [side(c[0], c[1]), side(c[3], c[2]), side(c[0], c[3]), side(c[1], c[2])];
  const k = Math.min(1, 3000 / Math.max(w0, w1, h0, h1));
  const W = Math.round(((w0 + w1) / 2) * k);
  const H = Math.round(((h0 + h1) / 2) * k);
  const ph = looked.photo;
  const src = new OffscreenCanvas(ph.width, ph.height).getContext('2d', { willReadFrequently: true })!;
  src.drawImage(ph.bitmap, 0, 0);
  const sd = src.getImageData(0, 0, ph.width, ph.height).data;
  const h = homography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    c,
  );
  const out = new ImageData(W, H);
  const od = out.data;
  for (let y = 0; y < H; y++) {
    // A hair inside the edges: the desk must not show along them.
    const v = 0.006 + ((y + 0.5) / H) * 0.988;
    for (let x = 0; x < W; x++) {
      const u = 0.006 + ((x + 0.5) / W) * 0.988;
      const q = h[6] * u + h[7] * v + h[8];
      const px = Math.min(ph.width - 1, Math.max(0, Math.round((h[0] * u + h[1] * v + h[2]) / q)));
      const py = Math.min(ph.height - 1, Math.max(0, Math.round((h[3] * u + h[4] * v + h[5]) / q)));
      const si = (py * ph.width + px) * 4;
      const oi = (y * W + x) * 4;
      od[oi] = sd[si];
      od[oi + 1] = sd[si + 1];
      od[oi + 2] = sd[si + 2];
      od[oi + 3] = 255;
    }
  }
  // The light evened out: each pixel against the paper around it (a blurred, brightest-leaning copy).
  const small = new OffscreenCanvas(48, Math.max(8, Math.round((48 * H) / W)));
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  const flat = new OffscreenCanvas(W, H);
  const fctx = flat.getContext('2d', { willReadFrequently: true })!;
  fctx.putImageData(out, 0, 0);
  sctx.filter = 'blur(2px)';
  sctx.drawImage(flat, 0, 0, small.width, small.height);
  const bgc = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  bgc.imageSmoothingQuality = 'high';
  bgc.drawImage(small, 0, 0, W, H);
  const bg = bgc.getImageData(0, 0, W, H).data;
  for (let i = 0; i < od.length; i += 4) {
    for (let ch = 0; ch < 3; ch++) od[i + ch] = Math.min(255, Math.round((od[i + ch] / Math.max(40, bg[i + ch] * 1.04)) * 255));
  }
  fctx.putImageData(out, 0, 0);
  return new Uint8Array(await (await flat.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** The sheet's corners set by hand (photo px): the edges go straight between them. */
export async function setCorners(corners: Pt[], id = state.desk?.id) {
  const d = id === state.desk?.id ? state.desk : loaded.get(id ?? '')?.desk;
  if (!d) return;
  const desk: SavedDesk = { ...d, corners, bows: null, orientation: orientationOf(corners) };
  const l = loaded.get(desk.id);
  if (l) loaded.set(desk.id, { ...l, desk });
  if (desk.id === state.desk?.id) set({ desk });
  else set({ tick: state.tick + 1 });
  await platform.store.write(`desks/${desk.id}.json`, JSON.stringify(desk));
}

/** Puts the desk away (its files stay; another photo makes a new one). */
export function clearDesk() {
  setSettings({ deskId: null });
  set({ desk: null, photo: null, glare: null });
}

// ---------------------------------------------------------------- gallery

/** A desk the person has had: kept in the gallery (its files are never deleted). */
export interface DeskEntry {
  id: string;
  name: string;
  createdAt: number;
  /** Taken out of the gallery (its files stay next to the program). */
  hidden?: boolean;
}
const INDEX = 'desks/index.json';

export interface LoadedDesk {
  desk: SavedDesk;
  photo: Photo;
  glare: Specular | null;
}
const loaded = new Map<string, LoadedDesk>();

async function readIndex(): Promise<DeskEntry[]> {
  try {
    return JSON.parse((await platform.store.read(INDEX)) ?? '[]') as DeskEntry[];
  } catch {
    return [];
  }
}

async function remember(desk: SavedDesk) {
  const list = await readIndex();
  if (list.some((e) => e.id === desk.id)) return;
  list.push({ id: desk.id, name: desk.name, createdAt: desk.createdAt });
  await platform.store.write(INDEX, JSON.stringify(list));
  set({ tick: state.tick + 1 });
}

/** The desks of the gallery, newest first. */
export async function deskList(): Promise<DeskEntry[]> {
  return (await readIndex()).filter((e) => !e.hidden).sort((a, b) => b.createdAt - a.createdAt);
}

/** A small picture of the desk for the gallery (JPEG bytes). */
async function thumbOf(photo: Photo): Promise<Uint8Array> {
  const k = 360 / Math.max(photo.width, photo.height);
  const c = new OffscreenCanvas(Math.round(photo.width * k), Math.round(photo.height * k));
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(photo.bitmap, 0, 0, c.width, c.height);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
}

const thumbs = new Map<string, string>();
/** The gallery's picture of a desk (an object URL), made from the photo when missing. */
export async function deskThumb(id: string): Promise<string | null> {
  if (thumbs.has(id)) return thumbs.get(id)!;
  let bytes = await platform.store.readBin(`desks/${id}.thumb.jpg`);
  if (!bytes) {
    const d = await deskById(id);
    if (!d) return null;
    bytes = await thumbOf(d.photo);
    await platform.store.writeBin(`desks/${id}.thumb.jpg`, bytes);
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
  thumbs.set(id, url);
  return url;
}

/** A desk with its photo (the current one, or read from disk; a few are kept). */
export async function deskById(id: string): Promise<LoadedDesk | null> {
  if (id === state.desk?.id && state.photo) return { desk: state.desk, photo: state.photo, glare: state.glare };
  const have = loaded.get(id);
  if (have) return have;
  const json = await platform.store.read(`desks/${id}.json`);
  const bytes = await platform.store.readBin(`desks/${id}.jpg`);
  if (!json || !bytes) return null;
  const desk = JSON.parse(json) as SavedDesk;
  const photo = await photoFrom(bytes, `${desk.name}.jpg`);
  const glare = await glareOf(photo, desk.corners).catch(() => null);
  const l = { desk, photo, glare };
  loaded.set(id, l);
  // Not too many photos in memory: the oldest others go.
  for (const k of loaded.keys()) {
    if (loaded.size <= 5) break;
    if (k !== state.desk?.id && k !== id) {
      loaded.get(k)!.photo.bitmap.close();
      loaded.delete(k);
    }
  }
  return l;
}

/** Makes a desk of the gallery the documents' desk. */
export async function chooseDesk(id: string) {
  setSettings({ deskId: id });
  await loadDesk();
}

/** Takes a desk out of the gallery; its files stay. */
export async function hideDesk(id: string) {
  const list = await readIndex();
  await platform.store.write(INDEX, JSON.stringify(list.map((e) => (e.id === id ? { ...e, hidden: true } : e))));
  if (state.desk?.id === id) clearDesk();
  set({ tick: state.tick + 1 });
}

// ------------------------------------------------------ a sheet's own desk

/** The desk a sheet of a document lies on: its own, or the documents' one. */
export function sheetDeskId(doc: string, page: number): string | null {
  return getSettings().sheetDesks[doc]?.[page] ?? state.desk?.id ?? null;
}

/** Whether a sheet has a desk of its own. */
export const hasOwnDesk = (doc: string, page: number) => !!getSettings().sheetDesks[doc]?.[page];

/** Gives a sheet a desk of its own (null: back to the documents' desk). */
export function setSheetDesk(doc: string, page: number, id: string | null) {
  const all = { ...getSettings().sheetDesks };
  const mine = { ...(all[doc] ?? {}) };
  if (id) mine[page] = id;
  else delete mine[page];
  all[doc] = mine;
  setSettings({ sheetDesks: all });
  set({ tick: state.tick + 1 });
}
