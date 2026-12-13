// How worn the sheet on the desk looks: three states the program picks from
// (a sheet with a task came out of a printer; a clean one is new), and the
// separate settings under «Вручную» on top of the state.
import type { Pt } from './homography';
import type { Photo } from './photo';
import { homography } from './homography';
import { DEFAULT_WEAR, wearOf, type WearSettings } from './wear';

export type SheetState = 'new' | 'printed' | 'worn';

export const STATES: { id: SheetState; name: string }[] = [
  { id: 'new', name: 'Новый' },
  { id: 'printed', name: 'После принтера' },
  { id: 'worn', name: 'Потрёпанный' },
];

/** What the program and the person chose: a state (null: the program's), and the settings changed by hand. */
export interface DeskLookChoice {
  state: SheetState | null;
  manual: Partial<WearSettings>;
}

export const DEFAULT_LOOK_CHOICE: DeskLookChoice = { state: null, manual: {} };

const PRESET: Record<SheetState, Partial<WearSettings>> = {
  new: { on: false, folds: 0, sharp: false, printer: 'new' },
  printed: { on: true, smudge: 0.5, erasers: 0, holes: true, depth: 0.8, folds: 0.5, sharp: false, printer: 'usual' },
  worn: { on: true, smudge: 2, size: 1.4, erasers: 2, holes: true, depth: 1.5, folds: 2, sharp: true, printer: 'tired' },
};

/** The state the program picks: a sheet with a task came out of a printer, a clean one is new. */
export const autoState = (hasTask: boolean): SheetState => (hasTask ? 'printed' : 'new');

/** The settings the desk draws with. */
export function wearFor(choice: DeskLookChoice, hasTask: boolean): { state: SheetState; wear: WearSettings } {
  const state = choice.state ?? autoState(hasTask);
  return { state, wear: wearOf({ ...DEFAULT_WEAR, ...PRESET[state], ...choice.manual }) };
}

/**
 * Where the light comes from on the photographed sheet (its uv, y down): the
 * way the paper gets brighter; null when it is lit evenly.
 */
export function lightFrom(photo: Photo, corners: Pt[]): { x: number; y: number } | null {
  const n = 16;
  const side = 256;
  const k = side / Math.max(photo.width, photo.height);
  const cw = Math.max(1, Math.round(photo.width * k));
  const ch = Math.max(1, Math.round(photo.height * k));
  const ctx = new OffscreenCanvas(cw, ch).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(photo.bitmap, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch).data;
  const h = homography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    corners,
  );
  let gx = 0;
  let gy = 0;
  let mean = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const [u, v] = [(i + 0.5) / n, (j + 0.5) / n];
      const w = h[6] * u + h[7] * v + h[8];
      const x = Math.min(cw - 1, Math.max(0, Math.round(((h[0] * u + h[1] * v + h[2]) / w) * k)));
      const y = Math.min(ch - 1, Math.max(0, Math.round(((h[3] * u + h[4] * v + h[5]) / w) * k)));
      const p = (y * cw + x) * 4;
      const b = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
      gx += b * (u - 0.5);
      gy += b * (v - 0.5);
      mean += b;
    }
  }
  mean /= n * n;
  const kk = 12 / (n * n);
  gx *= kk;
  gy *= kk;
  if (Math.hypot(gx, gy) < 0.03 * Math.max(mean, 1)) return null;
  return { x: gx, y: gy };
}
