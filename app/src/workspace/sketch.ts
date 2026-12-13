// «Чертёж» as a block of the document: the commands are its only content; on
// the sheet it is the drawing, in the user's hand. It takes whole lines, so
// the text after it stays on the ruling, and never breaks across sheets.
import type { Node as PMNode, NodeSpec } from 'prosemirror-model';
import { Fragment, Node as PMNodeClass, Slice } from 'prosemirror-model';
import { NodeSelection, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView, NodeView } from 'prosemirror-view';
import { useSyncExternalStore } from 'react';
import { subscribeHand } from '../hand/store';
import { commandLike, findBareRuns, findSketchFences, FENCE, sketchOf } from '../sketch/detect';
import { DEFAULT_DRAW_PEN, type DrawPen } from '../sketch/env';
import { blankBox, drawingBody, drawSketch, linesOnly, penFor, sketchLayout, wantsWide, type Drawing } from '../sketch/render';
import { blankBefore, isLandscape, type BlankAttrs } from './blank';
import { formulasIn, mathLine } from './math';
import { getHandwriting } from '../sketch/env';
import { LINE_HEIGHT_EM } from '../hand/inkSvg';

export const sketchSpec: NodeSpec = {
  group: 'block',
  atom: true,
  selectable: true,
  // pen: the drawing's own pen (Partial<DrawPen>), null: the usual; title: its name («Задание 3»);
  // ai: what a neural net's answer said of it (to ask again about it). All kept as they are.
  attrs: { code: { default: '' }, pen: { default: null }, title: { default: '' }, ai: { default: null } },
  parseDOM: [
    {
      tag: 'figure.sketch',
      getAttrs: (dom) => {
        const d = (dom as HTMLElement).dataset;
        let more: Record<string, unknown> = {};
        try {
          more = d.more ? JSON.parse(d.more) : {};
        } catch {
          /* only the commands, then */
        }
        return { code: d.code ?? '', pen: more.pen ?? null, title: more.title ?? '', ai: more.ai ?? null };
      },
    },
  ],
  toDOM: (node) => ['figure', { class: 'sketch', 'data-code': node.attrs.code, 'data-more': JSON.stringify({ pen: node.attrs.pen, title: node.attrs.title, ai: node.attrs.ai }) }],
};

/** What each drawing on the sheet shows now (for the sheets: desk, PDF). */
/** Where a drawing on a blank lies: the blank's block, and the drawing's corner on its sheet (px). */
export interface OnBlank {
  blank: number;
  x: number;
  y: number;
}
/** Where the hand went on a drawing (its px): lines drawn and the compasses' centres. */
export interface SketchWork {
  lines: { x: number; y: number }[][];
  pivots: { x: number; y: number }[];
}
const shown = new WeakMap<HTMLElement, { drawing: Drawing; full: boolean; at: OnBlank | null; work: SketchWork; wide: boolean; pen: DrawPen }>();

/** A drawing's pen: its own over the usual. */
export const penOf = (attrs: { pen?: unknown }): DrawPen => ({ ...DEFAULT_DRAW_PEN, ...((attrs.pen as Partial<DrawPen> | null) ?? {}) });

/** A drawing's picture for a sheet: its body and size (px), or null while its labels are being written. */
export function sketchOn(dom: HTMLElement, ink: string): { body: string; w: number; h: number; at: OnBlank | null; work: SketchWork; wide: boolean } | null {
  const s = shown.get(dom);
  if (!s) return { body: '', w: 0, h: 0, at: null, work: { lines: [], pivots: [] }, wide: false };
  if (!s.full) return null;
  return { body: drawingBody(s.drawing, ink, s.pen), w: s.drawing.width, h: s.drawing.height, at: s.at, work: s.work, wide: s.wide };
}

/** The sheet's margins (px), as the sheets set them for what lies on a blank. */
function margins(el: HTMLElement) {
  const cs = getComputedStyle(el);
  return { left: parseFloat(cs.getPropertyValue('--m-left')) || 0, top: parseFloat(cs.getPropertyValue('--m-top')) || 0 };
}

export class SketchView implements NodeView {
  dom: HTMLElement;
  private art: HTMLDivElement;
  private ro: ResizeObserver;
  private unsub: () => void;
  private job = 0;
  private last = '';
  private at: OnBlank | null = null;
  private wide = false;
  private wideOf = { code: '', wide: false };
  private work: SketchWork = { lines: [], pivots: [] };
  private boxOf = { code: '', box: null as ReturnType<typeof blankBox> };
  private onLayout = () => {
    const pos = this.getPos();
    const box = this.box();
    const blank = box && pos !== undefined ? blankBefore(this.view.state.doc, pos) : null;
    if (blank !== (this.at?.blank ?? null)) this.draw(true);
    else this.place();
  };

