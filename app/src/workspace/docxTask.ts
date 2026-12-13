// A task sent as a Word file (.docx): its pages are laid out roughly the way Word
// would, then drawn as pictures — the same result as the PDF path in pdfTask.ts.
// No libraries: a small ZIP reader, OOXML → HTML (with OMML equations), layout in a
// hidden shadow DOM, page split by measured blocks, each page drawn through an SVG
// <foreignObject> onto a canvas.

import { wmfToPng } from './wmf';

/** More pages than this is a book, not a task: the first ones are taken. */
const MAX_PAGES = 30;
/** The long side of a page's picture, px (as for PDF pages). */
const LONG_SIDE = 2900;
const SVG_NS = 'http://www.w3.org/2000/svg';

type PagePng = { png: Uint8Array; page: number; pages: number };

// ---------------------------------------------------------------- ZIP

type ZipEntry = { method: number; csize: number; offset: number };

function zipEntries(b: Uint8Array): Map<string, ZipEntry> | null {
  if (b.length < 22) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count && p + 46 <= b.length; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nl)).replace(/\\/g, '/').replace(/^\//, '');
    out.set(name.toLowerCase(), { method: dv.getUint16(p + 10, true), csize: dv.getUint32(p + 20, true), offset: dv.getUint32(p + 42, true) });
    p += 46 + nl + xl + cl;
  }
  return out;
}

