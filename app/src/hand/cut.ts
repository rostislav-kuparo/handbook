// Cut lines → letters for the core.
import type { AlignedLine, Anchor, Sample, Stroke, WrittenLine } from './types';

/** Bump when cutting changes: saved lines are cut again on the next start. */
export const CUT_VERSION = 2;
/** x-height the letters are scaled to (font units), whatever size they were written at. */
export const TARGET_XH = 400;
/** Below this the cut is unsure: such a letter is dropped when the same letter has sure ones. */
const UNSURE = 0.3;

interface Cut {
  sample: Sample;
  conf: number;
  width: number;
}

export function toSamples(lines: WrittenLine[], aligned: AlignedLine[]): Sample[] {
  const byChar = new Map<string, Cut[]>();
  let n = 0;
  const now = Date.now();
  aligned.forEach((a, k) => {
    if (!a?.ok || !lines[k]) return;
    const scale = TARGET_XH / Math.max(40, a.xHeight);
    for (const l of a.letters) {
      if (/\s/u.test(l.char) || l.strokes.length === 0) continue;
      const pts = l.strokes.flat();
      if (pts.length < 2) continue;
      const xmin = Math.min(...pts.map((p) => p.x));
      const xmax = Math.max(...pts.map((p) => p.x));
      const t0 = Math.min(...pts.map((p) => p.t));
      const tx = (x: number) => (x - xmin) * scale + 150;
      const ty = (y: number) => (y - a.baseline) * scale;
      const strokes: Stroke[] = l.strokes.map((s) => s.map((p) => ({ x: tx(p.x), y: ty(p.y), t: p.t - t0, p: p.p })));
      const anchor = (q: Anchor | null) => (q ? { x: tx(q.x), y: ty(q.y), connect: q.connect } : null);
      const sample: Sample = {
        id: crypto.randomUUID(),
        char: l.char,
        strokes,
        entry: anchor(l.entry),
        exit: anchor(l.exit),
        pointerType: lines[k].pointerType,
        createdAt: now + n++,
      };
      const list = byChar.get(l.char) ?? [];
      list.push({ sample, conf: l.confidence, width: (xmax - xmin) * scale });
      byChar.set(l.char, list);
    }
  });
  const out: Sample[] = [];
  for (const cuts of byChar.values()) {
    const sure = cuts.filter((c) => c.conf >= UNSURE);
    let keep = sure.length >= 2 ? sure : cuts;
    // A piece far wider than the same letter usually is ate its neighbour.
    if (keep.length >= 3) {
      const ws = keep.map((c) => c.width).sort((a, b) => a - b);
      const med = ws[ws.length >> 1];
      const fit = keep.filter((c) => c.width <= med * 2.2 + 40);
      if (fit.length >= 2) keep = fit;
    }
    out.push(...keep.map((c) => c.sample));
  }
  return out;
}