  private box() {
    const code = this.node.attrs.code as string;
    if (this.boxOf.code !== code) this.boxOf = { code, box: blankBox(code) };
    return this.boxOf.box;
  }

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('figure');
    this.dom.className = 'sketch';
    this.dom.contentEditable = 'false';
    this.art = document.createElement('div');
    this.art.className = 'sketch-art';
    this.dom.append(this.art);
    this.dom.addEventListener('dblclick', (e) => {
      e.preventDefault();
      const pos = getPos();
      if (pos !== undefined) openSketch(view, pos);
    });
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.dom);
    this.unsub = subscribeHand(() => this.draw(true));
    view.dom.addEventListener('hb-layout', this.onLayout);
    queueMicrotask(() => this.draw());
  }

  private draw(force = false) {
    const cs = getComputedStyle(this.dom);
    const fs = parseFloat(cs.fontSize) || 21;
    const code = this.node.attrs.code as string;
    // Too flat for the upright sheet: drawn across a landscape sheet of its own (the sheets say how much wider it is).
    const extra = parseFloat(cs.getPropertyValue('--wide-extra')) || 0;
    if (this.wideOf.code !== code) this.wideOf = { code, wide: wantsWide(code) };
    const wide = extra > 0 && this.wideOf.wide && !this.box();
    const w = Math.round(this.dom.clientWidth + (wide ? extra : 0));
    const pen = penOf(this.node.attrs);
    const key = `${w}|${fs}|${code}|${getHandwriting().fontVersion}|${wide}|${JSON.stringify(this.node.attrs.pen)}`;
    if (w < 40 || (!force && key === this.last)) return;
    this.last = key;
    const lh = fs * LINE_HEIGHT_EM;
    const layout = sketchLayout(code, w, fs, penFor(getHandwriting().style, fs, pen));
    const empty = layout.empty;
    this.work = { lines: layout.lines, pivots: layout.pivots };
    this.dom.classList.toggle('empty', empty);
    // НаБланке after a blank: drawn onto its sheet, no room taken in the text.
    const box = this.box();
    const pos = this.getPos();
    const blank = box && pos !== undefined ? blankBefore(this.view.state.doc, pos) : null;
    this.at = box && blank !== null ? { blank, x: box.x, y: box.y } : null;
    this.dom.classList.toggle('on-blank', !!this.at);
    this.wide = wide && !empty;
    this.dom.classList.toggle('wide', this.wide);
    if (this.at && !empty) {
      this.dom.style.height = '0px';
      this.place();
    } else if (this.wide) {
      // The whole sheet is the drawing's: as tall as a sheet's lines, the art out past the column on both sides.
      this.dom.style.height = 'var(--page-h)';
      this.art.style.cssText = `position:absolute;top:0;left:${(-extra / 2).toFixed(2)}px;width:${w}px`;
    } else {
      this.art.style.cssText = '';
      this.dom.style.height = `${Math.max(empty ? 2 : 1, Math.ceil(layout.height / lh)) * lh}px`;
    }
    if (empty) {
      shown.delete(this.dom);
      this.art.innerHTML = `<p>${code.trim() ? 'Чертёж пока пуст — двойной клик, чтобы поправить команды' : 'Пустой чертёж — двойной клик, чтобы написать команды'}</p>`;
      return;
    }
    // Lines at once; the labels as soon as the engine has written them.
    const lines = linesOnly(layout);
    if (shown.get(this.dom)?.drawing.width !== layout.width) this.paint(lines, false);
    const job = ++this.job;
    void drawSketch(layout).then((d) => job === this.job && this.paint(d, true));
  }

  /** On a blank: the drawing over its place on the blank's sheet. */
  private place() {
    const at = this.at;
    if (!at) return;
    const blankDom = this.view.nodeDOM(at.blank) as HTMLElement | null;
    if (!blankDom) return;
    const m = margins(this.dom);
    const top = blankDom.offsetTop - this.dom.offsetTop + at.y - m.top;
    // A task printed the other way lies on a turned sheet, in the middle of its place.
    const turned = isLandscape(this.view.state.doc.nodeAt(at.blank)?.attrs as BlankAttrs) !== (parseFloat(getComputedStyle(this.dom).getPropertyValue('--wide-extra')) === 0);
    const shift = turned ? -(parseFloat(getComputedStyle(this.dom).getPropertyValue('--turn-shift')) || 0) : 0;
    const left = at.x - m.left + shift;
    this.art.style.cssText = `position:absolute;left:${left.toFixed(2)}px;top:${top.toFixed(2)}px`;
  }

  private paint(d: Drawing, full: boolean) {
    const pen = penOf(this.node.attrs);
    shown.set(this.dom, { wide: this.wide, drawing: d, full, at: this.at, work: this.work, pen });
    this.art.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${d.width}" height="${d.height}" viewBox="0 0 ${d.width} ${d.height}" overflow="visible">${drawingBody(d, undefined, pen)}</svg>`;
    this.dom.dispatchEvent(new CustomEvent('hb-sketch', { bubbles: true }));
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  selectNode() {
    this.dom.classList.add('picked');
  }
  deselectNode() {
    this.dom.classList.remove('picked');
  }
  stopEvent() {
    return false;
  }
  ignoreMutation() {
    return true;
  }
  destroy() {
    this.view.dom.removeEventListener('hb-layout', this.onLayout);
    this.job++;
    this.ro.disconnect();
    this.unsub();
  }
}

