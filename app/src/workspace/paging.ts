// The text on real sheets. The editor stays one column of lines; where a sheet
// ends, room is left in it — the bottom margin, the space between sheets on
// screen, the next sheet's top margin — so every line lands on its sheet
// exactly as it will on paper. A drawing never splits: it moves to the next sheet.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { inkBreaks, measureBreaks } from './ink';
import type { PageGeo } from './pages';
import { isLandscape, type BlankAttrs } from './blank';

/** Space between sheets on screen, px (at 100 %). */
export const SHEET_GAP = 36;

export interface Gap {
  /** Document position: before the block (`line` 0) or the text offset inside a paragraph. */
  pos: number;
  /** The block the gap is in or before. */
  block: number;
  /** Lines of the block above the gap (0: the gap is before the block). */
  line: number;
  /** Text offset of the line after the gap (paragraphs). */
  offset: number;
  h: number;
}

/** A sheet taken by a task (blank): which, and the block. */
export interface BlankSheet {
  page: number;
  pos: number;
  attrs: BlankAttrs;
}

export interface Paging {
  gaps: Gap[];
  pages: number;
  blanks: BlankSheet[];
  /** Sheets lying the other way from the document's: a wide drawing's, a task printed the other way. */
  wides: number[];
  /** Per block start: its gaps inside (paragraphs) — for the ink. */
  inside: Map<number, Gap[]>;
}

export const pagingKey = new PluginKey<Paging>('paging');
const EMPTY: Paging = { gaps: [], pages: 1, blanks: [], wides: [], inside: new Map() };

const sameGaps = (a: Gap[], b: Gap[]) => a.length === b.length && a.every((g, i) => g.pos === b[i].pos && Math.abs(g.h - b[i].h) < 0.5 && g.line === b[i].line);

/**
 * Where each sheet starts on screen, px. A sheet turned the other way and
 * taller than the rest (an upright task in a landscape document) pushes
 * the ones after it down by as much.
 */
export function sheetTops(count: number, turned: number[], g: PageGeo): number[] {
  const out: number[] = [];
  let y = 0;
  for (let i = 0; i < count; i++) {
    out.push(y);
    y += (turned.includes(i) ? Math.max(g.h, g.w) : g.h) + SHEET_GAP;
  }
  return out;
}

/** The sheet a point `y` px down the sheets is on. */
export function pageAt(tops: number[], y: number): number {
  let i = 0;
  while (i + 1 < tops.length && y >= tops[i + 1] - 0.5) i++;
  return i;
}

/** The room a sheet's end takes: what is left of the sheet below the last line, the gap, the next top margin. */
export const gapHeight = (g: PageGeo) => g.h + SHEET_GAP - g.perPage * g.lh;

/** Where the sheets end in this text, from how many lines each block takes. */
function paginate(view: EditorView, g: PageGeo): Paging {
  const per = g.perPage;
  const G = gapHeight(g);
  const gaps: Gap[] = [];
  const known = inkBreaks(view);
  const blanks: BlankSheet[] = [];
  const wides: number[] = [];
  let n = 0;
  // After a turned sheet taller than the rest, the next sheet starts lower by as much.
  let carry = 0;
  const gapH = (h: number) => {
    const out = h + carry;
    carry = 0;
    return out;
  };
  view.state.doc.forEach((node, pos) => {
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (!dom) return;
    const wide = node.type.name === 'sketch' && dom.classList.contains('wide');
    if (node.type.name === 'blank' || wide) {
      // A sheet of its own: from a sheet's start, the whole of it.
      const at = n % per;
      if (at) {
        gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G + (per - at) * g.lh) });
        n += per - at;
      } else if (n > 0) gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G) });
      if (wide) wides.push(n / per);
      else {
        blanks.push({ page: n / per, pos, attrs: node.attrs as BlankAttrs });
        // A task of the other orientation is printed on a sheet turned its way.
        if (isLandscape(node.attrs as BlankAttrs) !== g.w > g.h) {
          wides.push(n / per);
          carry = Math.max(0, g.w - g.h);
        }
      }
      n += per;
      return;
    }
    // A drawing on a blank takes no room in the text.
    if (node.type.name === 'sketch' && dom.offsetHeight < 2) return;
    if (node.type.name === 'sketch') {
      const lines = Math.max(1, Math.round(dom.offsetHeight / g.lh));
      const at = n % per;
      if (n > 0 && at === 0) gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G) });
      else if (at + lines > per && lines <= per) {
        // Whole on the next sheet: the rest of this one stays empty.
        gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G + (per - at) * g.lh) });
        n += per - at;
      }
      n += lines;
      return;
    }
    const text = node.textContent;
    // A page break: this paragraph starts the next sheet, the rest of this one stays empty.
    let broke = false;
    if (node.attrs.breakBefore && n % per) {
      gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G + (per - (n % per)) * g.lh) });
      n += per - (n % per);
      broke = true;
    }
    const own = [...dom.querySelectorAll<HTMLElement>(':scope > .page-gap')].reduce((s, e) => s + e.offsetHeight, 0);
    const lines = Math.max(1, Math.round((dom.offsetHeight - own) / g.lh));
    // The ink's breaks when it has written this text at this width; measured here only when a sheet ends inside it.
    let breaks = known.get(pos);
    for (let j = 0; j < lines; j++) {
      if (n > 0 && n % per === 0 && !(broke && j === 0)) {
        if (j === 0) gaps.push({ pos, block: pos, line: 0, offset: 0, h: gapH(G) });
        else {
          if (!breaks || breaks.length + 1 !== lines) breaks = measureBreaks(view, pos, text);
          if (breaks[j - 1] !== undefined) gaps.push({ pos: pos + 1 + breaks[j - 1], block: pos, line: j, offset: breaks[j - 1], h: gapH(G) });
        }
      }
      n++;
    }
  });
  const inside = new Map<number, Gap[]>();
  for (const gp of gaps) if (gp.line > 0) inside.set(gp.block, [...(inside.get(gp.block) ?? []), gp]);
  return { gaps, pages: Math.max(1, Math.ceil(n / per)), blanks, wides, inside };
}

