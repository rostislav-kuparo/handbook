// Writing on the desk: the caret's place on its sheet (to be shown on the
// photo), and a click on the sheet in the photo turned into a caret position.
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { pageAt } from './paging';
import type { PageGeo } from './pages';

/** Sheet px per client px of the sheets on screen (the camera's zoom), and their box. */
function frame(view: EditorView, geo: PageGeo) {
  const sheets = view.dom.closest('.sheets') as HTMLElement | null;
  if (!sheets) return null;
  const r = sheets.getBoundingClientRect();
  return { r, k: r.width / geo.w || 1 };
}

/** How far a sheet turned the other way lies from the others' left edge. */
const turnShift = (geo: PageGeo, wides: number[], page: number) => (wides.includes(page) ? (geo.w - geo.h) / 2 : 0);

/** The caret on its sheet: sheet px of its top, and its height; null without a caret. */
export function caretOnSheet(view: EditorView, geo: PageGeo, tops: number[], wides: number[]) {
  const f = frame(view, geo);
  if (!f) return null;
  let c: { left: number; top: number; bottom: number };
  try {
    // As the caret on the sheet stands: by the text after it (not the ink's picture before a line).
    c = view.coordsAtPos(view.state.selection.head, 1);
  } catch {
    return null;
  }
  const fs = parseFloat(getComputedStyle(view.dom).fontSize) || 21;
  const h = fs * 1.15;
  const sx = (c.left - f.r.left) / f.k;
  const mid = ((c.top + c.bottom) / 2 - f.r.top) / f.k;
  const sy = mid - h * 0.55;
  const page = pageAt(tops, mid);
  return { page, x: sx - turnShift(geo, wides, page), y: sy - tops[page], h };
}

/** Puts the caret at the text nearest to a place on a sheet (sheet px) and focuses the editor. */
export function caretAtSheet(view: EditorView, geo: PageGeo, tops: number[], wides: number[], p: { page: number; x: number; y: number }) {
  const f = frame(view, geo);
  if (!f) return;
  const sy = tops[p.page] + p.y;
  const sx = p.x + turnShift(geo, wides, p.page);
  const local = (c: { left: number; top: number; bottom: number }) => ({ x: (c.left - f.r.left) / f.k, top: (c.top - f.r.top) / f.k, bottom: (c.bottom - f.r.top) / f.k });
  let best = { pos: -1, d: Infinity };
  view.state.doc.forEach((node, at) => {
    if (node.type.name !== 'paragraph') return;
    const dom = view.nodeDOM(at) as HTMLElement | null;
    if (!dom) return;
    const r = dom.getBoundingClientRect();
    const top = (r.top - f.r.top) / f.k;
    const bottom = (r.bottom - f.r.top) / f.k;
    // Far paragraphs only by their distance; the near ones letter by letter.
    const dy = sy < top ? top - sy : sy > bottom ? sy - bottom : 0;
    if (dy > best.d) return;
    for (let i = 0; i <= node.content.size; i++) {
      const c = local(view.coordsAtPos(at + 1 + i));
      const ly = sy < c.top ? c.top - sy : sy > c.bottom ? sy - c.bottom : 0;
      const d = ly * 4 + Math.abs(c.x - sx);
      if (d < best.d) best = { pos: at + 1 + i, d };
    }
  });
  if (best.pos < 0) return;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, best.pos)).scrollIntoView());
  view.focus();
}
