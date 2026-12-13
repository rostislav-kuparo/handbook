// The person's handwriting: raw written lines (kept forever), the letters cut
// from them, letters brought from the old version, and the live font built
// from all of it. Saved to hand.json next to the program.
import { useSyncExternalStore } from 'react';
import { engine } from '../engine/client';
import { platform } from '../platform';
import { CUT_VERSION, toSamples } from './cut';
import { styleFor, type Sample, type WrittenLine } from './types';

export const FONT_FAMILY = 'HandbookHand';
export const FALLBACK_FONTS = '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive';
export const HAND_FONT = `"${FONT_FAMILY}", ${FALLBACK_FONTS}`;
const FILE = 'hand.json';
const PASSES = 5;

interface Saved {
  format: 'handbook2-hand';
  version: 1;
  lines: WrittenLine[];
  cut: Sample[];
  imported: Sample[];
  neatness: number;
  cutVersion?: number;
}

export interface HandState {
  loaded: boolean;
  lines: WrittenLine[];
  cut: Sample[];
  imported: Sample[];
  neatness: number;
  /** Every character the font has (written, cut or derived by the core). */
  chars: Set<string>;
  /** Characters with letters of their own (others fall back or are derived). */
  written: Set<string>;
  fontVersion: number;
  cutting: boolean;
  building: boolean;
  error: string | null;
}

let state: HandState = {
  loaded: false,
  lines: [],
  cut: [],
  imported: [],
  neatness: 1,
  chars: new Set(),
  written: new Set(),
  fontVersion: 0,
  cutting: false,
  building: false,
  error: null,
};
const listeners = new Set<() => void>();
function set(patch: Partial<HandState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const getHand = () => state;
export const subscribeHand = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export const useHand = () => useSyncExternalStore(subscribeHand, getHand);

export const hasHand = () => state.cut.length + state.imported.length > 0;
const allSamples = () => [...state.imported, ...state.cut];

async function save() {
  const data: Saved = { format: 'handbook2-hand', version: 1, lines: state.lines, cut: state.cut, imported: state.imported, neatness: state.neatness, cutVersion: CUT_VERSION };
  await platform.store.write(FILE, JSON.stringify(data));
}

let installed: FontFace | null = null;
let building: Promise<void> | null = null;
let again = false;

/** Builds the font from the current letters and installs it (one build at a time, the last change wins). */
export async function rebuild(): Promise<void> {
  if (building) {
    again = true;
    return building;
  }
  building = (async () => {
    set({ building: true });
    try {
      do {
        again = false;
        const samples = allSamples();
        await engine.load(styleFor(state.neatness), samples);
        if (samples.length === 0) break;
        const bytes = await engine.buildFont();
        const info = await engine.info();
        const face = new FontFace(FONT_FAMILY, bytes.slice().buffer, { display: 'block' });
        await face.load();
        document.fonts.add(face);
        if (installed) document.fonts.delete(installed);
        installed = face;
        const written = new Set(samples.map((s) => s.char));
        set({
          written,
          chars: new Set([...written, ...info.derived.map((d) => d.key)]),
          fontVersion: state.fontVersion + 1,
          error: null,
        });
      } while (again);
    } catch (err) {
      console.error(err);
      set({ error: String(err) });
    } finally {
      building = null;
      set({ building: false });
    }
  })();
  return building;
}

export async function loadHand() {
  let stale = false;
  try {
    const text = await platform.store.read(FILE);
    if (text) {
      const d = JSON.parse(text) as Saved;
      set({ lines: d.lines ?? [], cut: d.cut ?? [], imported: d.imported ?? [], neatness: d.neatness ?? 1 });
      stale = (d.lines?.length ?? 0) > 0 && d.cutVersion !== CUT_VERSION;
    }
  } catch (err) {
    set({ error: `Почерк не прочитался: ${String(err)}` });
  }
  set({ loaded: true });
  if (!hasHand()) return;
  // Cutting got better since these lines were cut: the same lines, cut anew (meanwhile the old letters write).
  if (stale) void rebuild().then(recut).then(save).then(rebuild);
  else void rebuild();
}

/** Cuts every written line again (the letters of one line are learned from all the others too). */
async function recut() {
  set({ cutting: true });
  try {
    const aligned = await engine.align(state.lines, PASSES);
    set({ cut: toSamples(state.lines, aligned) });
  } finally {
    set({ cutting: false });
  }
}

export async function addLines(lines: WrittenLine[]) {
  set({ lines: [...state.lines, ...lines] });
  await save();
  await recut();
  await save();
  await rebuild();
}

/** Letters from the old Handbook (its «Сохранить почерк» or backup file). */
export async function importSamples(samples: Sample[]) {
  const known = new Set(state.imported.map((s) => s.id));
  set({ imported: [...state.imported, ...onBaseline(samples.filter((s) => !known.has(s.id)))] });
  await save();
  await rebuild();
}

export async function setNeatness(n: number) {
  set({ neatness: n });
  await save();
  await rebuild();
}

/** Starts the handwriting over; the old one is kept in a dated file, never deleted. */
export async function resetHand() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  await platform.store.write(`hand-${stamp}.json`, (await platform.store.read(FILE)) ?? '{}');
  set({ lines: [], cut: [], imported: [], chars: new Set(), written: new Set() });
  await save();
}

/** Letters written in the old version sit where the person put them in its cell; stand them on the baseline. */
function onBaseline(samples: Sample[]): Sample[] {
  const flat = 'аевгикмнопстхчшьыэяcaeimnorsuvwxz';
  const bottoms = samples
    .filter((s) => flat.includes(s.char))
    .map((s) => Math.min(...s.strokes.flat().map((p) => p.y)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (bottoms.length < 10) return samples;
  const dy = -bottoms[bottoms.length >> 1];
  if (Math.abs(dy) < 8) return samples;
  const sh = <T extends { y: number }>(p: T): T => ({ ...p, y: p.y + dy });
  return samples.map((s) => ({ ...s, strokes: s.strokes.map((st) => st.map(sh)), entry: s.entry && sh(s.entry), exit: s.exit && sh(s.exit) }));
}
