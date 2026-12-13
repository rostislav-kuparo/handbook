// Documents are ordinary files: «Документы\Handbook\<название>.handbook».
import { useSyncExternalStore } from 'react';
import { platform, type DocEntry } from '../platform';
import type { Para } from './importing';
import { keepVersion } from './history';

export interface DocFile {
  format: 'handbook2-document';
  version: 1;
  content: unknown;
  createdAt: number;
  updatedAt: number;
  /** What an imported old document was, whole. */
  legacy?: unknown;
}

interface State {
  entries: DocEntry[];
  current: string | null;
  doc: DocFile | null;
}
let state: State = { entries: [], current: null, doc: null };
const ls = new Set<() => void>();
function set(p: Partial<State>) {
  state = { ...state, ...p };
  ls.forEach((l) => l());
}
export const getDocs = () => state;
export const useDocs = () =>
  useSyncExternalStore(
    (l) => (ls.add(l), () => ls.delete(l)),
    () => state,
  );

export const titleOf = (file: string) => file.replace(/\.handbook$/i, '');
const clean = (title: string) =>
  title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Без названия';

function freeName(title: string): string {
  const taken = new Set(state.entries.map((e) => e.file.toLowerCase()));
  const base = clean(title);
  for (let i = 1; ; i++) {
    const file = `${i === 1 ? base : `${base} ${i}`}.handbook`;
    if (!taken.has(file.toLowerCase())) return file;
  }
}

export async function refreshDocs() {
  const entries = await platform.docs.list();
  entries.sort((a, b) => b.mtime - a.mtime);
  set({ entries });
}

export const paragraphsToContent = (paragraphs: Para[], blank?: unknown) => ({
  type: 'doc',
  content: [
    // An old document's task: its first sheet.
    ...(blank ? [{ type: 'blank', attrs: blank }] : []),
    ...(paragraphs.length ? paragraphs : ['']).map((t) =>
      typeof t !== 'string'
        ? 'sketch' in t
          ? { type: 'sketch', attrs: t.sketch }
          : { type: 'paragraph', attrs: { breakBefore: true }, ...(t.text ? { content: [{ type: 'text', text: t.text }] } : {}) }
        : t
          ? { type: 'paragraph', content: [{ type: 'text', text: t }] }
          : { type: 'paragraph' },
    ),
  ],
});

export async function openDoc(file: string) {
  await flushSave();
  const doc = JSON.parse(await platform.docs.read(file)) as DocFile;
  set({ current: file, doc });
  // The document as it was opened: a version to go back to, before today's changes.
  void keepVersion(doc).catch(() => {});
}

export async function createDoc(title: string, paragraphs: Para[] = [], legacy?: unknown, blank?: unknown): Promise<string> {
  const file = freeName(title);
  const now = Date.now();
  const doc: DocFile = { format: 'handbook2-document', version: 1, content: paragraphsToContent(paragraphs, blank), createdAt: now, updatedAt: now, legacy };
  await platform.docs.write(file, JSON.stringify(doc));
  await refreshDocs();
  return file;
}

/** A document file from elsewhere (a copy of a Handbook 2 document). */
export async function addDocFile(title: string, text: string): Promise<string> {
  const file = freeName(title);
  await platform.docs.write(file, text);
  await refreshDocs();
  return file;
}

let pending: { file: string; doc: DocFile } | null = null;
let timer: number | undefined;

export function saveContent(file: string, content: unknown) {
  if (state.current !== file || !state.doc) return;
  const doc = { ...state.doc, content, updatedAt: Date.now() };
  state = { ...state, doc }; // no re-render: the editor already shows it
  pending = { file, doc };
  clearTimeout(timer);
  timer = window.setTimeout(() => void flushSave(), 700);
}

export async function flushSave() {
  clearTimeout(timer);
  const p = pending;
  pending = null;
  if (p) {
    await platform.docs.write(p.file, JSON.stringify(p.doc));
    // A copy now and then, to go back to.
    void keepVersion(p.doc).catch(() => {});
  }
}

export async function renameDoc(file: string, title: string): Promise<string> {
  await flushSave();
  const to = `${clean(title)}.handbook`;
  if (to === file) return file;
  await platform.docs.rename(file, to);
  if (state.current === file) set({ current: to });
  await refreshDocs();
  return to;
}

export async function trashDoc(file: string) {
  await flushSave();
  await platform.docs.trash(file);
  if (state.current === file) set({ current: null, doc: null });
  await refreshDocs();
}
