// The handwriting data. Coordinates are font units: 1000 per em, y up,
// baseline at 0 — the same as the core (crates/glyph-core/src/model.rs).

export interface InkPoint {
  x: number;
  y: number;
  /** ms since the stroke's line (or letter) started */
  t: number;
  /** pen pressure 0..1 */
  p: number;
}
export type Stroke = InkPoint[];

export interface Anchor {
  x: number;
  y: number;
  connect: boolean;
}

/** One letter as the core uses it. */
export interface Sample {
  id: string;
  char: string;
  strokes: Stroke[];
  entry: Anchor | null;
  exit: Anchor | null;
  pointerType: string;
  createdAt: number;
}

/** A line written by hand, kept raw: the letters are cut from it again whenever cutting improves. */
export interface WrittenLine {
  text: string;
  strokes: Stroke[];
  pointerType: string;
  lang: string;
  at: number;
}

export interface AlignedLetter {
  char: string;
  index: number;
  strokes: Stroke[];
  entry: Anchor | null;
  exit: Anchor | null;
  confidence: number;
}
export interface AlignedLine {
  letters: AlignedLetter[];
  labels: number[][];
  slant: number;
  baseline: number;
  xHeight: number;
  ok: boolean;
}

export interface Style {
  variants: number;
  seed: number;
  weight: number;
  pressure: number;
  jitter: number;
  slant: number;
  letterSpacing: number;
  wordSpacing: number;
  connect: boolean;
  bridge: boolean;
  interpolate: boolean;
  fantasy: number;
  kerning: boolean;
  pairs: boolean;
  derive: boolean;
  lineJitter: number;
  sag: number;
}

export const BASE_STYLE: Style = {
  variants: 7,
  seed: 1,
  weight: 52,
  pressure: 0.55,
  jitter: 0.5,
  slant: 0,
  letterSpacing: 45,
  wordSpacing: 280,
  connect: true,
  bridge: true,
  interpolate: true,
  fantasy: 1,
  kerning: true,
  pairs: true,
  derive: true,
  lineJitter: 0.3,
  sag: 0.3,
};

/** «Аккуратность»: 0 чистовик, 1 обычно, 2 на коленке. The only handwriting knob left besides the pen. */
export function styleFor(neatness: number): Style {
  const n = Math.max(0, Math.min(2, neatness));
  const lerp = (a: number, b: number, c: number) => (n <= 1 ? a + (b - a) * n : b + (c - b) * (n - 1));
  return {
    ...BASE_STYLE,
    jitter: lerp(0.3, 0.5, 0.85),
    lineJitter: lerp(0.12, 0.3, 0.65),
    sag: lerp(0.1, 0.3, 0.7),
    fantasy: lerp(0.6, 1, 1.4),
  };
}
