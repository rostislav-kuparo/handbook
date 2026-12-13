// Versions of a document: a copy kept now and then while it is written (at
// most every 10 minutes, the last 60), to go back to. They lie beside the
// program's data, by the document's birth time (a renamed document keeps them).
import { platform } from '../platform';
import type { DocFile } from './docs';

export interface Version {
  at: number;
  slot: number;
  /** The first words, to know it by. */
  words: string;
  /** Paragraphs, to see how much there was. */
  lines: number;
}
interface Index {
  next: number;
  versions: Version[];
}

const EVERY = 10 * 60 * 1000;
const KEEP = 60;
const dir = (doc: Pick<DocFile, 'createdAt'>) => `history/${doc.createdAt}`;

async function indexOf(doc: Pick<DocFile, 'createdAt'>): Promise<Index> {
  try {
    const t = await platform.store.read(`${dir(doc)}/index.json`);
    if (t) return JSON.parse(t) as Index;
  } catch {
    /* a broken index: start afresh (the copies stay) */
  }
  return { next: 0, versions: [] };
}

/** The text of a document's content, line by line. */
export function linesOf(content: unknown): string[] {
  const out: string[] = [];
  const walk = (n: { type?: string; text?: string; content?: unknown[] }) => {
    if (n.type === 'paragraph') out.push((n.content ?? []).map((c) => (c as { text?: string }).text ?? '').join(''));
    else if (n.type === 'sketch') out.push('[чертёж]');
    else if (n.type === 'blank') out.push('[бланк]');
    else for (const c of n.content ?? []) walk(c as typeof n);
  };
  walk(content as { content?: unknown[] });
  return out;
}

/** Keeps a copy of the document, when the last one is old enough (or always, `force`). */
export async function keepVersion(doc: DocFile, force = false) {
  const idx = await indexOf(doc);
  const last = idx.versions[idx.versions.length - 1];
  if (!force && last && doc.updatedAt - last.at < EVERY) return;
  const text = JSON.stringify(doc.content);
  // The same as the last copy: nothing to keep.
  if (last && (await platform.store.read(`${dir(doc)}/${last.slot}.json`)) === text) return;
  const slot = idx.next % KEEP;
  await platform.store.write(`${dir(doc)}/${slot}.json`, text);
  const lines = linesOf(doc.content);
  const words = lines.filter((l) => l.trim()).join(' ').slice(0, 90);
  const versions = [...idx.versions.filter((v) => v.slot !== slot), { at: doc.updatedAt, slot, words, lines: lines.length }];
  await platform.store.write(`${dir(doc)}/index.json`, JSON.stringify({ next: idx.next + 1, versions }));
}

export async function versionsOf(doc: DocFile): Promise<Version[]> {
  return [...(await indexOf(doc)).versions].sort((a, b) => b.at - a.at);
}

export async function versionContent(doc: DocFile, v: Version): Promise<unknown> {
  const t = await platform.store.read(`${dir(doc)}/${v.slot}.json`);
  if (!t) throw new Error('Эта версия не нашлась');
  return JSON.parse(t);
}
