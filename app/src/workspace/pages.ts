// The document as sheets: the editor is one long column of lines; a sheet
// takes as many lines as fit between its margins. Each line of ink goes whole
// onto one sheet. The sheets are what the desk shows and what PDF and photos get.
import type { EditorView } from 'prosemirror-view';
import { escXml, INK_TOP, LINE_HEIGHT_EM } from '../hand/inkSvg';
import { FALLBACK_FONTS } from '../hand/store';
import { inkOf, lineLooks } from './ink';
import { lineTransform } from '../hand/realism';
import { sketchOn } from './sketch';
import { pageAt, pagingKey, sheetTops } from './paging';
import { blankRect, tonerPicture } from './blank';

export const MM = 96 / 25.4;
export type Orientation = 'portrait' | 'landscape';

export interface PageGeo {
  /** Sheet size and margins, CSS px. */
  w: number;
  h: number;
  top: number;
  left: number;
  right: number;
  bottom: number;
  fs: number;
  lh: number;
  /** Lines on one sheet. */
  perPage: number;
}

export const FONT_PX = 21;
const MARGINS = { top: 22, right: 15, bottom: 20, left: 26 };

/** Letters by the sheet card's choice: on squares a line is two 5 mm squares. */
export function fontPx(page: { ruling: string; size: string }): number {
  if (page.ruling === 'grid') return (10 * MM) / LINE_HEIGHT_EM;
  return page.size === 'small' ? 18 : page.size === 'large' ? 24 : FONT_PX;
}

export function geometry(orientation: Orientation, fs = FONT_PX): PageGeo {
  const [wMm, hMm] = orientation === 'landscape' ? [297, 210] : [210, 297];
  const lh = fs * LINE_HEIGHT_EM;
  const g = { w: wMm * MM, h: hMm * MM, top: MARGINS.top * MM, left: MARGINS.left * MM, right: MARGINS.right * MM, bottom: MARGINS.bottom * MM, fs, lh };
  return { ...g, perPage: Math.max(1, Math.floor((g.h - g.top - g.bottom) / lh)) };
}

/**
 * Each sheet as an SVG (CSS px, the sheet's size), the ink drawn in `ink`.
 * Every line goes where it stands on screen: the editor already leaves room
 * where a sheet ends (paging.ts), so a line's height tells its sheet.
 * Null when some paragraph or drawing is not written yet (call again then).
 */
export function pageSvgs(view: EditorView, g: PageGeo, ink: string): string[] | null {
  return pagesOf(view, g, ink)?.svgs ?? null;
}

/** Where the hand went on one sheet (sheet px): letters along their lines, drawings' lines, the compasses' centres. */
export interface SheetWork {
  lines: { pts: { x: number; y: number }[]; kind: 'pencil' | 'pen' | 'letter' }[];
  pivots: { x: number; y: number }[];
}