// ------------------------------------------------------------------ editing

interface Editing {
  view: EditorView;
  pos: number;
}
let editing: Editing | null = null;
const ls = new Set<() => void>();
const setEditing = (e: Editing | null) => {
  editing = e;
  ls.forEach((l) => l());
};
export const useSketchEditing = () =>
  useSyncExternalStore(
    (l) => (ls.add(l), () => ls.delete(l)),
    () => editing,
  );

export function openSketch(view: EditorView, pos: number) {
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  setEditing({ view, pos });
}

export function closeSketch() {
  const e = editing;
  setEditing(null);
  if (!e) return;
  const node = e.view.state.doc.nodeAt(e.pos);
  // A drawing left without a single command goes away.
  if (node?.type.name === 'sketch' && !(node.attrs.code as string).trim()) {
    e.view.dispatch(e.view.state.tr.delete(e.pos, e.pos + node.nodeSize));
  }
  e.view.focus();
}

export function setSketchCode(code: string) {
  const e = editing;
  if (!e) return;
  const node = e.view.state.doc.nodeAt(e.pos);
  if (node?.type.name !== 'sketch' || node.attrs.code === code) return;
  e.view.dispatch(e.view.state.tr.setNodeMarkup(e.pos, null, { ...node.attrs, code }).setMeta('sketchEdit', true));
}

/** The pen of the drawing being edited (null: the program's own). */
export function setSketchPen(pen: Partial<DrawPen> | null) {
  const e = editing;
  if (!e) return;
  const node = e.view.state.doc.nodeAt(e.pos);
  if (node?.type.name !== 'sketch') return;
  e.view.dispatch(e.view.state.tr.setNodeMarkup(e.pos, null, { ...node.attrs, pen }).setMeta('sketchEdit', true));
}

/** A new empty drawing in place of the current (empty) line, opened for its commands. */
export function insertSketch(view: EditorView, code = '', replaceLine = false) {
  const { state } = view;
  const type = state.schema.nodes.sketch;
  const $from = state.selection.$from;
  let tr: Transaction;
  let pos: number;
  if (replaceLine && $from.parent.type.name === 'paragraph') {
    const start = $from.before();
    tr = state.tr.replaceWith(start, $from.after(), type.create({ code }));
    pos = start;
  } else {
    pos = $from.depth ? $from.after() : $from.pos;
    tr = state.tr.insert(pos, type.create({ code }));
  }
  // A line to go on writing after it.
  const after = pos + 1;
  if (after >= tr.doc.content.size) tr.insert(tr.doc.content.size, state.schema.nodes.paragraph.create());
  view.dispatch(tr);
  openSketch(view, pos);
}

/** ``` (or ёёё) alone on a line and Enter: a drawing starts there. */
export function fenceEnter(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, view?: EditorView): boolean {
  const $from = state.selection.$from;
  if (!view || !state.selection.empty || $from.parent.type.name !== 'paragraph' || !FENCE.test($from.parent.textContent)) return false;
  if (dispatch) insertSketch(view, '', true);
  return true;
}

