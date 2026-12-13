// «Бланк»: a task (a screenshot, a scan) printed on a sheet of its own. In
// the document it is a block that takes a whole sheet; the text goes on after
// it on the next one. Drawings with НаБланке(x, y) after it are drawn onto it,
// by millimetres from the sheet's top left corner.
import type { Node as PMNode, NodeSpec } from 'prosemirror-model';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import type { EditorView, NodeView } from 'prosemirror-view';

export interface BlankAttrs {
  /** The picture as opened (data URL). */
  src: string;
  name: string;
  /** Its size, px. */
  w: number;
  h: number;
  /** Brightness of its paper (0..255): this and lighter takes no toner. */
  white: number;
  /** Its points for a neural net (@1, @2…, shares of the picture), once looked for. */
  marks?: { u: number; v: number; kind: 'circle' | 'dot' | 'cross' | 'end' | 'free' }[] | null;
  /** Who set them: the program's search of this version (a number), or the user by hand. */
  marksBy?: number | 'hand' | null;
}

export const blankSpec: NodeSpec = {
  group: 'block',
  atom: true,
  selectable: true,
  attrs: { src: { default: '' }, name: { default: 'Бланк' }, w: { default: 1 }, h: { default: 1 }, white: { default: 255 }, marks: { default: null }, marksBy: { default: null } },
  parseDOM: [{ tag: 'figure.blank', getAttrs: (d) => JSON.parse((d as HTMLElement).dataset.blank ?? '{}') }],
  toDOM: (n) => ['figure', { class: 'blank', 'data-blank': JSON.stringify(n.attrs) }],
};

export const isLandscape = (a: Pick<BlankAttrs, 'w' | 'h'>) => a.w > a.h;

/** A printer leaves about this much of the paper's edge unprinted, mm («по размеру листа»). */
const PRINTER_MARGIN = 4.2;
const MM = 96 / 25.4;

/** Where the task lies on a sheet `w` × `h` px: shrunk as a printer fits a page, centred, its proportions kept. */
export function blankRect(a: Pick<BlankAttrs, 'w' | 'h'>, w: number, h: number) {
  const m = 2 * PRINTER_MARGIN * MM;
  const fit = Math.min((w - m) / w, (h - m) / h);
  const k = Math.min(w / a.w, h / a.h) * fit;
  const rw = a.w * k;
  const rh = a.h * k;
  return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
}

const lum = (d: Uint8ClampedArray, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
const MAX_SIDE = 3500;

/** A data URL as a blob (no fetch: the app's rules allow no fetching of data: addresses). */
export function blobOf(url: string): Blob {
  const comma = url.indexOf(',');
  const head = url.slice(5, comma);
  const body = url.slice(comma + 1);
  const type = head.split(';')[0];
  if (!head.endsWith(';base64')) return new Blob([decodeURIComponent(body)], { type });
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new Blob([out], { type });
}

async function pixels(src: Blob | string) {
  const blob = typeof src === 'string' ? blobOf(src) : src;
  const bitmap = await createImageBitmap(blob);
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * k));
    const h = Math.max(1, Math.round(bitmap.height * k));
    const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    return { data: ctx.getImageData(0, 0, w, h).data, w, h, canvas: ctx.canvas, whole: k === 1 };
  } finally {
    bitmap.close();
  }
}

/** The paper's brightness: the commonest light shade of the picture (a task is mostly paper). */
function paperWhite(d: Uint8ClampedArray): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[Math.round(lum(d, i))]++;
  let best = 255;
  for (let v = 128; v < 256; v++) if (hist[v] > hist[best]) best = v;
  return best;
}

/** How much of the picture is printing (dark on its paper), 0..1. */
export async function inkCover(bytes: Uint8Array): Promise<number> {
  const blob = new Blob([new Uint8Array(bytes)]);
  const bitmap = await createImageBitmap(blob);
  const k = Math.min(1, 600 / Math.max(bitmap.width, bitmap.height));
  const ctx = new OffscreenCanvas(Math.round(bitmap.width * k), Math.round(bitmap.height * k)).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, ctx.canvas.width, ctx.canvas.height);
  bitmap.close();
  const d = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
  const white = paperWhite(d);
  let dark = 0;
  for (let i = 0; i < d.length; i += 4) if (lum(d, i) < white * 0.6) dark++;
  return dark / (d.length / 4);
}

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

