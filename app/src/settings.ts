// Small things the program remembers: theme, pen, zoom, the last document.
import { useSyncExternalStore } from 'react';
import { platform } from './platform';
import { DEFAULT_LOOK_CHOICE, type DeskLookChoice } from './desk/look';
import { DEFAULT_REALISM, type Realism } from './hand/realism';
import { setTexRules } from './sketch/tex';

export type Theme = 'system' | 'light' | 'dark';

/** The sheet of the documents: its paper and the size of the letters. */
export interface PageChoice {
  ruling: 'lines' | 'grid' | 'none';
  size: 'small' | 'normal' | 'large';
}
export const DEFAULT_PAGE: PageChoice = { ruling: 'lines', size: 'normal' };
export interface Settings {
  theme: Theme;
  ink: string;
  zoom: number | null;
  lastDoc: string | null;
  deskId: string | null;
  /** How worn the sheet on the desk looks (the program's state unless chosen). */
  deskLook: DeskLookChoice;
  page: PageChoice;
  /** What the neural net is told about the student (kept between tasks). */
  ask: { variant: string; name: string };
  /** A real hand and a real pen: tiring, other pens, crossings out. */
  realism: Realism;
  /** Sheets lying on a desk of their own: document → sheet → desk. */
  sheetDesks: Record<string, Record<number, string>>;
  /** Each sheet on the desk as a shot of its own (another angle, light, phone). */
  shots: boolean;
  /** What the teacher wants written: arrows over vectors, × in the cross product, «Ответ:», decimal comma. */
  rules: TeacherRules;
  /** The work's header: who, what, which variant. */
  header: WorkHeader;
}
export interface TeacherRules {
  vectors: boolean;
  cross: boolean;
  answer: boolean;
  comma: boolean;
}
export const DEFAULT_RULES: TeacherRules = { vectors: true, cross: true, answer: false, comma: false };
export interface WorkHeader {
  subject: string;
  work: string;
  variant: string;
  name: string;
  group: string;
  teacher: string;
  lang: 'uk' | 'ru';
  /** How the files given in are named: {фамилия} {работа} {предмет} {вариант} {группа}. */
  files: string;
}
export const DEFAULT_HEADER: WorkHeader = { subject: '', work: '', variant: '', name: '', group: '', teacher: '', lang: 'uk', files: '{фамилия}_{работа}_{предмет}_в{вариант}' };
const DEFAULTS: Settings = { theme: 'system', ink: '#1d3a8f', zoom: null, lastDoc: null, deskId: null, deskLook: DEFAULT_LOOK_CHOICE, page: DEFAULT_PAGE, ask: { variant: '', name: '' }, realism: DEFAULT_REALISM, sheetDesks: {}, shots: true, rules: DEFAULT_RULES, header: DEFAULT_HEADER };
const FILE = 'settings.json';

let state: Settings = DEFAULTS;
const ls = new Set<() => void>();
let timer: number | undefined;

export const getSettings = () => state;
export const useSettings = () =>
  useSyncExternalStore(
    (l) => (ls.add(l), () => ls.delete(l)),
    () => state,
  );

export const subscribeSettings = (l: () => void) => (ls.add(l), () => void ls.delete(l));

export function setSettings(patch: Partial<Settings>) {
  state = { ...state, ...patch };
  setTexRules(state.rules);
  ls.forEach((l) => l());
  clearTimeout(timer);
  timer = window.setTimeout(() => void platform.store.write(FILE, JSON.stringify(state)), 400);
}

export async function loadSettings() {
  try {
    const t = await platform.store.read(FILE);
    if (t) {
      const saved = JSON.parse(t) as Partial<Settings>;
      state = { ...DEFAULTS, ...saved, rules: { ...DEFAULT_RULES, ...saved.rules }, header: { ...DEFAULT_HEADER, ...saved.header } };
    }
  } catch {
    /* defaults */
  }
  setTexRules(state.rules);
  ls.forEach((l) => l());
}

export type PenKind = 'ballpoint' | 'gel' | 'pencil';
export const PENS: { name: string; color: string; kind: PenKind }[] = [
  { name: 'Синяя шариковая', color: '#1d3a8f', kind: 'ballpoint' },
  { name: 'Чёрная гелевая', color: '#1b1b1f', kind: 'gel' },
  { name: 'Фиолетовая', color: '#4b2a8c', kind: 'ballpoint' },
  { name: 'Карандаш', color: '#55565b', kind: 'pencil' },
];
export const penKindOf = (color: string): PenKind => PENS.find((p) => p.color === color)?.kind ?? 'ballpoint';
