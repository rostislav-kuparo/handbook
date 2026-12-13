// A real hand gets tired and a real pen runs dry. The document is written in
// sittings (a new task starts a new one): within a sitting the letters grow a
// little and lean and the lines drift as the hand tires; a new sitting may be
// another pen of the same colour, and now and then the paste fades for a few
// lines. Everything follows from the document's seed and the line's number,
// so a document always comes out the same.

export interface Realism {
  /** The hand tires towards the end of a sitting. */
  fatigue: boolean;
  /** Another pen of the same colour now and then; the paste fades for a few lines. */
  pens: boolean;
  /** A started word crossed out and written again, about once in two sheets. */
  fixes: boolean;
}
export const DEFAULT_REALISM: Realism = { fatigue: true, pens: true, fixes: false };

/** How one line of writing looks besides its letters. */
export interface LineLook {
  /** The line's own transform (font units, around its baseline's start); '' when none. */
  transform: string;
  /** The ink of a pen other than the document's; null: the document's. */
  color: string | null;
  /** How much ink the pen gives (1: full). */
  alpha: number;
}
export const PLAIN_LOOK: LineLook = { transform: '', color: null, alpha: 1 };

export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The first baseline of a paragraph's ink and the distance between lines (font units). */
const FIRST_BASE = 850;
const LINE = 1600;