const mimeOf = (b: Uint8Array) =>
  b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[8] === 0x57 && b[9] === 0x45 ? 'image/webp' : '';

/** A picture file as a blank's attributes (big pictures brought down to 3500 px). */
export async function blankFrom(bytes: Uint8Array, fileName: string): Promise<BlankAttrs> {
  const file = new Blob([new Uint8Array(bytes)], { type: mimeOf(bytes) });
  const { data, w, h, canvas, whole } = await pixels(file);
  // Kept as it came, unless it is too big (then brought down, as PNG).
  const src = await toDataUrl(whole && file.type ? file : await canvas.convertToBlob({ type: 'image/png' }));
  return { src, name: fileName.replace(/\.[^.]+$/, '') || 'Бланк', w, h, white: paperWhite(data) };
}

const pictures = new Map<string, Promise<string>>();

/** The task as a black-and-white laser printer prints it (data URL, PNG): grey levels, the paper white. */
export function tonerPicture(a: Pick<BlankAttrs, 'src' | 'white'>): Promise<string> {
  const key = `${a.white}|${a.src.length}|${a.src.slice(-64)}`;
  let hit = pictures.get(key);
  if (!hit) {
    hit = (async () => {
      const { data, w, h } = await pixels(a.src);
      const out = new ImageData(w, h);
      for (let i = 0; i < data.length; i += 4) {
        const g = Math.round(255 * Math.min(1, lum(data, i) / (a.white * 0.94)));
        out.data[i] = out.data[i + 1] = out.data[i + 2] = g;
        out.data[i + 3] = 255;
      }
      const c = new OffscreenCanvas(w, h);
      c.getContext('2d')!.putImageData(out, 0, 0);
      return toDataUrl(await c.convertToBlob({ type: 'image/png' }));
    })();
    hit.catch(() => pictures.delete(key));
    pictures.set(key, hit);
    if (pictures.size > 8) pictures.delete(pictures.keys().next().value!);
  }
  return hit;
}

/** The block in the editor: an empty sheet's worth of room (the task itself is drawn on the sheet under it). */
export class BlankView implements NodeView {
  dom: HTMLElement;
  constructor(
    private node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('figure');
    this.dom.className = 'blank';
    this.dom.contentEditable = 'false';
    const tag = document.createElement('span');
    tag.className = 'blank-tag';
    tag.textContent = `Бланк · ${node.attrs.name}`;
    this.dom.append(tag);
    this.dom.addEventListener('mousedown', (e) => {
      // A click on the task picks it (Delete takes it away); drawings over it take their own clicks.
      if ((e.target as HTMLElement).closest('figure.sketch')) return;
      const pos = getPos();
      if (pos === undefined) return;
      e.preventDefault();
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
      view.focus();
    });
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    return true;
  }
  selectNode() {
    this.dom.classList.add('picked');
  }
  deselectNode() {
    this.dom.classList.remove('picked');
  }
  stopEvent() {
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

/** A blank on a sheet of its own at the caret, and a line after it to go on writing. */
export function insertBlank(view: EditorView, attrs: BlankAttrs) {
  const { state } = view;
  const $from = state.selection.$from;
  const node = state.schema.nodes.blank.create(attrs);
  const empty = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
  let tr;
  let pos: number;
  if (empty && $from.depth) {
    pos = $from.before();
    tr = state.tr.replaceWith(pos, $from.after(), node);
  } else {
    pos = $from.depth ? $from.after() : $from.pos;
    tr = state.tr.insert(pos, node);
  }
  const after = pos + node.nodeSize;
  // A line of its own under the task (the text after it stays after it: the next page of a task goes right here too).
  const next = after < tr.doc.content.size ? tr.doc.resolve(after).nodeAfter : null;
  if (!next || next.type.name !== 'paragraph' || next.content.size > 0) tr.insert(after, state.schema.nodes.paragraph.create());
  // Writing goes on under the task, and the screen goes there.
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  view.dispatch(tr.scrollIntoView());
}

/** The nearest blank before a position (the sheet a НаБланке drawing goes onto), or null. */
export function blankBefore(doc: PMNode, pos: number): number | null {
  let found: number | null = null;
  doc.forEach((n, p) => {
    if (p < pos && n.type.name === 'blank') found = p;
  });
  return found;
}