function pagesOf(view: EditorView, g: PageGeo, ink: string): { svgs: string[]; sizes: { w: number; h: number }[]; work: SheetWork[] } | null {
  const paras = inkOf(view);
  const looks = lineLooks(view);
  const work: SheetWork[] = [];
  const workOn = (page: number) => (work[page] ??= { lines: [], pivots: [] });
  if (paras.some((p) => p.text && !p.ink)) return null;
  const editor = view.dom as HTMLElement;
  const paging = pagingKey.getState(view.state);
  const pages: string[][] = [];
  const k = g.fs / 1000;
  const tops = sheetTops((paging?.pages ?? 1) + 64, paging?.wides ?? [], g);
  /** Sheet and height on it of a point `y` px down the text. */
  const onSheet = (y: number) => {
    const at = y + g.top;
    const page = pageAt(tops, at);
    return { page, y: at - tops[page] };
  };
  let pos = -1;
  const blockAt = new Map<HTMLElement, number>();
  view.state.doc.forEach((_n, p) => {
    const dom = view.nodeDOM(p) as HTMLElement | null;
    if (dom) blockAt.set(dom, p);
  });
  for (const p of paras) {
    if (!p.ink || !p.dom) continue;
    pos = blockAt.get(p.dom) ?? -1;
    const gaps = paging?.inside.get(pos) ?? [];
    const shift = (j: number) => gaps.reduce((s, gp) => (j >= gp.line ? s + gp.h : s), 0);
    const top = p.dom.offsetTop - editor.offsetTop;
    const x0 = g.left + p.dom.offsetLeft - editor.offsetLeft;
    const place = (j: number) => {
      const { page, y } = onSheet(top + j * g.lh + shift(j));
      pages[page] ??= [];
      // The line's own ink sits j lines down in the paragraph's coordinates.
      return { page, t: `translate(${x0.toFixed(2)} ${(y - j * g.lh).toFixed(2)}) scale(${k}) translate(0 ${-INK_TOP})` };
    };
    // The letters as lines of work: the whole width, the last line as long as its share of letters.
    const br = p.ink.breaks;
    const perLine = br.length ? br[br.length - 1] / br.length : p.text.length;
    const lastShare = Math.min(1, (p.text.length - (br[br.length - 1] ?? 0)) / Math.max(1, perLine));
    const textW = g.w - g.left - g.right;
    const own = looks.get(pos);
    /** A line's look (a tired hand, another pen) after its place. */
    const attrs = (j: number, t: string) => {
      const l = own?.[j];
      if (!l) return ` transform="${t}"`;
      return ` transform="${t} ${lineTransform(l, j)}"` + (l.color ? ` fill="${l.color}"` : '') + (l.alpha < 0.999 ? ` fill-opacity="${l.alpha.toFixed(3)}"` : '');
    };
    p.ink.lines.forEach((d, j) => {
      if (!d) return;
      const { page, t } = place(j);
      pages[page].push(`<path${attrs(j, t)} d="${d}"/>`);
      const { y } = onSheet(top + j * g.lh + shift(j));
      const len = j === p.ink!.lines.length - 1 ? textW * lastShare : textW;
      const base = y + g.lh * 0.68;
      const n = Math.max(2, Math.ceil(len / 12));
      const pts = Array.from({ length: n }, (_, i) => ({ x: x0 + (len * i) / (n - 1), y: base }));
      workOn(page).lines.push({ pts, kind: 'letter' });
    });
    for (const f of p.ink.fallback) {
      const { page, t } = place(f.line);
      pages[page].push(
        `<text${attrs(f.line, t)} x="${f.x.toFixed(1)}" y="${f.y.toFixed(1)}" font-size="${(1000 * f.scale).toFixed(0)}" font-family='${FALLBACK_FONTS.replace(/"/g, '')}'>${escXml(f.ch)}</text>`,
      );
    }
  }
  // Drawings: each whole on its sheet.
  let waiting = false;
  const turned = new Set(paging?.wides ?? []);
  const addWork = (page: number, w: { lines: { x: number; y: number }[][]; pivots: { x: number; y: number }[] }, dx: number, dy: number) => {
    const at = (q: { x: number; y: number }) => ({ x: q.x + dx, y: q.y + dy });
    const s = workOn(page);
    for (const l of w.lines) s.lines.push({ pts: l.map(at), kind: 'pen' });
    for (const q of w.pivots) s.pivots.push(at(q));
  };
  view.state.doc.forEach((node, at) => {
    if (node.type.name !== 'sketch') return;
    const dom = view.nodeDOM(at) as HTMLElement | null;
    if (!dom) return;
    const pic = sketchOn(dom, ink);
    if (!pic) return void (waiting = true);
    if (!pic.body) return;
    if (pic.at) {
      // On a blank: its place on the blank's sheet.
      const b = view.nodeDOM(pic.at.blank) as HTMLElement | null;
      if (!b) return;
      const { page } = onSheet(b.offsetTop - editor.offsetTop);
      (pages[page] ??= []).push(`<g transform="translate(${pic.at.x.toFixed(2)} ${pic.at.y.toFixed(2)})">${pic.body}</g>`);
      addWork(page, pic.work, pic.at.x, pic.at.y);
      return;
    }
    const { page, y } = onSheet(dom.offsetTop - editor.offsetTop);
    // On a landscape sheet of its own: from that sheet's left margin.
    const x0 = pic.wide ? g.left : g.left + dom.offsetLeft - editor.offsetLeft;
    if (pic.wide) turned.add(page);
    (pages[page] ??= []).push(`<g transform="translate(${x0.toFixed(2)} ${y.toFixed(2)})">${pic.body}</g>`);
    addWork(page, pic.work, x0, y);
  });
  if (waiting) return null;
  const count = Math.max(pages.length, paging?.pages ?? 1);
  const sizes = Array.from({ length: count }, (_, i) => (turned.has(i) ? { w: g.h, h: g.w } : { w: g.w, h: g.h }));
  const svgs = sizes.map(
    ({ w, h }, i) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}" height="${h.toFixed(1)}" viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}"><g fill="${ink}">${(pages[i] ?? []).join('')}</g></svg>`,
  );
  return { svgs, sizes, work: Array.from({ length: count }, (_, i) => work[i] ?? { lines: [], pivots: [] }) };
}

/** A sheet as pictures: the handwriting and drawings (SVG), and the task printed on it, if any. */
export interface SheetPic {
  ink: string;
  /** The sheet's size, px: a wide drawing's sheet lies the other way. */
  w: number;
  h: number;
  /** Where the hand went: for the traces of work on the desk. */
  work: SheetWork;
  /** The task as the printer puts it: picture (data URL, toner grey) and where on the sheet, px. */
  blank: { href: string; x: number; y: number; w: number; h: number } | null;
}

/** The sheets with their tasks; null while some ink is still being written. */
export async function sheetPics(view: EditorView, g: PageGeo, ink: string): Promise<SheetPic[] | null> {
  const all = pagesOf(view, g, ink);
  if (!all) return null;
  const blanks = pagingKey.getState(view.state)?.blanks ?? [];
  const out: SheetPic[] = all.svgs.map((s, i) => ({ ink: s, ...all.sizes[i], work: all.work[i], blank: null }));
  for (const b of blanks) {
    if (!out[b.page]) continue;
    const r = blankRect(b.attrs, out[b.page].w, out[b.page].h);
    out[b.page].blank = { href: await tonerPicture(b.attrs), ...r };
  }
  return out;
}

const blankImage = (b: NonNullable<SheetPic['blank']>) =>
  `<image href="${b.href}" x="${b.x.toFixed(2)}" y="${b.y.toFixed(2)}" width="${b.w.toFixed(2)}" height="${b.h.toFixed(2)}" preserveAspectRatio="none"/>`;

/** The sheet as it comes out on paper: the task, the writing over it. */
export function printSvg(p: SheetPic): string {
  return p.blank ? p.ink.replace(/(<svg[^>]*>)/, `$1${blankImage(p.blank)}`) : p.ink;
}

/** Only the task, the size of the sheet (for the desk's toner pass); null without one. */
export function tonerSvg(p: SheetPic): string | null {
  return p.blank
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${p.w.toFixed(1)}" height="${p.h.toFixed(1)}" viewBox="0 0 ${p.w.toFixed(1)} ${p.h.toFixed(1)}"><rect width="100%" height="100%" fill="#fff"/>${blankImage(p.blank)}</svg>`
    : null;
}