async function zipRead(b: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new Error('docx: broken zip');
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = b.slice(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new Error(`docx: zip method ${e.method}`);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const isZip = (b?: Uint8Array) => !!b && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

export const isDocx = (name: string, bytes?: Uint8Array) => {
  if (/\.(docx|docm|dotx|dotm)$/i.test(name)) return true;
  if (!isZip(bytes)) return false;
  try {
    return !!zipEntries(bytes!)?.has('word/document.xml');
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------- XML helpers

const NS_PREFIX: [string, string][] = [
  ['wordprocessingml/2006/main', 'w'], ['wordprocessingml/main', 'w'],
  ['officeDocument/2006/math', 'm'], ['officeDocument/math', 'm'],
  ['wordprocessingDrawing', 'wp'], ['drawingml/2006/main', 'a'], ['drawingml/main', 'a'],
  ['drawingml/2006/picture', 'pic'], ['drawingml/picture', 'pic'],
  ['officeDocument/2006/relationships', 'r'], ['officeDocument/relationships', 'r'],
  ['urn:schemas-microsoft-com:vml', 'v'], ['urn:schemas-microsoft-com:office:office', 'o'],
  ['markup-compatibility', 'mc'], ['wordprocessingShape', 'wps'], ['wordprocessingGroup', 'wpg'], ['wordprocessingCanvas', 'wpc'],
];
const nsCache = new Map<string, string>();
/** 'w:p', 'm:f', … whatever prefix the file itself uses. */
function k(el: Element): string {
  const ns = el.namespaceURI;
  if (!ns) return (el.prefix ?? '') + ':' + el.localName;
  let p = nsCache.get(ns);
  if (p === undefined) {
    p = NS_PREFIX.find(([s]) => ns.includes(s))?.[1] ?? (el.prefix ?? '');
    nsCache.set(ns, p);
  }
  return p + ':' + el.localName;
}
const kids = (el: Element | null | undefined): Element[] => (el ? Array.from(el.children) : []);
const child = (el: Element | null | undefined, key: string): Element | null => kids(el).find((c) => k(c) === key) ?? null;
function desc(el: Element | null | undefined, key: string): Element | null {
  if (!el) return null;
  for (const d of Array.from(el.getElementsByTagNameNS('*', key.slice(key.indexOf(':') + 1)))) if (k(d) === key) return d;
  return null;
}
function at(el: Element | null | undefined, name: string): string | null {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === name) return a.value;
  return null;
}
const val = (el: Element | null | undefined) => at(el, 'val');
const num = (s: string | null | undefined, d: number) => {
  const n = s == null ? NaN : parseFloat(s);
  return Number.isFinite(n) ? n : d;
};
/** A w:b-like toggle: present and not switched off. */
const on = (el: Element | null) => !!el && !/^(0|false|off|none)$/i.test(val(el) ?? '');

// ---------------------------------------------------------------- properties

type RP = {
  b?: boolean; i?: boolean; u?: boolean; strike?: boolean; sz?: number; color?: string; font?: string;
  vert?: string; caps?: boolean; smallCaps?: boolean; hl?: string; hidden?: boolean; spacing?: number;
};
type Tab = { pos: number; align: string; leader?: string }; // pos in px from the paragraph's left edge
type PP = {
  jc?: string; left?: number; right?: number; first?: number; hanging?: number; before?: number; after?: number;
  line?: number; rule?: string; numId?: string; ilvl?: number; breakBefore?: boolean; contextual?: boolean;
  keepNext?: boolean; shd?: string; bdr?: Record<string, string>; tabs?: Tab[];
};
type Borders = Record<string, string>;
type Mar = { t?: number; r?: number; b?: number; l?: number };
type Style = { type: string; based?: string; pp: PP; rp: RP; borders: Borders; mar: Mar };
type Level = { start: number; fmt: string; text: string; suff: string; pp: PP; rp: RP };

const HIGHLIGHT: Record<string, string> = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
};

const color = (v: string | null) => (!v || v === 'auto' ? undefined : /^[0-9a-f]{6}$/i.test(v) ? '#' + v : v);

/** A border element (w:top, w:insideH, …) as CSS. */
function border(el: Element | null): string | undefined {
  if (!el) return undefined;
  const v = val(el) ?? 'single';
  if (v === 'none' || v === 'nil') return 'none';
  const style = v === 'double' ? 'double' : /dot/i.test(v) ? 'dotted' : /dash/i.test(v) ? 'dashed' : 'solid';
  const w = Math.max(style === 'double' ? 3 : 1, num(at(el, 'sz'), 4) / 6);
  return `${w.toFixed(2)}px ${style} ${color(at(el, 'color')) ?? '#000'}`;
}
function borders(el: Element | null): Borders {
  const out: Borders = {};
  for (const c of kids(el)) {
    const b = border(c);
    if (!b) continue;
    const n = c.localName === 'start' ? 'left' : c.localName === 'end' ? 'right' : c.localName;
    out[n] = b;
  }
  return out;
}
function margins(el: Element | null): Mar {
  const out: Mar = {};
  for (const c of kids(el)) {
    const w = num(at(c, 'w'), NaN);
    if (!Number.isFinite(w)) continue;
    const n = c.localName;
    if (n === 'top') out.t = w;
    else if (n === 'bottom') out.b = w;
    else if (n === 'left' || n === 'start') out.l = w;
    else if (n === 'right' || n === 'end') out.r = w;
  }
  return out;
}

function mergeRP(...rs: (RP | undefined)[]): RP {
  return Object.assign({}, ...rs.filter(Boolean));
}
function mergePP(...ps: (PP | undefined)[]): PP {
  const out: PP = {};
  for (const p of ps) {
    if (!p) continue;
    const { tabs, bdr, ...rest } = p;
    Object.assign(out, rest);
    if (bdr) out.bdr = { ...out.bdr, ...bdr };
    if (tabs) {
      const clear = new Set(tabs.filter((t) => t.align === 'clear').map((t) => Math.round(t.pos)));
      out.tabs = [...(out.tabs ?? []).filter((t) => !clear.has(Math.round(t.pos))), ...tabs.filter((t) => t.align !== 'clear')]
        .sort((a, b) => a.pos - b.pos);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the package

type Img = { url: string; ok: boolean };

class Pkg {
  styles = new Map<string, Style>();
  defRP: RP = { sz: 20, font: 'Times New Roman' };
  defPP: PP = {};
  defPara?: string;
  defTable?: string;
  abstract = new Map<string, Level[]>();
  nums = new Map<string, { abs: string; starts: Map<number, number> }>();
  images = new Map<string, Img>();
  major = 'Calibri Light';
  minor = 'Calibri';
  defTab = 48;
  private resolved = new Map<string, Style>();

  constructor(private bytes: Uint8Array, private entries: Map<string, ZipEntry>) {}

  async read(path: string): Promise<Uint8Array | null> {
    const e = this.entries.get(path.toLowerCase());
    return e ? zipRead(this.bytes, e) : null;
  }
  async xml(path: string): Promise<Document | null> {
    const b = await this.read(path);
    if (!b) return null;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(b), 'application/xml');
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  }

  themeFont(v: string | null) {
    return v ? (v.startsWith('major') ? this.major : this.minor) : undefined;
  }

  parseRP(rPr: Element | null): RP {
    const r: RP = {};
    for (const c of kids(rPr)) {
      switch (k(c)) {
        case 'w:b': r.b = on(c); break;
        case 'w:i': r.i = on(c); break;
        case 'w:caps': r.caps = on(c); break;
        case 'w:smallCaps': r.smallCaps = on(c); break;
        case 'w:strike': case 'w:dstrike': r.strike = on(c); break;
        case 'w:vanish': r.hidden = on(c); break;
        case 'w:u': r.u = (val(c) ?? 'single') !== 'none'; break;
        case 'w:sz': r.sz = num(val(c), 20); break;
        case 'w:color': r.color = color(val(c)) ?? '#000'; break;
        case 'w:vertAlign': r.vert = val(c) ?? undefined; break;
        case 'w:highlight': r.hl = HIGHLIGHT[val(c) ?? ''] ?? undefined; break;
        case 'w:shd': { const f = color(at(c, 'fill')); if (f) r.hl = f; break; }
        case 'w:spacing': r.spacing = num(val(c), 0); break;
        case 'w:rFonts': {
          const f = at(c, 'hAnsi') ?? at(c, 'ascii') ?? this.themeFont(at(c, 'hAnsiTheme') ?? at(c, 'asciiTheme')) ?? at(c, 'cs');
          if (f) r.font = f;
          break;
        }
      }
    }
    return r;
  }

  parsePP(pPr: Element | null): PP {
    const p: PP = {};
    for (const c of kids(pPr)) {
      switch (k(c)) {
        case 'w:jc': p.jc = val(c) ?? undefined; break;
        case 'w:ind': {
          const l = at(c, 'left') ?? at(c, 'start'), r = at(c, 'right') ?? at(c, 'end');
          if (l != null) p.left = num(l, 0);
          if (r != null) p.right = num(r, 0);
          if (at(c, 'hanging') != null) { p.hanging = num(at(c, 'hanging'), 0); p.first = 0; }
          if (at(c, 'firstLine') != null) { p.first = num(at(c, 'firstLine'), 0); p.hanging = 0; }
          break;
        }
        case 'w:spacing': {
          if (/^(1|true|on)$/.test(at(c, 'beforeAutospacing') ?? '')) p.before = 280;
          else if (at(c, 'before') != null) p.before = num(at(c, 'before'), 0);
          if (/^(1|true|on)$/.test(at(c, 'afterAutospacing') ?? '')) p.after = 280;
          else if (at(c, 'after') != null) p.after = num(at(c, 'after'), 0);
          if (at(c, 'line') != null) { p.line = num(at(c, 'line'), 240); p.rule = at(c, 'lineRule') ?? 'auto'; }
          break;
        }
        case 'w:numPr': {
          const id = val(child(c, 'w:numId')), lvl = val(child(c, 'w:ilvl'));
          if (id != null) p.numId = id;
          if (lvl != null) p.ilvl = num(lvl, 0);
          break;
        }
        case 'w:pageBreakBefore': p.breakBefore = on(c); break;
        case 'w:contextualSpacing': p.contextual = on(c); break;
        case 'w:keepNext': p.keepNext = on(c); break;
        case 'w:shd': { const f = color(at(c, 'fill')); if (f) p.shd = f; break; }
        case 'w:pBdr': p.bdr = borders(c); break;
        case 'w:tabs':
          p.tabs = kids(c).map((t) => ({ pos: num(at(t, 'pos'), 0) / 15, align: val(t) ?? 'left', leader: at(t, 'leader') ?? undefined }));
          break;
      }
    }
    return p;
  }

  async load(): Promise<Document> {
    const doc = await this.xml('word/document.xml');
    if (!doc) throw new Error('docx: no word/document.xml');
    const theme = await this.xml('word/theme/theme1.xml');
    if (theme) {
      const face = (key: string) => at(child(desc(theme.documentElement, key), 'a:latin'), 'typeface');
      this.major = face('a:majorFont') || this.major;
      this.minor = face('a:minorFont') || this.minor;
    }
    const settings = await this.xml('word/settings.xml');
    const dt = num(val(desc(settings?.documentElement, 'w:defaultTabStop')), 720);
    if (dt > 0) this.defTab = dt / 15;

    const styles = await this.xml('word/styles.xml');
    if (styles) {
      const dd = desc(styles.documentElement, 'w:docDefaults');
      this.defRP = mergeRP(this.defRP, this.parseRP(desc(child(dd, 'w:rPrDefault'), 'w:rPr')));
      this.defPP = this.parsePP(desc(child(dd, 'w:pPrDefault'), 'w:pPr'));
      for (const s of kids(styles.documentElement).filter((e) => k(e) === 'w:style')) {
        const id = at(s, 'styleId');
        if (!id) continue;
        const type = at(s, 'type') ?? 'paragraph';
        const tblPr = child(s, 'w:tblPr');
        this.styles.set(id, {
          type,
          based: val(child(s, 'w:basedOn')) ?? undefined,
          pp: this.parsePP(child(s, 'w:pPr')),
          rp: this.parseRP(child(s, 'w:rPr')),
          borders: borders(child(tblPr, 'w:tblBorders')),
          mar: margins(child(tblPr, 'w:tblCellMar')),
        });
        if (/^(1|true|on)$/.test(at(s, 'default') ?? '')) {
          if (type === 'paragraph') this.defPara = id;
          if (type === 'table') this.defTable = id;
        }
      }
    }

    const numbering = await this.xml('word/numbering.xml');
    if (numbering) {
      for (const a of kids(numbering.documentElement)) {
        if (k(a) === 'w:abstractNum') {
          const lv: Level[] = [];
          for (const l of kids(a).filter((e) => k(e) === 'w:lvl')) {
            lv[num(at(l, 'ilvl'), 0)] = {
              start: num(val(child(l, 'w:start')), 1),
              fmt: val(child(l, 'w:numFmt')) ?? 'decimal',
              text: val(child(l, 'w:lvlText')) ?? '',
              suff: val(child(l, 'w:suff')) ?? 'tab',
              pp: this.parsePP(child(l, 'w:pPr')),
              rp: this.parseRP(child(l, 'w:rPr')),
            };
          }
          this.abstract.set(at(a, 'abstractNumId') ?? '', lv);
        } else if (k(a) === 'w:num') {
          const starts = new Map<number, number>();
          for (const o of kids(a).filter((e) => k(e) === 'w:lvlOverride')) {
            const s = val(child(o, 'w:startOverride'));
            if (s != null) starts.set(num(at(o, 'ilvl'), 0), num(s, 1));
          }
          this.nums.set(at(a, 'numId') ?? '', { abs: val(child(a, 'w:abstractNumId')) ?? '', starts });
        }
      }
    }

    // Pictures the text refers to, as data: URLs (the page picture can't load anything else).
    const rels = await this.xml('word/_rels/document.xml.rels');
    for (const r of kids(rels?.documentElement)) {
      if (!/\/image$/.test(at(r, 'Type') ?? '') || at(r, 'TargetMode') === 'External') continue;
      const target = at(r, 'Target') ?? '';
      const path = target.startsWith('/') ? target.slice(1) : normPath('word/' + target);
      const bytes = await this.read(path).catch(() => null);
      if (bytes) this.images.set(at(r, 'Id') ?? '', await imageUrl(bytes));
    }
    return doc;
  }

  /** A style with everything it inherits. */
  style(id: string | null | undefined): Style | undefined {
    if (!id) return undefined;
    const hit = this.resolved.get(id);
    if (hit) return hit;
    const own = this.styles.get(id);
    if (!own) return undefined;
    this.resolved.set(id, own); // guards basedOn loops
    const base = own.based && own.based !== id ? this.style(own.based) : undefined;
    const s: Style = base
      ? { type: own.type, pp: mergePP(base.pp, own.pp), rp: mergeRP(base.rp, own.rp), borders: { ...base.borders, ...own.borders }, mar: { ...base.mar, ...own.mar } }
      : own;
    this.resolved.set(id, s);
    return s;
  }

  level(numId: string, ilvl: number): Level | undefined {
    const n = this.nums.get(numId);
    const l = n && this.abstract.get(n.abs)?.[ilvl];
    if (!l) return undefined;
    const s = n.starts.get(ilvl);
    return s != null ? { ...l, start: s } : l;
  }
}

function normPath(p: string) {
  const out: string[] = [];
  for (const s of p.split('/')) {
    if (s === '..') out.pop();
    else if (s && s !== '.') out.push(s);
  }
  return out.join('/');
}

function b64(u8: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function imageMime(b: Uint8Array): string | null {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'image/webp';
  const head = new TextDecoder().decode(b.subarray(0, 256));
  if (/<svg[\s>]/.test(head) || /^\s*<\?xml/.test(head)) return 'image/svg+xml';
  return null;
}

async function imageUrl(bytes: Uint8Array): Promise<Img> {
  const mime = imageMime(bytes);
  if (mime) return { url: `data:${mime};base64,${b64(bytes)}`, ok: true };
  // Old equations (Equation 3.0, MathType) come as WMF, which browsers can't show: drawn here.
  const wmf = await wmfToPng(bytes).catch(() => null);
  return wmf ? { url: wmf, ok: true } : { url: '', ok: false };
}

// ---------------------------------------------------------------- small DOM helpers

function h(tag: string, cls?: string, css?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (css) e.style.cssText = css;
  return e;
}
const px = (tw: number) => `${(tw / 15).toFixed(2)}px`;

const SANS = /arial|calibri|helvetica|verdana|tahoma|segoe|sans|candara|corbel|franklin|century gothic|trebuchet/i;
const fontCss = (f?: string) => (f ? `'${f.replace(/'/g, '')}', ${SANS.test(f) ? "'Arial', sans-serif" : "'Times New Roman', serif"}` : "'Times New Roman', serif");

/** CSS line height of Word's "single" line, per em, for common fonts. */
const LINE_FACTOR: [RegExp, number][] = [
  [/calibri/i, 1.22], [/cambria/i, 1.17], [/times/i, 1.15], [/arial/i, 1.15], [/verdana/i, 1.215],
  [/segoe/i, 1.33], [/georgia/i, 1.136], [/courier/i, 1.133], [/tahoma/i, 1.207],
];
const lineFactor = (f?: string) => LINE_FACTOR.find(([re]) => re.test(f ?? ''))?.[1] ?? 1.17;

function runCss(rp: RP): string {
  const sz = (rp.sz ?? 20) / 2;
  const s = [`font-family:${fontCss(rp.font)}`, `font-size:${rp.vert === 'superscript' || rp.vert === 'subscript' ? sz * 0.65 : sz}pt`];
  s.push(`font-weight:${rp.b ? 'bold' : 'normal'}`, `font-style:${rp.i ? 'italic' : 'normal'}`);
  const deco = [rp.u && 'underline', rp.strike && 'line-through'].filter(Boolean).join(' ');
  if (deco) s.push(`text-decoration:${deco}`);
  if (rp.color) s.push(`color:${rp.color}`);
  if (rp.vert === 'superscript') s.push('vertical-align:super');
  if (rp.vert === 'subscript') s.push('vertical-align:sub');
  if (rp.hl) s.push(`background-color:${rp.hl}`);
  if (rp.caps) s.push('text-transform:uppercase');
  if (rp.smallCaps) s.push('font-variant:small-caps');
  if (rp.spacing) s.push(`letter-spacing:${px(rp.spacing)}`);
  return s.join(';');
}

// Symbol font (old documents): code → Unicode.
const SYMBOL: Record<number, string> = {
  0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2a: '∗', 0x2d: '−', 0x40: '≅', 0x5c: '∴', 0x5e: '⊥', 0x60: '‾',
  0xa2: '′', 0xa3: '≤', 0xa5: '∞', 0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±',
  0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈',
  0xbc: '…', 0xc5: '⊕', 0xc4: '⊗', 0xc6: '∅', 0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄', 0xcc: '⊂',
  0xcd: '⊆', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅', 0xd8: '¬', 0xd9: '∧',
  0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓', 0xe5: '∑', 0xf2: '∫', 0xe1: '〈', 0xf1: '〉',
};
const GREEK = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
const greek = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
function symbolChar(code: number): string {
  const c = code >= 0xf000 ? code - 0xf000 : code;
  if (c >= 0x41 && c <= 0x5a) return GREEK[c - 0x41];
  if (c >= 0x61 && c <= 0x7a) return greek[c - 0x61];
  return SYMBOL[c] ?? (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '•');
}
const BULLETS: Record<string, string> = { '': '•', '': '▪', '': '❖', '': '➢', '': '✓', '': '□', '': '□', '': '–', '': '➔' };
const bulletText = (s: string, font?: string) =>
  Array.from(s).map((c) => BULLETS[c] ?? (c.charCodeAt(0) >= 0xf000 ? '•' : c === 'o' && /courier/i.test(font ?? '') ? '◦' : c)).join('');

// ---------------------------------------------------------------- numbering formats

function roman(n: number) {
  const t: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let s = '';
  for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
  return s;
}
const letters = (n: number, abc: string) => abc[(n - 1) % abc.length].repeat(Math.floor((n - 1) / abc.length) + 1);
const LATIN = 'abcdefghijklmnopqrstuvwxyz';
const CYR = 'абвгдежзиклмнопрстуфхцчшщэюя';
function numText(n: number, fmt: string) {
  switch (fmt) {
    case 'lowerLetter': return letters(n, LATIN);
    case 'upperLetter': return letters(n, LATIN).toUpperCase();
    case 'lowerRoman': return roman(n).toLowerCase();
    case 'upperRoman': return roman(n);
    case 'russianLower': return letters(n, CYR);
    case 'russianUpper': return letters(n, CYR).toUpperCase();
    case 'decimalZero': return n < 10 ? '0' + n : String(n);
    case 'none': case 'bullet': return '';
    default: return String(n);
  }
}

// ---------------------------------------------------------------- math tables

const FUNCS = new Set(['sin', 'cos', 'tan', 'tg', 'ctg', 'cot', 'sec', 'csc', 'cosec', 'arcsin', 'arccos', 'arctan', 'arctg', 'arcctg',
  'sinh', 'cosh', 'tanh', 'sh', 'ch', 'th', 'cth', 'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'rang', 'rank',
  'deg', 'dim', 'ker', 'arg', 'mod', 'gcd', 'sgn', 'tr', 'Re', 'Im', 'grad', 'div', 'rot', 'pr', 'const']);
const REL = '=<>≤≥≠≈≡∼≃≅→←↔⇒⇐⇔∈∉∋⊂⊃⊆⊇∥⊥⟹⟸⟺↦';
const BIN = '+−±∓×·∙÷∗∘∩∪⊕⊗∖';
const DRAWN = new Set(['(', ')', '[', ']', '{', '}', '|', '‖', '⟨', '⟩', '〈', '〉', '⌊', '⌋', '⌈', '⌉']);
const MIRROR: Record<string, string> = { ')': '(', ']': '[', '}': '{', '⟩': '⟨', '〉': '〈', '⌋': '⌊', '⌉': '⌈' };
const ACCENT_TEXT: Record<string, string> = {
  '̂': 'ˆ', '̃': '˜', '̇': '˙', '̈': '¨', '̌': 'ˇ', '̆': '˘', '́': 'ˊ', '̀': 'ˋ', '⃛': '⃛',
};

/** Latin and lowercase Greek in math italic, as Word draws them (Cambria Math has these). */
function mathItalic(c: string): string | null {
  const n = c.codePointAt(0)!;
  if (n >= 65 && n <= 90) return String.fromCodePoint(0x1d434 + n - 65);
  if (n >= 97 && n <= 122) return n === 104 ? 'ℎ' : String.fromCodePoint(0x1d44e + n - 97);
  if (n >= 0x3b1 && n <= 0x3c9) return String.fromCodePoint(0x1d6fc + n - 0x3b1);
  return null;
}

/** A stretchy delimiter as an SVG path, `x0`..`x0 + w` wide, `hgt` tall. */
function delimPath(c: string, x0: number, w: number, hgt: number): string {
  const base = MIRROR[c] ?? c;
  const X = MIRROR[c] ? (u: number) => (x0 + w - u * w).toFixed(2) : (u: number) => (x0 + u * w).toFixed(2);
  const t = 1.5, b = (hgt - 1.5).toFixed(2), m = (hgt / 2).toFixed(2);
  switch (base) {
    case '(': return `M${X(0.85)} ${t}Q${X(0.05)} ${m} ${X(0.85)} ${b}`;
    case '[': return `M${X(0.85)} ${t}H${X(0.3)}V${b}H${X(0.85)}`;
    case '{': {
      const r = Math.min(w * 0.35, hgt / 8), mm = hgt / 2;
      return `M${X(0.9)} ${t}Q${X(0.45)} ${t} ${X(0.45)} ${(t + r).toFixed(2)}V${(mm - r).toFixed(2)}Q${X(0.45)} ${m} ${X(0.05)} ${m}`
        + `Q${X(0.45)} ${m} ${X(0.45)} ${(mm + r).toFixed(2)}V${(hgt - 1.5 - r).toFixed(2)}Q${X(0.45)} ${b} ${X(0.9)} ${b}`;
    }
    case '⟨': case '〈': return `M${X(0.85)} ${t}L${X(0.15)} ${m}L${X(0.85)} ${b}`;
    case '⌊': return `M${X(0.35)} ${t}V${b}H${X(0.9)}`;
    case '⌈': return `M${X(0.9)} ${t}H${X(0.35)}V${b}`;
    case '‖': return `M${X(0.3)} ${t}V${b}M${X(0.7)} ${t}V${b}`;
    default: return `M${X(0.5)} ${t}V${b}`;
  }
}

function svgOver(host: HTMLElement, w: number, hgt: number, d: string, sw: number) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', w.toFixed(2));
  svg.setAttribute('height', hgt.toFixed(2));
  svg.setAttribute('viewBox', `0 0 ${w.toFixed(2)} ${hgt.toFixed(2)}`);
  svg.setAttribute('style', 'position:absolute;left:0;top:0;overflow:visible');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', sw.toFixed(2));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  host.append(svg);
}
const fontPx = (el: Element) => parseFloat(getComputedStyle(el).fontSize) || 14;

// ---------------------------------------------------------------- CSS of the page

const CSS = `
:host{all:initial}
.sec,.pg{font-family:'Times New Roman',serif;font-size:10pt;line-height:1.15;color:#000;text-align:left;font-kerning:normal;font-variant-ligatures:common-ligatures}
.sec{position:relative;margin-bottom:40px}
.pg{position:relative;overflow:hidden;background:#fff}
.tx{position:absolute;clip-path:inset(0 -3000px)}
.p{display:flow-root;white-space:pre-wrap;overflow-wrap:break-word;margin:0}
.tb{display:inline-block;height:0;vertical-align:-.15em;white-space:pre;text-indent:0}
.brk{height:0}
.t{border-collapse:collapse;table-layout:fixed;border-spacing:0}
.t td{vertical-align:top;overflow-wrap:break-word;padding:0}
.bx{display:inline-block;vertical-align:top;text-indent:0;white-space:normal}
.m{font-family:'Cambria Math','Times New Roman',serif;font-style:normal;font-weight:normal;white-space:normal;text-indent:0;text-decoration:none}
.dm{display:block;text-indent:0;margin:.1em 0}
.mo{padding:0 .2em}
.ml{padding:0 .28em}
.mf{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;white-space:nowrap;margin:0 .1em}
.mf>span{display:block;padding:0 .12em}
.mf>.mn{border-bottom:1px solid currentColor;padding-bottom:.05em}
.mf.nb>.mn{border-bottom:0}
.mf>.md{padding-top:.05em}
.mup{font-size:max(70%,7pt);vertical-align:.6em;white-space:nowrap}
.mlo{font-size:max(70%,7pt);vertical-align:-.32em;white-space:nowrap}
.mss{display:inline-flex;flex-direction:column;font-size:max(70%,7pt);line-height:.96;vertical-align:.6em;white-space:nowrap}
.mw{position:relative;display:inline-block;white-space:nowrap}
.mrad{padding-left:.72em;padding-top:.12em}
.mdeg{font-size:max(55%,6pt);vertical-align:.95em;margin-right:-.5em;white-space:nowrap}
.macc{padding-top:.3em;line-height:1}
.mny{display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;line-height:1.05;margin:0 .1em;white-space:nowrap}
.mny>.mlim,.mnc{font-size:max(70%,7pt)}
.mbig{font-size:150%;line-height:1.1}
.mns{display:inline-flex;align-items:stretch;vertical-align:middle;margin-right:.1em;white-space:nowrap}
.mnc{display:flex;flex-direction:column;justify-content:space-between;line-height:1.05;margin-left:.05em}
.mm{display:inline-table;vertical-align:middle;border-collapse:collapse;margin:0 .1em}
.mr{display:table-row}
.mc{display:table-cell;padding:.06em .4em;text-align:center;white-space:nowrap}
.meq{display:inline-flex;flex-direction:column;align-items:flex-start;vertical-align:middle;white-space:nowrap}
.mul{position:relative;display:inline-block;white-space:nowrap}
.mul>.mlx{position:absolute;left:-2em;right:-2em;text-align:center;font-size:max(70%,7pt);line-height:1.05}
.mbb{display:inline-block;border:1px solid currentColor;padding:.05em .15em}
`;

// ---------------------------------------------------------------- conversion

type Para = { out: HTMLElement[]; cur: HTMLElement; make: () => HTMLElement; has: boolean; broke: boolean };
type TabRec = { el: HTMLElement; para: HTMLElement; stops: Tab[]; indent: number; hang: boolean };

const breakMarker = () => h('div', 'brk');

class Conv {
  tabs: TabRec[] = [];
  /** Post-layout drawings (stretchy brackets, radicals, arrows): run once the layout is there. */
  fixes: (() => void)[] = [];
  private counters = new Map<string, number[]>();
  private field: string[] = [];
  private last: { el: HTMLElement; sid?: string; contextual?: boolean; after: number } | null = null;

  constructor(private pkg: Pkg) {}

  // ---- blocks

  blocks(els: Element[], out: HTMLElement[], tstyle?: Style) {
    for (const el of els) {
      switch (k(el)) {
        case 'w:p': this.para(el, out, tstyle); break;
        case 'w:tbl': out.push(this.table(el)); this.last = null; break;
        case 'w:sdt': this.blocks(kids(child(el, 'w:sdtContent')), out, tstyle); break;
        case 'w:customXml': case 'w:ins': case 'w:moveTo': this.blocks(kids(el), out, tstyle); break;
        case 'mc:AlternateContent': this.blocks(kids(child(el, 'mc:Choice') ?? child(el, 'mc:Fallback')), out, tstyle); break;
      }
    }
  }

  /** A fresh container (cell, text box): contextual spacing doesn't reach across. */
  inner(els: Element[], tstyle?: Style): HTMLElement[] {
    const saved = this.last;
    this.last = null;
    const out: HTMLElement[] = [];
    this.blocks(els, out, tstyle);
    this.last = saved;
    return out;
  }

  private para(p: Element, out: HTMLElement[], tstyle?: Style) {
    const pkg = this.pkg;
    const pPr = child(p, 'w:pPr');
    const sid = val(child(pPr, 'w:pStyle')) ?? pkg.defPara;
    const st = pkg.style(sid);
    const direct = pkg.parsePP(pPr);
    let pp = mergePP(pkg.defPP, tstyle?.pp, st?.pp);
    const rp = mergeRP(pkg.defRP, tstyle?.rp, st?.rp);
    const numId = direct.numId ?? pp.numId;
    const ilvl = direct.ilvl ?? pp.ilvl ?? 0;
    const lvl = numId && numId !== '0' ? pkg.level(numId, ilvl) : undefined;
    pp = mergePP(pp, lvl?.pp, direct);
    const mark = mergeRP(rp, pkg.parseRP(child(pPr, 'w:rPr')));

    // Spacing between same-style paragraphs may be switched off.
    let before = pp.before ?? 0;
    const after = pp.after ?? 0;
    if (this.last && this.last.sid === sid) {
      if (this.last.contextual) this.last.el.style.paddingBottom = '0px';
      if (pp.contextual) before = 0;
    }

    const left = pp.left ?? 0, right = pp.right ?? 0;
    const indent = pp.hanging ? -pp.hanging : pp.first ?? 0;
    const lh = pp.rule === 'exact' || pp.rule === 'atLeast'
      ? px(pp.line ?? 240)
      : (lineFactor(mark.font) * (pp.line ?? 240) / 240).toFixed(3);
    const jc = pp.jc === 'both' || pp.jc === 'distribute' ? 'justify' : pp.jc === 'center' ? 'center'
      : pp.jc === 'right' || pp.jc === 'end' ? 'right' : 'left';
    const css = [
      `padding:${px(before)} ${px(right)} ${px(after)} ${px(left)}`, `text-indent:${px(indent)}`, `text-align:${jc}`,
      `line-height:${lh}`, `font-family:${fontCss(mark.font)}`, `font-size:${(mark.sz ?? 20) / 2}pt`,
    ];
    if (pp.shd) css.push(`background:${pp.shd}`);
    for (const side of ['top', 'bottom', 'left', 'right']) {
      const b = pp.bdr?.[side];
      if (b && b !== 'none') css.push(`border-${side}:${b}`);
    }
    if (pp.bdr?.top && pp.bdr.top !== 'none') css.push('padding-top:2px');
    const cssText = css.join(';');
    const make = () => {
      const d = h('div', 'p', cssText);
      if (pp.keepNext) d.dataset.kn = '1';
      return d;
    };

    if (pp.breakBefore) out.push(breakMarker());
    const ps: Para = { out, cur: make(), make, has: false, broke: false };

    if (lvl && numId) {
      const c = this.counters.get(numId) ?? [];
      c[ilvl] = c[ilvl] == null ? lvl.start : c[ilvl] + 1;
      c.length = ilvl + 1;
      this.counters.set(numId, c);
      const text = lvl.text.replace(/%(\d)/g, (_, d: string) => {
        const i = +d - 1;
        const l = pkg.level(numId, i);
        return numText(c[i] ?? l?.start ?? 1, l?.fmt ?? 'decimal');
      });
      const lrp = mergeRP(mark, lvl.rp, { u: false });
      if (/^(symbol|wingdings|webdings)/i.test(lrp.font ?? '')) lrp.font = mark.font;
      const s = h('span', '', runCss(lrp));
      s.textContent = lvl.fmt === 'bullet' ? bulletText(text, lvl.rp.font) : text;
      ps.cur.append(s);
      if (lvl.suff === 'tab') this.tab(ps, s, pp, false);
      else if (lvl.suff === 'space') s.append(' ');
      ps.has = true;
    }

    for (const c of kids(p)) if (k(c) !== 'w:pPr') this.inline(c, ps, rp, pp);

    if (ps.has || !ps.broke) {
      if (!ps.has) ps.cur.append(h('br'));
      else if (ps.cur.lastChild instanceof HTMLBRElement) ps.cur.append('​');
      out.push(ps.cur);
    }
    this.last = { el: ps.cur, sid, contextual: pp.contextual, after };
  }

  private pageBreak(ps: Para) {
    if (ps.has) ps.out.push(ps.cur);
    ps.out.push(breakMarker());
    ps.cur = ps.make();
    ps.has = false;
    ps.broke = true;
  }

  private tab(ps: Para, into: HTMLElement, pp: PP, underline: boolean) {
    const t = h('span', 'tb', 'width:48px');
    if (underline) t.style.borderBottom = '1px solid currentColor';
    into.append(t);
    this.tabs.push({ el: t, para: ps.cur, stops: pp.tabs ?? [], indent: (pp.left ?? 0) / 15, hang: !!pp.hanging });
    ps.has = true;
  }

  private inline(el: Element, ps: Para, rp: RP, pp: PP) {
    switch (k(el)) {
      case 'w:r': this.run(el, ps, rp, pp); break;
      case 'w:hyperlink': case 'w:ins': case 'w:smartTag': case 'w:customXml': case 'w:fldSimple':
      case 'w:moveTo': case 'w:dir': case 'w:bdo':
        for (const c of kids(el)) this.inline(c, ps, rp, pp);
        break;
      case 'w:sdt': for (const c of kids(child(el, 'w:sdtContent'))) this.inline(c, ps, rp, pp); break;
      case 'mc:AlternateContent': for (const c of kids(child(el, 'mc:Choice') ?? child(el, 'mc:Fallback'))) this.inline(c, ps, rp, pp); break;
      case 'm:oMathPara': {
        const jc = val(child(child(el, 'm:oMathParaPr'), 'm:jc')) ?? 'center';
        for (const m of kids(el).filter((c) => k(c) === 'm:oMath')) {
          const d = h('div', 'dm', `text-align:${jc === 'left' ? 'left' : jc === 'right' ? 'right' : 'center'}`);
          d.append(this.math(m, rp));
          ps.cur.append(d);
        }
        ps.has = true;
        break;
      }
      case 'm:oMath': ps.cur.append(this.math(el, rp)); ps.has = true; break;
    }
  }

  private run(r: Element, ps: Para, base: RP, pp: PP) {
    const pkg = this.pkg;
    const rPr = child(r, 'w:rPr');
    const rs = val(child(rPr, 'w:rStyle'));
    const rp = mergeRP(base, rs ? pkg.style(rs)?.rp : undefined, pkg.parseRP(rPr));
    const symbol = /^symbol$/i.test(rp.font ?? '');
    let span: HTMLElement | null = null;
    const sp = () => {
      if (!span) {
        span = h('span', '', runCss(symbol ? { ...rp, font: undefined } : rp));
        ps.cur.append(span);
      }
      return span;
    };
    for (const c of kids(r)) {
      const key = k(c);
      if (key === 'w:fldChar') {
        const t = at(c, 'fldCharType');
        if (t === 'begin') this.field.push('i');
        else if (t === 'separate' && this.field.length) this.field[this.field.length - 1] = 'r';
        else if (t === 'end') this.field.pop();
        continue;
      }
      if (this.field.at(-1) === 'i' || rp.hidden) continue;
      switch (key) {
        case 'w:t': {
          let t = c.textContent ?? '';
          if (symbol) t = Array.from(t).map((ch) => symbolChar(ch.codePointAt(0)!)).join('');
          if (t) { sp().append(t); ps.has = true; }
          break;
        }
        case 'w:tab': case 'w:ptab': this.tab(ps, sp(), pp, !!rp.u); break;
        case 'w:br': {
          if (at(c, 'type') === 'page') { this.pageBreak(ps); span = null; }
          else { sp().append(h('br')); ps.has = true; }
          break;
        }
        case 'w:cr': sp().append(h('br')); ps.has = true; break;
        case 'w:sym': {
          const code = parseInt(at(c, 'char') ?? '', 16);
          if (Number.isFinite(code)) {
            const f = at(c, 'font') ?? '';
            sp().append(/symbol/i.test(f) ? symbolChar(code) : /wingdings/i.test(f) ? bulletText(String.fromCharCode(code | 0xf000)) : String.fromCodePoint(code));
            ps.has = true;
          }
          break;
        }
        case 'w:noBreakHyphen': sp().append('‑'); ps.has = true; break;
        case 'w:softHyphen': sp().append('­'); break;
        case 'w:drawing': { const n = this.drawing(c); if (n) { sp().append(n); ps.has = true; } break; }
        case 'w:pict': case 'w:object': { const n = this.vml(c); if (n) { sp().append(n); ps.has = true; } break; }
        case 'mc:AlternateContent': {
          const alt = child(c, 'mc:Choice') ?? child(c, 'mc:Fallback');
          const d = desc(alt, 'w:drawing');
          const n = d ? this.drawing(d) : this.vml(alt!);
          if (n) { sp().append(n); ps.has = true; }
          break;
        }
      }
    }
  }

  // ---- pictures and text boxes

  private picture(id: string | null, w: number, hgt: number, crop?: Element | null): HTMLElement {
    const img = id ? this.pkg.images.get(id) : undefined;
    if (!img?.ok) return h('span', 'bx', `width:${w.toFixed(2)}px;height:${hgt.toFixed(2)}px`);
    const e = h('img', '', `width:${w.toFixed(2)}px;height:${hgt.toFixed(2)}px;vertical-align:baseline`);
    e.setAttribute('src', img.url);
    if (crop) {
      const c = (n: string) => num(at(crop, n), 0) / 1000;
      if (c('l') || c('t') || c('r') || c('b')) e.style.setProperty('object-view-box', `inset(${c('t')}% ${c('r')}% ${c('b')}% ${c('l')}%)`);
    }
    e.style.objectFit = 'fill';
    return e;
  }

  private textBox(content: Element, w: number): HTMLElement {
    const box = h('span', 'bx', `width:${w.toFixed(2)}px;padding:3.6px 7.2px;box-sizing:border-box`);
    box.append(...this.inner(kids(content)));
    return box;
  }

  private drawing(d: Element): HTMLElement | null {
    const box = child(d, 'wp:inline') ?? child(d, 'wp:anchor');
    if (!box) return null;
    const ext = child(box, 'wp:extent');
    const w = num(at(ext, 'cx'), 0) / 9525, hgt = num(at(ext, 'cy'), 0) / 9525;
    const blip = desc(box, 'a:blip');
    const tx = desc(box, 'w:txbxContent');
    let node: HTMLElement;
    if (blip) node = this.picture(at(blip, 'embed'), w, hgt, desc(box, 'a:srcRect'));
    else if (tx) node = this.textBox(tx, w);
    else node = h('span', 'bx', `width:${w.toFixed(2)}px;height:${hgt.toFixed(2)}px`);
    if (k(box) === 'wp:anchor') {
      const wrap = kids(box).find((c) => /^wp:wrap/.test(k(c)));
      const align = desc(child(box, 'wp:positionH'), 'wp:align')?.textContent ?? '';
      const wk = wrap ? k(wrap) : '';
      if (wk === 'wp:wrapTopAndBottom') {
        node.style.display = 'block';
        node.style.margin = align === 'center' ? '4px auto' : align === 'right' ? '4px 0 4px auto' : '4px 0';
      } else if (wk === 'wp:wrapSquare' || wk === 'wp:wrapTight' || wk === 'wp:wrapThrough') {
        node.style.cssFloat = align === 'right' ? 'right' : 'left';
        node.style.margin = align === 'right' ? '2px 0 2px 9px' : '2px 9px 2px 0';
      }
    }
    return node;
  }

  private vml(el: Element): HTMLElement | null {
    const shape = desc(el, 'v:shape') ?? desc(el, 'v:rect') ?? desc(el, 'v:roundrect');
    const style = at(shape, 'style') ?? '';
    const len = (name: string) => {
      const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)\\s*(pt|px|in|cm|mm)?`, 'i').exec(style);
      if (!m) return 0;
      const v = parseFloat(m[1]);
      return v * ({ pt: 4 / 3, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 }[(m[2] ?? 'px').toLowerCase()] ?? 1);
    };
    const w = len('width'), hgt = len('height');
    const data = desc(el, 'v:imagedata');
    if (data) return this.picture(at(data, 'id') ?? at(data, 'relid'), w, hgt);
    const tx = desc(el, 'w:txbxContent');
    if (tx) return this.textBox(tx, w || 200);
    return w && hgt ? h('span', 'bx', `width:${w.toFixed(2)}px;height:${hgt.toFixed(2)}px`) : null;
  }

  // ---- tables

  private table(tbl: Element): HTMLElement {
    const pkg = this.pkg;
    const tblPr = child(tbl, 'w:tblPr');
    const st = pkg.style(val(child(tblPr, 'w:tblStyle')) ?? pkg.defTable);
    const bd: Borders = { ...st?.borders, ...borders(child(tblPr, 'w:tblBorders')) };
    const mar: Mar = { t: 0, b: 0, l: 108, r: 108, ...st?.mar, ...margins(child(tblPr, 'w:tblCellMar')) };
    let grid = kids(child(tbl, 'w:tblGrid')).filter((c) => k(c) === 'w:gridCol').map((c) => num(at(c, 'w'), 0) / 15);

    type Cell = { tc: Element; col: number; span: number; vm: string | null };
    const rows: { tr: Element; cells: Cell[]; before: number }[] = [];
    const rowEls: Element[] = [];
    const collect = (parent: Element) => {
      for (const c of kids(parent)) {
        if (k(c) === 'w:tr') rowEls.push(c);
        else if (k(c) === 'w:sdt') collect(child(c, 'w:sdtContent') ?? c);
        else if (k(c) === 'w:customXml') collect(c);
      }
    };
    collect(tbl);
    for (const tr of rowEls) {
      const trPr = child(tr, 'w:trPr');
      const before = num(val(child(trPr, 'w:gridBefore')), 0);
      let col = before;
      const cells: Cell[] = [];
      const tcs: Element[] = [];
      const take = (parent: Element) => {
        for (const c of kids(parent)) {
          if (k(c) === 'w:tc') tcs.push(c);
          else if (k(c) === 'w:sdt') take(child(c, 'w:sdtContent') ?? c);
          else if (k(c) === 'w:customXml') take(c);
        }
      };
      take(tr);
      for (const tc of tcs) {
        const tcPr = child(tc, 'w:tcPr');
        const span = Math.max(1, num(val(child(tcPr, 'w:gridSpan')), 1));
        const vmEl = child(tcPr, 'w:vMerge');
        cells.push({ tc, col, span, vm: vmEl ? val(vmEl) ?? 'continue' : null });
        col += span;
      }
      rows.push({ tr, cells, before });
    }
    const ncols = Math.max(grid.length, ...rows.map((r) => r.cells.reduce((s, c) => Math.max(s, c.col + c.span), 0)));
    if (grid.length < ncols) {
      const first = rows[0]?.cells ?? [];
      const widths = first.map((c) => num(at(child(child(c.tc, 'w:tcPr'), 'w:tcW'), 'w'), 0) / 15);
      const fill = 600 / Math.max(1, ncols);
      grid = Array.from({ length: ncols }, (_, i) => grid[i] ?? (widths[i] || fill));
    }
    const total = grid.reduce((a, b) => a + b, 0);

    const table = h('table', 't', `width:${total.toFixed(2)}px`) as HTMLTableElement;
    const jc = val(child(tblPr, 'w:jc'));
    const ind = num(at(child(tblPr, 'w:tblInd'), 'w'), 0);
    if (jc === 'center') table.style.margin = '0 auto';
    else if (jc === 'right' || jc === 'end') table.style.marginLeft = 'auto';
    else if (ind) table.style.marginLeft = px(ind);
    const cg = h('colgroup');
    for (const w of grid) cg.append(h('col', '', `width:${w.toFixed(2)}px`));
    table.append(cg);
    const tbody = h('tbody');
    table.append(tbody);

    rows.forEach((row, ri) => {
      const tr = h('tr');
      const trPr = child(row.tr, 'w:trPr');
      const hEl = child(trPr, 'w:trHeight');
      if (hEl) tr.style.height = px(num(val(hEl), 0));
      if (row.before) {
        const td = h('td') as HTMLTableCellElement;
        td.colSpan = row.before;
        tr.append(td);
      }
      for (const cell of row.cells) {
        if (cell.vm === 'continue') continue;
        let span = 1;
        if (cell.vm === 'restart') {
          for (let j = ri + 1; j < rows.length; j++) {
            if (rows[j].cells.some((c) => c.col === cell.col && c.vm === 'continue')) span++;
            else break;
          }
        }
        const tcPr = child(cell.tc, 'w:tcPr');
        const tb = borders(child(tcPr, 'w:tcBorders'));
        const cm: Mar = { ...mar, ...margins(child(tcPr, 'w:tcMar')) };
        const lastRow = ri + span - 1 >= rows.length - 1;
        const side = (own: string | undefined, outer: string | undefined, inside: string | undefined, edge: boolean) => own ?? (edge ? outer : inside) ?? 'none';
        const css = [
          `border-top:${side(tb.top, bd.top, bd.insideH, ri === 0)}`,
          `border-bottom:${side(tb.bottom, bd.bottom, bd.insideH, lastRow)}`,
          `border-left:${side(tb.left, bd.left, bd.insideV, cell.col === 0)}`,
          `border-right:${side(tb.right, bd.right, bd.insideV, cell.col + cell.span >= ncols)}`,
          `padding:${px(cm.t ?? 0)} ${px(cm.r ?? 0)} ${px(cm.b ?? 0)} ${px(cm.l ?? 0)}`,
        ];
        const fill = color(at(child(tcPr, 'w:shd'), 'fill'));
        if (fill) css.push(`background:${fill}`);
        const va = val(child(tcPr, 'w:vAlign'));
        if (va === 'center' || va === 'bottom') css.push(`vertical-align:${va === 'center' ? 'middle' : 'bottom'}`);
        const td = h('td', '', css.join(';')) as HTMLTableCellElement;
        if (cell.span > 1) td.colSpan = cell.span;
        if (span > 1) td.rowSpan = span;
        td.append(...this.inner(kids(cell.tc).filter((c) => k(c) !== 'w:tcPr'), st));
        tr.append(td);
      }
      tbody.append(tr);
    });
    return table;
  }

  // ---- equations (OMML)

  math(el: Element, rp: RP): HTMLElement {
    const s = this.mrow(el, rp, true);
    s.className = 'm';
    s.style.fontSize = `${(rp.sz ?? 20) / 2}pt`;
    if (rp.color) s.style.color = rp.color;
    return s;
  }

  private mrow(el: Element | null, rp: RP, top = false): HTMLElement {
    const s = h('span');
    if (!el) return s;
    const cs = kids(el).filter((c) => !/Pr$/.test(k(c)));
    cs.forEach((c, i) => {
      const n = this.mnode(c, rp, top, i === 0);
      if (n) s.append(n);
    });
    return s;
  }

  private small(el: Element | null, rp: RP, cls: string): HTMLElement {
    const s = this.mrow(el, rp);
    s.className = cls;
    return s;
  }

  private mnode(el: Element, rp: RP, top: boolean, first: boolean): Node | null {
    const pr = (key: string) => child(el, key);
    const arg = (key: string) => child(el, key);
    switch (k(el)) {
      case 'm:r': return this.mtext(el, rp, top, first);
      case 'w:r': {
        const s = h('span', '', `font-family:${fontCss(rp.font)}`);
        s.textContent = kids(el).filter((c) => k(c) === 'w:t').map((c) => c.textContent).join('');
        return s;
      }
      case 'm:f': {
        const type = val(child(pr('m:fPr'), 'm:type'));
        const n = this.mrow(arg('m:num'), rp), d = this.mrow(arg('m:den'), rp);
        if (type === 'lin' || type === 'skw') {
          const s = h('span');
          s.append(n, '/', d);
          return s;
        }
        const f = h('span', type === 'noBar' ? 'mf nb' : 'mf');
        n.className = 'mn';
        d.className = 'md';
        f.append(n, d);
        return f;
      }
      case 'm:sSup': return this.frag(this.mrow(arg('m:e'), rp), this.small(arg('m:sup'), rp, 'mup'));
      case 'm:sSub': return this.frag(this.mrow(arg('m:e'), rp), this.small(arg('m:sub'), rp, 'mlo'));
      case 'm:sSubSup': return this.frag(this.mrow(arg('m:e'), rp), this.stack(arg('m:sup'), arg('m:sub'), rp));
      case 'm:sPre': return this.frag(this.stack(arg('m:sup'), arg('m:sub'), rp), this.mrow(arg('m:e'), rp));
      case 'm:rad': {
        const hide = on(child(pr('m:radPr'), 'm:degHide'));
        const deg = arg('m:deg');
        const out = h('span');
        if (!hide && deg && deg.textContent?.trim()) out.append(this.small(deg, rp, 'mdeg'));
        const w = h('span', 'mw mrad');
        w.append(this.mrow(arg('m:e'), rp));
        out.append(w);
        this.fixes.push(() => {
          const r = w.getBoundingClientRect(), fs = fontPx(w);
          const H = r.height, f = (v: number) => (v * fs).toFixed(2);
          const d = `M${f(0.04)} ${(H * 0.62).toFixed(2)}L${f(0.18)} ${(H * 0.55).toFixed(2)}L${f(0.4)} ${(H - 1).toFixed(2)}L${f(0.66)} 1H${r.width.toFixed(2)}`;
          svgOver(w, r.width, H, d, Math.max(0.9, fs * 0.065));
        });
        return out;
      }
      case 'm:d': {
        const dPr = pr('m:dPr');
        const chr = (key: string, def: string) => { const c = child(dPr, key); return c ? val(c) ?? '' : def; };
        const beg = chr('m:begChr', '('), end = chr('m:endChr', ')'), sep = chr('m:sepChr', '|');
        const w = h('span', 'mw');
        const drawB = DRAWN.has(beg), drawE = DRAWN.has(end);
        if (beg && !drawB) w.append(beg);
        kids(el).filter((c) => k(c) === 'm:e').forEach((e, i) => {
          if (i) {
            const s = h('span', '', 'padding:0 .1em');
            s.textContent = sep;
            w.append(s);
          }
          w.append(this.mrow(e, rp));
        });
        if (end && !drawE) w.append(end);
        w.style.paddingLeft = drawB ? '.36em' : '0';
        w.style.paddingRight = drawE ? '.36em' : '0';
        if (drawB || drawE) {
          this.fixes.push(() => {
            const r = w.getBoundingClientRect(), fs = fontPx(w), zw = 0.36 * fs;
            let d = '';
            if (drawB) d += delimPath(beg, 0, zw, r.height);
            if (drawE) d += delimPath(end, r.width - zw, zw, r.height);
            svgOver(w, r.width, r.height, d, Math.max(0.9, fs * 0.065));
          });
        }
        return w;
      }
      case 'm:nary': {
        const nPr = pr('m:naryPr');
        const chr = child(nPr, 'm:chr') ? val(child(nPr, 'm:chr')) ?? '∫' : '∫';
        const integral = /[∫∬∭∮∯∰]/.test(chr);
        const loc = val(child(nPr, 'm:limLoc')) ?? (integral ? 'subSup' : 'undOvr');
        const subHide = on(child(nPr, 'm:subHide')), supHide = on(child(nPr, 'm:supHide'));
        const sub = arg('m:sub'), sup = arg('m:sup');
        const hasSub = !subHide && !!sub?.textContent?.trim(), hasSup = !supHide && !!sup?.textContent?.trim();
        const big = h('span', 'mbig');
        big.textContent = chr;
        if (integral) big.style.fontSize = '165%';
        let op: HTMLElement;
        if (!hasSub && !hasSup) {
          op = h('span', 'mny');
          op.append(big);
        } else if (loc === 'undOvr') {
          op = h('span', 'mny');
          const a = this.small(sup, rp, 'mlim'), b = this.small(sub, rp, 'mlim');
          // Keep the sign on the axis when only one limit is there.
          if (!hasSup) a.style.visibility = 'hidden', a.replaceChildren(...Array.from(b.cloneNode(true).childNodes));
          if (!hasSub) b.style.visibility = 'hidden', b.replaceChildren(...Array.from(a.cloneNode(true).childNodes));
          op.append(a, big, b);
        } else {
          op = h('span', 'mns');
          const col = h('span', 'mnc');
          col.append(hasSup ? this.mrow(sup, rp) : h('span'), hasSub ? this.mrow(sub, rp) : h('span'));
          op.append(big, col);
        }
        return this.frag(op, this.mrow(arg('m:e'), rp));
      }
      case 'm:m': {
        const t = h('span', 'mm');
        for (const mr of kids(el).filter((c) => k(c) === 'm:mr')) {
          const r = h('span', 'mr');
          for (const e of kids(mr).filter((c) => k(c) === 'm:e')) {
            const c = this.mrow(e, rp);
            c.className = 'mc';
            r.append(c);
          }
          t.append(r);
        }
        return t;
      }
      case 'm:acc': {
        const c = child(pr('m:accPr'), 'm:chr');
        const chr = c ? val(c) ?? '̂' : '̂';
        const w = h('span', 'mw macc');
        w.append(this.mrow(arg('m:e'), rp));
        const arrow = /[⃗⃖⃡→←↔]/.test(chr);
        const bar = /[̅̄¯‾]/.test(chr);
        if (arrow || bar) {
          this.fixes.push(() => {
            const r = w.getBoundingClientRect(), fs = fontPx(w);
            const y = (0.15 * fs).toFixed(2), x1 = 0.06 * fs, x2 = r.width - 0.02 * fs, a = 0.2 * fs, b = 0.11 * fs;
            let d = `M${x1.toFixed(2)} ${y}H${x2.toFixed(2)}`;
            const head = (x: number, dir: number) => `M${(x - dir * a).toFixed(2)} ${(0.15 * fs - b).toFixed(2)}L${x.toFixed(2)} ${y}L${(x - dir * a).toFixed(2)} ${(0.15 * fs + b).toFixed(2)}`;
            if (/[⃗⃡→↔]/.test(chr)) d += head(x2, 1);
            if (/[⃖⃡←↔]/.test(chr)) d += head(x1, -1);
            svgOver(w, r.width, r.height, d, Math.max(0.8, fs * 0.055));
          });
        } else {
          const s = h('span', '', 'position:absolute;left:0;right:0;top:-.05em;text-align:center;line-height:1');
          s.textContent = ACCENT_TEXT[chr] ?? chr;
          w.append(s);
        }
        return w;
      }
      case 'm:bar': {
        const pos = val(child(pr('m:barPr'), 'm:pos')) ?? 'bot';
        const s = this.mrow(arg('m:e'), rp);
        s.style.cssText = pos === 'top' ? 'display:inline-block;border-top:1px solid currentColor;padding-top:.05em' : 'display:inline-block;border-bottom:1px solid currentColor';
        return s;
      }
      case 'm:borderBox': {
        const s = this.mrow(arg('m:e'), rp);
        s.className = 'mbb';
        return s;
      }
      case 'm:phant': {
        const s = this.mrow(arg('m:e'), rp);
        const show = child(pr('m:phantPr'), 'm:show');
        if (show && !on(show)) s.style.visibility = 'hidden';
        return s;
      }
      case 'm:eqArr': {
        const s = h('span', 'meq');
        for (const e of kids(el).filter((c) => k(c) === 'm:e')) {
          const r = this.mrow(e, rp);
          stripAmp(r);
          s.append(r);
        }
        return s;
      }
      case 'm:func': {
        const e = this.mrow(arg('m:e'), rp);
        e.style.marginLeft = '.17em';
        return this.frag(this.mrow(arg('m:fName'), rp), e);
      }
      case 'm:limLow': case 'm:limUpp': case 'm:groupChr': {
        const low = k(el) !== 'm:limUpp';
        const w = h('span', 'mul');
        const base = this.mrow(arg('m:e'), rp);
        let lim: HTMLElement;
        if (k(el) === 'm:groupChr') {
          const gp = pr('m:groupChrPr');
          const c = child(gp, 'm:chr');
          lim = h('span', 'mlx');
          lim.textContent = c ? val(c) ?? '⏟' : '⏟';
          if (val(child(gp, 'm:pos')) === 'top') lim.style.top = '-.6em';
          else lim.style.bottom = '-.6em';
        } else {
          lim = this.small(arg('m:lim'), rp, 'mlx');
          if (low) lim.style.top = '100%';
          else lim.style.bottom = '100%';
        }
        if (low) w.style.paddingBottom = '.75em';
        else w.style.paddingTop = '.75em';
        w.append(base, lim);
        return w;
      }
      default:
        return k(el).startsWith('m:') ? this.mrow(el, rp, top) : null;
    }
  }

  private frag(...ns: Node[]) {
    const f = document.createDocumentFragment();
    f.append(...ns);
    return f;
  }

  private stack(sup: Element | null, sub: Element | null, rp: RP): HTMLElement {
    const s = h('span', 'mss');
    s.append(this.mrow(sup, rp), this.mrow(sub, rp));
    return s;
  }

  private mtext(el: Element, rp: RP, top: boolean, first: boolean): Node {
    const mrPr = child(el, 'm:rPr');
    const sty = val(child(mrPr, 'm:sty')) ?? 'i';
    const nor = !!child(mrPr, 'm:nor') && on(child(mrPr, 'm:nor'));
    const wrp = this.pkg.parseRP(child(el, 'w:rPr'));
    const text = kids(el).filter((c) => k(c) === 'm:t').map((c) => c.textContent ?? '').join('');
    const s = h('span');
    if (wrp.color) s.style.color = wrp.color;
    if (wrp.sz && wrp.sz !== rp.sz) s.style.fontSize = `${wrp.sz / 2}pt`;
    if (nor) {
      s.style.fontFamily = fontCss(wrp.font ?? rp.font);
      s.textContent = text;
      return s;
    }
    const italic = sty === 'i' || sty === 'bi';
    if (sty === 'b' || sty === 'bi') s.style.fontWeight = 'bold';
    let prevOp = first;
    for (const m of text.matchAll(/(\p{L}+)|(\d+(?:[.,]\d+)*)|(\s+)|([\s\S])/gu)) {
      if (m[1]) {
        prevOp = false;
        if (!italic || FUNCS.has(m[1])) { s.append(m[1]); continue; }
        for (const ch of m[1]) {
          const mi = mathItalic(ch);
          if (mi) s.append(mi);
          else {
            const it = h('span', '', 'font-style:italic');
            it.textContent = ch;
            s.append(it);
          }
        }
      } else if (m[4]) {
        const c = m[4] === '-' ? '−' : m[4];
        const rel = REL.includes(c), bin = BIN.includes(c);
        if ((rel || (bin && !prevOp)) && c !== '​') {
          const o = h('span', rel ? 'ml' : 'mo');
          o.textContent = c;
          s.append(o);
          if (top) s.append('​');
        } else s.append(c);
        prevOp = rel || bin || c === '(' || c === '[' || c === ',';
      } else {
        prevOp = false;
        s.append(m[0]);
      }
    }
    return s;
  }
}

/** Equation arrays mark alignment points with '&': not drawn. */
function stripAmp(el: Node) {
  if (el.nodeType === Node.TEXT_NODE) el.nodeValue = (el.nodeValue ?? '').replace(/&/g, '');
  else el.childNodes.forEach(stripAmp);
}

// ---------------------------------------------------------------- tabs after layout

function fixTabs(tabs: TabRec[], defTab: number) {
  tabs.forEach((t, i) => {
    if (!t.el.isConnected) return;
    const x = t.el.getBoundingClientRect().left - t.para.getBoundingClientRect().left;
    let stop = t.stops.find((s) => s.pos > x + 0.5 && s.align !== 'bar');
    if (t.hang && t.indent > x + 0.5 && (!stop || stop.pos > t.indent)) stop = { pos: t.indent, align: 'left' };
    const pos = stop?.pos ?? (Math.floor(x / defTab + 1e-3) + 1) * defTab;
    let w = pos - x;
    if (stop && stop.align !== 'left' && stop.align !== 'start' && stop.align !== 'num') {
      const r = document.createRange();
      r.setStartAfter(t.el);
      const next = tabs[i + 1];
      if (next && next.para === t.para) r.setEndBefore(next.el);
      else r.setEnd(t.para, t.para.childNodes.length);
      const fw = r.getBoundingClientRect().width;
      w -= stop.align === 'center' ? fw / 2 : fw;
    }
    t.el.style.width = `${Math.max(1, w).toFixed(2)}px`;
    if (stop?.leader && stop.leader !== 'none' && !t.el.style.borderBottom) {
      t.el.style.borderBottom = `1px ${stop.leader === 'dot' || stop.leader === 'middleDot' ? 'dotted' : stop.leader === 'hyphen' ? 'dashed' : 'solid'} currentColor`;
    }
  });
}

// ---------------------------------------------------------------- pages

type Geo = { pw: number; ph: number; left: number; top: number; tw: number; th: number };

function geometry(sectPr: Element | null): Geo {
  const sz = child(sectPr, 'w:pgSz'), mar = child(sectPr, 'w:pgMar');
  let w = num(at(sz, 'w'), 11906), hgt = num(at(sz, 'h'), 16838);
  if (at(sz, 'orient') === 'landscape' && w < hgt) [w, hgt] = [hgt, w];
  const top = Math.abs(num(at(mar, 'top'), 1440)), bottom = Math.abs(num(at(mar, 'bottom'), 1440));
  const left = num(at(mar, 'left') ?? at(mar, 'start'), 1440) + num(at(mar, 'gutter'), 0);
  const right = num(at(mar, 'right') ?? at(mar, 'end'), 1440);
  return {
    pw: w / 15, ph: hgt / 15, left: left / 15, top: top / 15,
    tw: Math.max(60, (w - left - right) / 15), th: Math.max(60, (hgt - top - bottom) / 15),
  };
}

type PageLay = { geo: Geo; els: Element[]; shift: number };

/** Splits a laid-out section into pages by measured block boundaries. */
function paginate(sec: HTMLElement, geo: Geo, out: PageLay[]) {
  const H = geo.th;
  const base = () => sec.getBoundingClientRect().top;
  const rel = (e: Element) => {
    const r = e.getBoundingClientRect(), b = base();
    return { top: r.top - b, bottom: r.bottom - b };
  };
  let cur: Element[] = [];
  let top0 = 0;
  const flush = (carry: Element[] = []) => {
    if (cur.length) out.push({ geo, els: cur, shift: 0 });
    cur = carry;
  };
  let el = sec.firstElementChild;
  while (el) {
    if (el.classList.contains('brk')) {
      flush();
      el = el.nextElementSibling;
      continue;
    }
    const r = rel(el);
    if (!cur.length) top0 = r.top;
    if (r.bottom - top0 <= H + 0.5) {
      cur.push(el);
      el = el.nextElementSibling;
      continue;
    }
    // A table may go on over the page break, row by row.
    if (el instanceof HTMLTableElement && el.rows.length > 1) {
      const rows = Array.from(el.rows);
      let n = 0;
      while (n < rows.length && rel(rows[n]).bottom - top0 <= H + 0.5) n++;
      if (n > 0 && n < rows.length) {
        const rest = el.cloneNode(false) as HTMLTableElement;
        const cg = el.querySelector(':scope > colgroup');
        if (cg) rest.append(cg.cloneNode(true));
        const tb = document.createElement('tbody');
        rest.append(tb);
        for (const row of rows.slice(n)) tb.append(row);
        el.after(rest);
        cur.push(el);
        flush();
        el = rest;
        continue;
      }
    }
    if (cur.length) {
      // Headings keep with what follows them.
      const carry: Element[] = [];
      while (cur.length > 1 && (cur.at(-1) as HTMLElement).dataset.kn) carry.unshift(cur.pop()!);
      flush(carry);
      if (carry.length) top0 = rel(carry[0]).top;
      if (carry.length && r.bottom - top0 > H + 0.5) flush();
      continue;
    }
    // Taller than a page and can't be split: shown in slices.
    for (let s = 0; s < r.bottom - r.top - 0.5; s += H) out.push({ geo, els: [el], shift: s });
    el = el.nextElementSibling;
  }
  flush();
}

async function rasterize(p: PageLay): Promise<Uint8Array> {
  const { geo } = p;
  const pg = h('div', 'pg', `width:${geo.pw.toFixed(2)}px;height:${geo.ph.toFixed(2)}px`);
  const style = document.createElement('style');
  style.textContent = CSS.replace(':host{all:initial}', '');
  const tx = h('div', 'tx', `left:${geo.left.toFixed(2)}px;top:${geo.top.toFixed(2)}px;width:${geo.tw.toFixed(2)}px;height:${geo.th.toFixed(2)}px`);
  const inner = h('div', '', `position:relative;top:${(-p.shift).toFixed(2)}px`);
  for (const e of p.els) inner.append(e.cloneNode(true));
  tx.append(inner);
  pg.append(style, tx);
  const xhtml = new XMLSerializer().serializeToString(pg);
  const scale = LONG_SIDE / Math.max(geo.pw, geo.ph);
  const W = Math.round(geo.pw * scale), H = Math.round(geo.ph * scale);
  const svg = `<svg xmlns="${SVG_NS}" width="${W}" height="${H}" viewBox="0 0 ${geo.pw.toFixed(2)} ${geo.ph.toFixed(2)}">`
    + `<foreignObject x="0" y="0" width="${geo.pw.toFixed(2)}" height="${geo.ph.toFixed(2)}">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0, W, H);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('docx: page picture failed');
  return new Uint8Array(await blob.arrayBuffer());
}

/** The pages as PNG pictures, in order; `onPage` tells how far it got. */
export async function docxPages(bytes: Uint8Array, onPage?: (done: number, all: number) => void): Promise<PagePng[]> {
  const entries = zipEntries(bytes);
  if (!entries) throw new Error('docx: not a zip file');
  const pkg = new Pkg(bytes, entries);
  const doc = await pkg.load();
  const body = child(doc.documentElement, 'w:body');
  if (!body) throw new Error('docx: no body');

  // Sections: each ends with a paragraph carrying w:sectPr, the last one with the body's.
  const sections: { els: Element[]; sectPr: Element | null }[] = [];
  let cur: Element[] = [];
  const walk = (parent: Element) => {
    for (const c of kids(parent)) {
      const key = k(c);
      if (key === 'w:sectPr') continue;
      if (key === 'w:sdt') { walk(child(c, 'w:sdtContent') ?? c); continue; }
      if (key === 'w:customXml') { walk(c); continue; }
      cur.push(c);
      const sp = key === 'w:p' ? child(child(c, 'w:pPr'), 'w:sectPr') : null;
      if (sp) { sections.push({ els: cur, sectPr: sp }); cur = []; }
    }
  };
  walk(body);
  sections.push({ els: cur, sectPr: child(body, 'w:sectPr') });
  // A continuous section goes on on the same page: keep it with the one before.
  const merged: { els: Element[]; sectPr: Element | null }[] = [];
  for (const s of sections) {
    const prev = merged.at(-1);
    if (prev && val(child(s.sectPr, 'w:type')) === 'continuous') prev.els.push(...s.els);
    else merged.push({ els: [...s.els], sectPr: s.sectPr });
  }

  await document.fonts.ready;
  const host = h('div', '', 'position:fixed;left:-40000px;top:0;visibility:hidden;pointer-events:none;contain:layout');
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  root.append(style);
  document.body.append(host);
  try {
    const conv = new Conv(pkg);
    const laid: { sec: HTMLElement; geo: Geo }[] = [];
    for (const s of merged) {
      if (!s.els.length && laid.length) continue;
      const geo = geometry(s.sectPr);
      const sec = h('div', 'sec', `width:${geo.tw.toFixed(2)}px`);
      const out: HTMLElement[] = [];
      conv.blocks(s.els, out);
      sec.append(...out);
      // A picture taller than the page is shrunk to fit it rather than cut.
      for (const img of Array.from(sec.querySelectorAll('img'))) {
        const iw = parseFloat(img.style.width), ih = parseFloat(img.style.height);
        const f = (geo.th * 0.94) / ih;
        if (f < 1) {
          img.style.width = `${(iw * f).toFixed(2)}px`;
          img.style.height = `${(ih * f).toFixed(2)}px`;
        }
      }
      root.append(sec);
      laid.push({ sec, geo });
    }
    fixTabs(conv.tabs, pkg.defTab);
    for (const f of conv.fixes) f();

    const pages: PageLay[] = [];
    for (const { sec, geo } of laid) paginate(sec, geo, pages);
    if (!pages.length) pages.push({ geo: laid[0]?.geo ?? geometry(null), els: [], shift: 0 });

    const all = Math.min(pages.length, MAX_PAGES);
    const result: PagePng[] = [];
    for (let i = 0; i < all; i++) {
      result.push({ png: await rasterize(pages[i]), page: i + 1, pages: pages.length });
      onPage?.(i + 1, all);
    }
    return result;
  } finally {
    host.remove();
  }
}
