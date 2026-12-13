// One way in for everything: dropped, pasted or opened files. The program
// looks at what a file is and does what was most likely meant.
import type { Sample } from '../hand/types';
import { blankRect, isLandscape, type BlankAttrs } from './blank';
import { convertMathInText } from '../sketch/tex';

/** A drawing carried over whole: its commands, its own pen, its name, what a neural net said of it. */
export interface OldSketch {
  sketch: { code: string; pen: unknown; title: string; ai: unknown };
}
/** A line of text, or a drawing. */
/** A line that starts a sheet of its own (a page break of the old version). */
export interface BreakPara {
  text: string;
  breakBefore: true;
}
export type Para = string | OldSketch | BreakPara;

export interface NewDoc {
  title: string;
  paragraphs: Para[];
  /** The file as it came, kept whole inside the document (nothing is lost in conversion). */
  legacy?: unknown;
  /** The task the old document was written on (its first sheet here). */
  blank?: BlankAttrs;
}

/** A desk photo from an old backup: the picture (data URL) and the sheet's corners as they were set there. */
export interface OldDeskPhoto {
  name: string;
  photo: string;
  corners: [number, number][] | null;
  updatedAt: number;
}

export type Incoming =
  | { kind: 'hand'; samples: Sample[] }
  | { kind: 'docs'; docs: NewDoc[]; samples: Sample[]; desks?: OldDeskPhoto[] }
  | { kind: 'doc2'; text: string; title: string };

/** An old task and where its picture lay on the old sheet (mm). */
interface OldBlank {
  attrs: BlankAttrs;
  /** The picture on the old sheet, mm: from 0.8.1 it filled its paper, before it lay on the format's sheet shrunk «по листу». */
  from: { x: number; y: number; w: number; h: number };
}

/** A printer leaves about this much of the paper's edge unprinted, mm (as the old version took it). */
const OLD_PRINTER_MARGIN = 4.2;

/** The old version's paper for a blank: its format the way it lay, made to the picture's proportions. */
function oldPaper(px: [number, number], format: unknown, landscape: unknown): [number, number] {
  const [fw, fh] = format === 'a5' ? [148, 210] : [210, 297];
  const [w, h] = (typeof landscape === 'boolean' ? landscape : px[0] > px[1]) ? [fh, fw] : [fw, fh];
  const aspect = px[0] / px[1];
  if (Math.abs(aspect / (w / h) - 1) < 0.015) return [w, h];
  const long = Math.max(w, h);
  return aspect >= 1 ? [long, long / aspect] : [long * aspect, long];
}

/** The old backup's blanks by id, as tasks of this version. */
function blanksOf(list: unknown): Map<string, OldBlank> {
  const out = new Map<string, OldBlank>();
  for (const raw of Array.isArray(list) ? list : []) {
    const b = raw as { id?: unknown; name?: unknown; image?: unknown; px?: unknown; white?: unknown; format?: unknown; landscape?: unknown; version?: unknown; print?: unknown; marks?: unknown };
    if (typeof b?.id !== 'string' || typeof b.image !== 'string' || !b.image.startsWith('data:image/') || !Array.isArray(b.px)) continue;
    const attrs = {
      src: b.image,
      name: String(b.name ?? 'Бланк'),
      w: Number(b.px[0]) || 1,
      h: Number(b.px[1]) || 1,
      white: Math.min(255, Math.max(120, Number(b.white) || 245)),
    };
    // The points the old version showed the neural net (moved by hand, maybe): kept as the person's.
    const marks = Array.isArray(b.marks)
      ? (b.marks as { u?: unknown; v?: unknown; kind?: unknown }[]).filter((m) => Number.isFinite(m?.u) && Number.isFinite(m?.v) && typeof m.kind === 'string')
      : null;
    const withMarks = marks?.length ? { ...attrs, marks: marks as BlankAttrs['marks'], marksBy: 'hand' as const } : attrs;
    let from: OldBlank['from'];
    if (Number(b.version) >= 2) {
      const [w, h] = oldPaper([attrs.w, attrs.h], b.format, b.landscape);
      from = { x: 0, y: 0, w, h };
    } else {
      // Before 0.8.1: the format's sheet, the picture centred on it, shrunk into the printable area when «по листу».
      const [fw, fh] = b.format === 'a5' ? [148, 210] : [210, 297];
      const [W, H] = (typeof b.landscape === 'boolean' ? b.landscape : attrs.w > attrs.h) ? [fh, fw] : [fw, fh];
      const m = b.print === 'fit' || b.print === undefined ? 2 * OLD_PRINTER_MARGIN : 0;
      const k = Math.min((W - m) / attrs.w, (H - m) / attrs.h);
      from = { x: (W - attrs.w * k) / 2, y: (H - attrs.h * k) / 2, w: attrs.w * k, h: attrs.h * k };
    }
    out.set(b.id, { attrs: withMarks, from });
  }
  return out;
}