/** Enter on a picked drawing opens its commands. */
export function pickedEnter(state: EditorState, _d: unknown, view?: EditorView): boolean {
  const sel = state.selection;
  if (!view || !(sel instanceof NodeSelection) || sel.node.type.name !== 'sketch') return false;
  openSketch(view, sel.from);
  return true;
}

/** Lines of text as paragraphs and drawings: fenced drawings, or the whole text when it is all commands. */
export function textToNodes(state: EditorState, text: string, bareToo = true): { nodes: PMNode[]; drawings: number; bare: boolean; formulas: number } {
  const s = state.schema;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let formulas = 0;
  // A line's paragraph, its formulas in handwriting (a table: a drawing of its own).
  const line = (t: string): PMNode[] => {
    const math = mathLine(s, t);
    if (math) formulas += formulasIn(t);
    return math ?? [s.nodes.paragraph.create(null, t ? s.text(t) : null)];
  };
  let found = findSketchFences(lines).map((f) => ({ from: f.open, to: f.close + 1, code: f.code }));
  let bare = false;
  if (!found.length && bareToo) {
    // Commands without ``` (copied from a chat, written by hand): a drawing all the same —
    // only the commands, when lines of explanation stand around them.
    const runs = findBareRuns(lines);
    const inRun = (i: number) => runs.some((r) => i >= r.from && i < r.to);
    const prose = lines.some((l, i) => !inRun(i) && !commandLike(l));
    const whole = !(runs.length && prose) && lines.filter((l) => l.trim()).length >= 2 ? sketchOf('', lines) : null;
    if (whole) return { nodes: [s.nodes.sketch.create({ code: whole.code })], drawings: 1, bare: true, formulas: 0 };
    found = runs;
    bare = found.length > 0;
  }
  const nodes: PMNode[] = [];
  let at = 0;
  for (const f of found) {
    for (; at < f.from; at++) nodes.push(...line(lines[at]));
    nodes.push(s.nodes.sketch.create({ code: f.code }));
    at = f.to;
  }
  for (; at < lines.length; at++) nodes.push(...line(lines[at]));
  return { nodes, drawings: found.length, bare, formulas };
}

/** Pastes a text with drawings or formulas in it; nothing done (both 0): an ordinary paste. */
export function pasteSketches(view: EditorView, text: string): { drawings: number; formulas: number } {
  const { nodes, drawings, formulas } = textToNodes(view.state, text);
  if (!drawings && !formulas) return { drawings, formulas };
  // Only lines of text: they join the line pasted into, as a paste does.
  const open = nodes.every((n) => n.type.name === 'paragraph') ? 1 : 0;
  view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(nodes), open, open)).scrollIntoView());
  return { drawings, formulas };
}

/**
 * A document as it came in (from Handbook 1 or a .txt: lines of plain text):
 * ``` drawings become drawings, $…$ formulas handwriting. A document already
 * written here (with drawings, tasks or indices of its own) is left as it is.
 */
export function withSketches(doc: PMNode, state: EditorState): PMNode {
  // Tasks and drawings carried over whole stay as they are; the text between them is looked at.
  // A paragraph starting a sheet starts a run of its own, its break kept on what it becomes.
  const parts: ({ lines: string[]; breakFirst: boolean } | PMNode)[] = [];
  let plain = true;
  doc.forEach((n) => {
    if (n.type.name === 'blank' || n.type.name === 'sketch') return void parts.push(n);
    if (n.type.name !== 'paragraph') plain = false;
    n.forEach((c) => {
      if (c.marks.length) plain = false;
    });
    const last = parts[parts.length - 1];
    if (last && !(last instanceof PMNodeClass) && !n.attrs.breakBefore) last.lines.push(n.textContent);
    else parts.push({ lines: [n.textContent], breakFirst: !!n.attrs.breakBefore });
  });
  const texts = parts.filter((p): p is { lines: string[]; breakFirst: boolean } => !(p instanceof PMNodeClass));
  if (!plain || !texts.some(({ lines }) => findSketchFences(lines).length || lines.some((l) => formulasIn(l)))) return doc;
  return state.schema.node(
    'doc',
    null,
    parts.flatMap((p) => {
      if (p instanceof PMNodeClass) return [p];
      // Lines that only look like commands stay text on opening: only ``` makes a drawing there.
      const nodes = textToNodes(state, p.lines.join('\n'), false).nodes;
      if (p.breakFirst && nodes[0]?.type.name === 'paragraph') nodes[0] = nodes[0].type.create({ ...nodes[0].attrs, breakBefore: true }, nodes[0].content);
      return nodes;
    }),
  );
}
