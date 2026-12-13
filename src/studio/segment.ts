// Cutting a handwritten word into letters.
//
// The user writes a whole word or phrase; boundaries are lines between
// letters, slanted like the handwriting (and each can be tilted by hand). A
// stroke that crosses a boundary is cut there — and that cut point is exactly
// where one letter hands over to the next, so it becomes a connecting exit of
// the left letter and a connecting entry of the right one.
import { detectAnchors } from '../model/anchors';
import { Anchor, InkPoint, Stroke } from '../model/types';

interface Piece {
  points: InkPoint[];
  letter: number;
  /** Boundary index this piece starts/ends at, when it was cut there. */
  startCut: number | null;
  endCut: number | null;
}

export interface LetterCut {
  strokes: Stroke[];
  entry: Anchor | null;
  exit: Anchor | null;
}

/** A cut between two letters: the line x = x + lean·y (font units, y up; lean > 0 leans right). */
export interface Boundary {
  x: number;
  lean: number;
}

/** Where a boundary crosses the height y. */
export const boundaryX = (b: Boundary, y: number) => b.x + b.lean * y;

const length = (s: InkPoint[]) => s.slice(1).reduce((acc, p, i) => acc + Math.hypot(p.x - s[i].x, p.y - s[i].y), 0);

/** Letter index of a point: how many boundaries lie to its left. */
function region(p: { x: number; y: number }, bounds: Boundary[]): number {
  let r = 0;
  while (r < bounds.length && p.x >= boundaryX(bounds[r], p.y)) r++;
  return r;
}

/**
 * Slant of the handwriting (dx per dy): the weighted median direction of the
 * near-vertical pieces of the strokes — stems and downstrokes show the slant.
 */
export function writingSlant(strokes: Stroke[]): number {
  const leans: { v: number; w: number }[] = [];
  for (const s of strokes) {
    let a = s[0];
    for (const b of s) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (Math.hypot(dx, dy) < 40) continue;
      if (Math.abs(dy) > Math.abs(dx) * 1.2) leans.push({ v: dx / dy, w: Math.abs(dy) });
      a = b;
    }
  }
  if (leans.length < 3) return 0;
  leans.sort((p, q) => p.v - q.v);
  const half = leans.reduce((acc, l) => acc + l.w, 0) / 2;
  let acc = 0;
  for (const l of leans) {
    acc += l.w;
    if (acc >= half) return Math.min(Math.max(l.v, -0.25), 0.6);
  }
  return 0;
}

/** A run of sheared x with no ink between two words. */
interface Gap {
  left: number;
  right: number;
}

/** Empty spans between the ink, in sheared x (pen lifts with no stroke above or below). */
function inkGaps(strokes: InkPoint[][]): Gap[] {
  const spans = strokes
    .filter((s) => s.length > 0)
    .map((s) => [Math.min(...s.map((p) => p.x)), Math.max(...s.map((p) => p.x))] as const)
    .sort((a, b) => a[0] - b[0]);
  const gaps: Gap[] = [];
  let reach = spans.length ? spans[0][1] : 0;
  for (const [lo, hi] of spans.slice(1)) {
    if (lo > reach + 15) gaps.push({ left: reach, right: lo });
    reach = Math.max(reach, hi);
  }
  return gaps;
}

/**
 * Which gaps separate the words: the widest ones near where each word should
 * end (by its share of the letters). `null` when there are too few gaps.
 */
function wordGaps(gaps: Gap[], words: number[], xMin: number, xMax: number): Gap[] | null {
  const need = words.length - 1;
  if (need <= 0) return [];
  if (gaps.length < need) return null;
  // A word space counts as about half a letter.
  const total = words.reduce((a, n) => a + n, 0) + need * 0.5;
  let acc = 0;
  const expected = words.slice(0, -1).map((n) => {
    acc += n + 0.5;
    return xMin + ((xMax - xMin) * (acc - 0.25)) / total;
  });
  const score = (g: Gap, j: number) => g.right - g.left - 0.25 * Math.abs((g.left + g.right) / 2 - expected[j]);
  // best[j][i]: best total for the first j+1 word ends, the last one at gap i.
  const best = expected.map(() => gaps.map(() => -Infinity));
  const from = expected.map(() => gaps.map(() => -1));
  for (let j = 0; j < need; j++) {
    for (let i = j; i < gaps.length - (need - 1 - j); i++) {
      if (j === 0) {
        best[0][i] = score(gaps[i], 0);
        continue;
      }
      for (let k = j - 1; k < i; k++) {
        const v = best[j - 1][k] + score(gaps[i], j);
        if (v > best[j][i]) {
          best[j][i] = v;
          from[j][i] = k;
        }
      }
    }
  }
  let i = best[need - 1].indexOf(Math.max(...best[need - 1]));
  const out: Gap[] = [];
  for (let j = need - 1; j >= 0; j--) {
    out.unshift(gaps[i]);
    i = from[j][i];
  }
  return out;
}

/**
 * Initial boundaries, slanted like the handwriting. Several words: first the
 * spaces between them (the widest empty spans near where each word should
 * be), then the letters inside each word. Inside a word: equal widths, then
 * each moved to the emptiest spot nearby (a pen lift or a thin join).
 * Measured in "sheared" coordinates u = x − lean·y, where slanted lines are
 * vertical. `letters` is the letter count, or the letter count of each word.
 */