const isPt = (p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** «Мои столы» of an old backup: every photo of every desk (from 0.5.5 a desk could have several). */
function desksOf(list: unknown): OldDeskPhoto[] {
  const out: OldDeskPhoto[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const d = raw as { name?: unknown; photo?: unknown; corners?: unknown; photos?: unknown; updatedAt?: unknown; createdAt?: unknown };
    const photos = Array.isArray(d?.photos) ? (d.photos as { photo?: unknown; corners?: unknown; name?: unknown }[]) : [d];
    photos.forEach((ph, i) => {
      if (!ph || typeof ph.photo !== 'string' || !ph.photo.startsWith('data:image/')) return;
      const corners = Array.isArray(ph.corners) && ph.corners.length === 4 && ph.corners.every(isPt) ? (ph.corners as [number, number][]) : null;
      const name = String(d.name ?? ph.name ?? 'Стол');
      // The first photo keeps the desk's time; the others just before it (the first stays the newest).
      out.push({ name: photos.length > 1 ? `${name} · ${i + 1}` : name, photo: ph.photo, corners, updatedAt: (Number(d.updatedAt ?? d.createdAt) || 0) - i });
    });
  }
  return out;
}

function samplesOf(data: { samples?: unknown }): Sample[] {
  const list = Array.isArray(data.samples) ? (data.samples as Sample[]) : [];
  return list.filter((s) => s && typeof s.char === 'string' && Array.isArray(s.strokes) && s.strokes.length > 0);
}

/** Letters from a handwriting file of the old Handbook (or its full backup). */
export function readHandFile(text: string): Sample[] {
  let data: { format?: string; samples?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Файл не читается: это не копия почерка');
  }
  const samples = samplesOf(data);
  if (samples.length === 0) throw new Error('В этом файле нет букв почерка');
  return samples;
}

interface PMNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
}

const MM = 96 / 25.4;
const num = (v: number) => String(Math.round(v * 100) / 100);

/**
 * How a place on the old blank's sheet (mm) moves here: from where the
 * picture lay there to where it lies on A4 here, shrunk as a printer fits it.
 */
function mover(b: OldBlank) {
  const [W, H] = isLandscape(b.attrs) ? [297, 210] : [210, 297];
  const r = blankRect(b.attrs, W * MM, H * MM);
  const [rx, ry, rw, rh] = [r.x / MM, r.y / MM, r.w / MM, r.h / MM];
  const f = b.from;
  return { at: (x: number, y: number) => [rx + ((x - f.x) / f.w) * rw, ry + ((y - f.y) / f.h) * rh] as const, k: rw / f.w };
}

/** НаБланке(x, y[, мм]) of an old drawing, put where it lies on this version's sheet. */
function movedOnBlank(code: string, b: OldBlank | undefined): string {
  if (!b) return code;
  const m = mover(b);
  return code.replace(/^(\s*(?:НаБланке|OnBlank)\s*\()\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:,\s*(-?[\d.]+)\s*)?\)/mu, (_, head: string, x: string, y: string, u?: string) => {
    const [nx, ny] = m.at(Number(x), Number(y));
    const unit = (u ? Number(u) : 1) * m.k;
    return `${head}${num(nx)}, ${num(ny)}${Math.abs(unit - 1) > 1e-4 ? `, ${num(unit)}` : ''})`;
  });
}

/** Where line `i` of a note with capitals `size` mm tall sits below its top, mm (as written on a ruled school sheet). */
export const noteBaseline = (size: number, i: number) => size * (1.15 + 1.9 * i);