/** `#rrggbb` → [h 0..360, s 0..1, l 0..1]. */
function hsl(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hex([h, s, l]: [number, number, number]): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** A pen like `ink` but not the same: its hue a little off, a little lighter or darker. */
export function similarPen(ink: string, r: () => number): string {
  const [h, s, l] = hsl(ink);
  return hex([(h + (r() - 0.5) * 14 + 360) % 360, Math.min(1, Math.max(0, s * (0.85 + r() * 0.3))), Math.min(0.6, Math.max(0.06, l + (r() - 0.45) * 0.08))]);
}

/**
 * The look of every line of the document, in order: `lines` lines, a new
 * task starting at each line in `starts`.
 */
export function linePlan(seed: number, lines: number, starts: Set<number>, ink: string, opts: Realism): LineLook[] {
  const out: LineLook[] = [];
  if (!opts.fatigue && !opts.pens) return Array.from({ length: lines }, () => PLAIN_LOOK);
  const r = rng(seed ^ 0x5bd1e995);
  let i = 0;
  let pen: string | null = null;
  let sitting = 0;
  while (i < lines) {
    // A sitting: 45–110 lines, or up to the next task.
    let len = 45 + Math.floor(r() * 65);
    for (let k = i + 1; k < i + len; k++) if (starts.has(k)) len = k - i;
    len = Math.min(len, lines - i);
    // The tired hand leans one way or the other, the lines climb or sink: each sitting its own.
    const lean = (r() < 0.5 ? -1 : 1) * (1.2 + r() * 1.8);
    const climb = (r() < 0.5 ? -1 : 1) * (0.15 + r() * 0.35);
    // From the second sitting on, sometimes another pen.
    if (opts.pens && sitting > 0 && r() < 0.35) pen = r() < 0.25 ? null : similarPen(ink, r);
    // The paste fading for a few lines, then the pen shaken and going again.
    const fade = opts.pens && len > 12 && r() < 0.3 ? { at: Math.floor(r() * (len - 8)), n: 3 + Math.floor(r() * 6), depth: 0.12 + r() * 0.14 } : null;
    for (let k = 0; k < len; k++) {
      const f = opts.fatigue ? Math.pow(k / Math.max(1, len - 1), 1.4) : 0;
      // A little of the line's own unsteadiness, more when tired.
      const shake = opts.fatigue ? (r() - 0.5) * (0.15 + 0.35 * f) : 0;
      let alpha = 1;
      if (fade && k >= fade.at && k < fade.at + fade.n) {
        const u = (k - fade.at + 1) / fade.n;
        alpha = 1 - fade.depth * Math.sin(Math.PI * Math.min(1, u * 1.15));
      }
      const sx = 1 + 0.025 * f;
      const sy = 1 + 0.055 * f;
      const skew = -lean * f;
      const tilt = climb * f + shake;
      const plain = f < 0.01 && Math.abs(shake) < 0.01;
      out.push({
        transform: plain ? '' : `rotate(${tilt.toFixed(3)}) skewX(${skew.toFixed(3)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)})`,
        color: pen,
        alpha,
      });
    }
    i += len;
    sitting++;
  }
  return out;
}

/** The transform of line `j` of a paragraph's ink (its own coordinates): the look around that line's baseline. */
export function lineTransform(look: LineLook, j: number): string {
  if (!look.transform) return '';
  const by = FIRST_BASE + j * LINE;
  return `translate(0 ${by}) ${look.transform} translate(0 ${-by})`;
}

/** The attributes of a line's path for its look. */
export function lookAttrs(look: LineLook, j: number): string {
  const t = lineTransform(look, j);
  return (t ? ` transform="${t}"` : '') + (look.color ? ` fill="${look.color}"` : '') + (look.alpha < 0.999 ? ` fill-opacity="${look.alpha.toFixed(3)}"` : '');
}

/** Same look (for keeping drawn pictures). */
export const lookSig = (ls: LineLook[]) => ls.map((l) => `${l.transform}/${l.color ?? ''}/${l.alpha.toFixed(3)}`).join(';');

// ------------------------------------------------------------- crossings out

/** One in so many lines gets a crossed-out start of a word. */
const FIX_EVERY = 45;

/**
 * Where a line gets a correction: the word (index among the line's words) and
 * the false start written before it; null for most lines.
 */
export function fixFor(line: string, seed: number, written: (c: string) => boolean): { word: number; typo: string } | null {
  let h = seed ^ 0x9e3779b9;
  for (const c of line) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const r = rng(h >>> 0);
  if (r() * FIX_EVERY >= 1) return null;
  const words = line.split(/\s+/).filter(Boolean);
  const ok = words.map((w, i) => ({ w, i })).filter(({ w }) => w.length >= 4 && /^\p{L}+$/u.test(w) && [...w].every(written));
  if (!ok.length) return null;
  const { w, i } = ok[Math.floor(r() * ok.length)];
  // The start of the word, then a wrong letter: the hand went ahead of the head.
  const k = 1 + Math.floor(r() * Math.min(3, w.length - 2));
  const pool = [...new Set(w.toLowerCase())].filter((c) => c !== w[k].toLowerCase() && written(c));
  const vowels = /[аеиоуыэюяіїєaeiou]/i;
  const pick = pool.filter((c) => vowels.test(c) === vowels.test(w[k]));
  const wrong = (pick.length ? pick : pool)[Math.floor(r() * (pick.length ? pick.length : pool.length))];
  if (!wrong) return null;
  return { word: i, typo: w.slice(0, k) + wrong };
}

/** The x extent of each word in a written line's path: groups of shapes split by wide gaps. */
export function wordSpans(d: string, gap = 150): [number, number][] {
  const spans: [number, number][] = [];
  for (const sub of d.split(/(?=M)/)) {
    const xs = [...sub.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    if (xs.length) spans.push([Math.min(...xs), Math.max(...xs)]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] - last[1] < gap) last[1] = Math.max(last[1], s[1]);
    else out.push([...s]);
  }
  return out;
}

/** A pen line through x0..x1 at the middle of the small letters (font units, y down, first line), as a filled shape. */
export function strikePath(x0: number, x1: number, seed: number, width = 52): string {
  const r = rng(seed);
  const lines = r() < 0.3 ? 2 : 1;
  let d = '';
  for (let n = 0; n < lines; n++) {
    const y0 = FIRST_BASE - 215 - n * 90 + (r() - 0.5) * 50;
    const y1 = y0 + (r() - 0.5) * 90;
    const a = x0 - 25 - r() * 30;
    const b = x1 + 20 + r() * 40;
    const bow = (r() - 0.5) * 40;
    const steps = 8;
    const top: string[] = [];
    const bottom: string[] = [];
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = a + (b - a) * u;
      const y = y0 + (y1 - y0) * u + bow * Math.sin(Math.PI * u);
      // Thinner at the ends, where the pen lands and lifts.
      const w = (width / 2) * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, u * 1.2 + 0.05)));
      top.push(`${x.toFixed(1)} ${(y - w).toFixed(1)}`);
      bottom.push(`${x.toFixed(1)} ${(y + w).toFixed(1)}`);
    }
    d += `M ${top[0]} ${top.slice(1).map((p) => `L ${p}`).join(' ')} ${bottom.reverse().map((p) => `L ${p}`).join(' ')} Z`;
  }
  return d;
}