const blanksKey = (b: BlankSheet[], w: number[]) => b.map((x) => `${x.page}:${x.attrs.src.length}:${x.attrs.w}x${x.attrs.h}`).join('|') + '/' + w.join(',');

export function pagingPlugin(getGeo: () => PageGeo, onLayout: (p: { pages: number; blanks: BlankSheet[]; wides: number[] }) => void): Plugin<Paging> {
  return new Plugin<Paging>({
    key: pagingKey,
    state: {
      init: () => EMPTY,
      apply(tr, value) {
        const next = tr.getMeta(pagingKey) as Paging | undefined;
        if (next) return next;
        if (!tr.docChanged || !value.gaps.length) return value;
        // Until measured again, the gaps move with the text.
        const gaps = value.gaps.map((gp) => ({ ...gp, pos: tr.mapping.map(gp.pos), block: tr.mapping.map(gp.block) }));
        const inside = new Map<number, Gap[]>();
        for (const gp of gaps) if (gp.line > 0) inside.set(gp.block, [...(inside.get(gp.block) ?? []), gp]);
        return { ...value, gaps, inside };
      },
    },
    props: {
      decorations(state: EditorState) {
        const p = pagingKey.getState(state) ?? EMPTY;
        const decos: Decoration[] = [];
        for (const gp of p.gaps) {
          const node = state.doc.nodeAt(gp.block);
          if (!node) continue;
          if (gp.line === 0) decos.push(Decoration.node(gp.block, gp.block + node.nodeSize, { style: `margin-top:${gp.h.toFixed(2)}px` }));
          else if (gp.pos > gp.block && gp.pos < gp.block + node.nodeSize - 1)
            decos.push(
              Decoration.widget(
                gp.pos,
                () => {
                  const el = document.createElement('span');
                  el.className = 'page-gap';
                  el.contentEditable = 'false';
                  el.style.height = `${gp.h.toFixed(2)}px`;
                  return el;
                },
                { side: -1, key: `gap-${gp.pos}-${gp.h.toFixed(1)}`, ignoreSelection: true },
              ),
            );
        }
        return DecorationSet.create(state.doc, decos);
      },
    },
    view(view) {
      let raf = 0;
      let told = '';
      const measure = () => {
        raf = 0;
        const next = paginate(view, getGeo());
        const cur = pagingKey.getState(view.state) ?? EMPTY;
        const key = `${next.pages}#${blanksKey(next.blanks, next.wides)}`;
        if (key !== told) {
          told = key;
          onLayout({ pages: next.pages, blanks: next.blanks, wides: next.wides });
        }
        if (!sameGaps(next.gaps, cur.gaps) || blanksKey(next.blanks, next.wides) !== blanksKey(cur.blanks, cur.wides)) view.dispatch(view.state.tr.setMeta(pagingKey, next).setMeta('addToHistory', false));
        // Drawings on blanks find their sheet again.
        view.dom.dispatchEvent(new CustomEvent('hb-layout'));
      };
      const schedule = () => (raf ||= requestAnimationFrame(measure));
      const ro = new ResizeObserver(schedule);
      ro.observe(view.dom);
      schedule();
      return {
        update(v, prev) {
          if (v.state !== prev) schedule();
        },
        destroy() {
          cancelAnimationFrame(raf);
          ro.disconnect();
        },
      };
    },
  });
}

/** Measure again (the sheet's format changed). */
export const repaginate = (view: EditorView) => view.dispatch(view.state.tr.setMeta('repaginate', true).setMeta('addToHistory', false));