/** A note's line as a drawing's Text: formulas as letters with indices (A_{1}, x^{2}), quotes kept out of the string. */
export function noteLine(line: string): string {
  const runs = convertMathInText(line) ?? [{ text: line }];
  return runs
    .map((r) => (r.script === 'sub' ? `_{${r.text}}` : r.script === 'sup' ? `^{${r.text}}` : r.text))
    .join('')
    .replace(/"/g, '″');
}

/** An old Handbook document → lines and drawings; notes lying on its blank become handwriting at their place there. */
export function convertOldDoc(content: unknown, blank?: OldBlank): Para[] {
  const out: Para[] = [];
  for (const n of ((content as PMNode)?.content ?? []) as PMNode[]) {
    if (n.type === 'paragraph' || n.type === 'heading') {
      let line = '';
      // A page break there: this paragraph starts a sheet here too.
      let brk = n.attrs?.pageBreak === true;
      const push = (t: string) => {
        out.push(brk ? { text: t, breakBefore: true } : t);
        brk = false;
      };
      for (const c of n.content ?? []) {
        if (c.type === 'hardBreak') {
          push(line);
          line = '';
          continue;
        }
        // Indices written there come back as LaTeX indices (written again here).
        const kind = (c as { marks?: { type: string; attrs?: { kind?: string } }[] }).marks?.find((m) => m.type === 'script')?.attrs?.kind;
        const t = c.text ?? '';
        line += kind && t.trim() && !/[$\\{}]/.test(t) ? `$${kind === 'sup' ? '^' : '_'}{${t}}$` : t;
      }
      push(line);
    } else if (typeof n.attrs?.code === 'string') {
      const a = n.attrs;
      const code = String(a.code);
      const title = typeof a.title === 'string' ? a.title : '';
      if (a.kind === 'note') {
        const lines = code.split('\n');
        if (blank && a.float) {
          // On the blank: the same words at the same place, as a drawing's text (its letters as tall as they were).
          const m = mover(blank);
          const [x, y] = m.at(Number(a.x) / MM || 0, Number(a.y) / MM || 0);
          const size = (Number(a.size) || 4) * m.k;
          const text = lines.map((l, i) => `Текст("${noteLine(l)}", (0, ${num(-noteBaseline(size, i))}))`);
          out.push({ sketch: { code: [`НаБланке(${num(x)}, ${num(y)})`, ...text].join('\n'), pen: null, title: title || 'Надпись', ai: a.ai ?? null } });
        } else out.push(...lines);
      } else if (a.kind === 'sketch' || a.kind === undefined) {
        out.push({ sketch: { code: movedOnBlank(code, blank), pen: a.pen ?? null, title, ai: a.ai ?? null } });
      } else out.push('```', ...code.split('\n'), '```');
    }
  }
  return out;
}

export function readIncoming(name: string, text: string): Incoming {
  if (/\.txt$/i.test(name)) return { kind: 'docs', docs: [{ title: name.replace(/\.txt$/i, ''), paragraphs: text.split(/\r?\n/) }], samples: [] };
  let data: { format?: string; title?: string; content?: unknown; documents?: unknown[]; samples?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`«${name}» — не файл Handbook`);
  }
  switch (data.format) {
    case 'handbook2-document':
      return { kind: 'doc2', text, title: name.replace(/\.handbook$/i, '') };
    case 'handbook-handwriting':
      return { kind: 'hand', samples: samplesOf(data) };
    case 'handbook-document':
      return { kind: 'docs', docs: [{ title: data.title || name.replace(/\.json$/i, ''), paragraphs: convertOldDoc(data.content), legacy: data }], samples: [] };
    case 'handbook-backup': {
      const blanks = blanksOf((data as { blanks?: unknown }).blanks);
      const docs = ((data.documents ?? []) as { title?: string; content?: unknown; page?: { blank?: unknown } }[]).map((d) => {
        const blank = typeof d.page?.blank === 'string' ? blanks.get(d.page.blank) : undefined;
        return { title: d.title || 'Без названия', paragraphs: convertOldDoc(d.content, blank), legacy: d, ...(blank ? { blank: blank.attrs } : {}) };
      });
      return { kind: 'docs', docs, samples: samplesOf(data), desks: desksOf((data as { desks?: unknown }).desks) };
    }
  }
  throw new Error(`«${name}» — не файл Handbook`);
}