export function autoBounds(input: Stroke[], letters: number | number[]): Boundary[] {
  const words = typeof letters === 'number' ? [letters] : letters.filter((n) => n > 0);
  const count = words.reduce((a, n) => a + n, 0);
  const lean = writingSlant(input);
  const strokes = input.map((s) => s.map((p) => ({ ...p, x: p.x - lean * p.y })));
  const pts = strokes.flat();
  if (count < 2 || pts.length === 0) return [];
  const xMin = Math.min(...pts.map((p) => p.x));
  const xMax = Math.max(...pts.map((p) => p.x));
  const bin = 10;
  const bins = Math.max(1, Math.ceil((xMax - xMin) / bin) + 1);
  const density = new Array(bins).fill(0);
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1];
      const b = s[i];
      const from = Math.floor((Math.min(a.x, b.x) - xMin) / bin);
      const to = Math.floor((Math.max(a.x, b.x) - xMin) / bin);
      const ink = Math.hypot(b.x - a.x, b.y - a.y) / (to - from + 1);
      for (let k = from; k <= to; k++) density[k] += ink;
    }
  }
  /** n − 1 cuts splitting [lo, hi] into n letters. */
  const split = (lo: number, hi: number, n: number): number[] => {
    const w = (hi - lo) / n;
    const out: number[] = [];
    for (let k = 1; k < n; k++) {
      const guess = lo + w * k;
      let best = guess;
      let bestD = Infinity;
      for (let x = guess - w * 0.35; x <= guess + w * 0.35; x += bin) {
        const i = Math.round((x - xMin) / bin);
        // Prefer emptier columns, slightly prefer the even split.
        const d = (density[i] ?? 0) + Math.abs(x - guess) * 0.02;
        if (d < bestD && (out.length === 0 || x > out[out.length - 1] + 40)) {
          bestD = d;
          best = x;
        }
      }
      out.push(best);
    }
    return out;
  };
  const spaces = words.length > 1 ? wordGaps(inkGaps(strokes), words, xMin, xMax) : [];
  if (!spaces) return split(xMin, xMax, count).map((x) => ({ x, lean }));
  const cuts: number[] = [];
  let lo = xMin;
  words.forEach((n, j) => {
    const space = spaces[j];
    const hi = space ? space.left : xMax;
    cuts.push(...split(lo, hi, n));
    if (space) {
      cuts.push((space.left + space.right) / 2);
      lo = space.right;
    }
  });
  return cuts.map((x) => ({ x, lean }));
}

/** Split strokes at the boundaries into pieces, each belonging to one letter. */
function pieces(strokes: Stroke[], bounds: Boundary[]): Piece[] {
  const out: Piece[] = [];
  for (const s of strokes) {
    if (s.length === 0) continue;
    // Small marks (dots, breves) belong wholly to the letter under their centre.
    if (s.length < 3 || length(s) < 120) {
      const cx = s.reduce((acc, p) => acc + p.x, 0) / s.length;
      const cy = s.reduce((acc, p) => acc + p.y, 0) / s.length;
      out.push({ points: s, letter: region({ x: cx, y: cy }, bounds), startCut: null, endCut: null });
      continue;
    }
    let r = region(s[0], bounds);
    let cur: Piece = { points: [s[0]], letter: r, startCut: null, endCut: null };
    for (let i = 1; i < s.length; i++) {
      const p = s[i - 1];
      const q = s[i];
      const rq = region(q, bounds);
      while (r !== rq) {
        const b = r < rq ? r : r - 1;
        // Where the segment p→q crosses the (slanted) boundary line.
        const side = (pt: InkPoint) => pt.x - boundaryX(bounds[b], pt.y);
        const fp = side(p);
        const fq = side(q);
        const t = fp === fq ? 0 : Math.min(Math.max(fp / (fp - fq), 0), 1);
        const c: InkPoint = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, t: p.t + (q.t - p.t) * t, p: p.p + (q.p - p.p) * t };
        cur.points.push(c);
        cur.endCut = b;
        out.push(cur);
        r = r < rq ? r + 1 : r - 1;
        cur = { points: [c], letter: r, startCut: b, endCut: null };
      }
      cur.points.push(q);
    }
    out.push(cur);
  }
  // Tiny slivers from a stroke grazing a boundary are noise.
  return out.filter((p) => p.points.length >= 2 && (length(p.points) >= 12 || (p.startCut === null && p.endCut === null)));
}

/** Letters in writing order; each with its strokes and anchors (cuts = connecting joins). */
export function cutLetters(strokes: Stroke[], bounds: Boundary[], letters: string[]): LetterCut[] {
  const all = pieces(strokes, bounds);
  return letters.map((ch, i) => {
    const mine = all.filter((p) => p.letter === i);
    const strokesOut = mine.map((p) => p.points);
    const auto = detectAnchors(ch, strokesOut);
    const cutIn = mine.find((p) => p.startCut === i - 1);
    const cutOut = [...mine].reverse().find((p) => p.endCut === i);
    const entry = cutIn ? { x: cutIn.points[0].x, y: cutIn.points[0].y, connect: true } : auto.entry;
    const last = cutOut?.points[cutOut.points.length - 1];
    const exit = last ? { x: last.x, y: last.y, connect: true } : auto.exit;
    // Normalise position so thumbnails look alike: left edge at x = 150.
    const xMin = Math.min(...strokesOut.flat().map((p) => p.x));
    const dx = Number.isFinite(xMin) ? 150 - xMin : 0;
    const shift = (a: Anchor | null) => (a ? { ...a, x: a.x + dx } : null);
    return {
      strokes: strokesOut.map((s) => s.map((p) => ({ ...p, x: p.x + dx }))),
      entry: shift(entry),
      exit: shift(exit),
    };
  });
}
