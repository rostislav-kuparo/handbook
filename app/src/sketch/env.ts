// What the drawings (carried over from Handbook 1) need from the rest of the
// program, in Handbook 2's terms. Everything else in this folder is the old code.
import { engine as core, type ParagraphRender } from '../engine/client';
import { fallbackWidths as measure } from '../hand/fallback';
import { LINE_UNITS } from '../hand/inkSvg';
import { getHand } from '../hand/store';
import { styleFor, type Sample, type Style } from '../hand/types';

export type { Sample, Style };
export { FALLBACK_FONTS } from '../hand/store';

export const LINE_HEIGHT_UNITS = LINE_UNITS;
export type ScriptKind = 'sub' | 'sup';
export const SCRIPT_SCALE = 0.65;
export const SCRIPT_SHIFT: Record<ScriptKind, number> = { sub: -0.18, sup: 0.36 };

/** Which variants of each letter were used last (passed from text to text so they do not repeat). */
export type Deal = Record<string, number[]>;

/** The points' signs, by GeoGebra's point style: 0 filled, 1 cross ×, 2 open circle, 3 plus +. */
export const POINT_SIGNS = ['●', '✕', '○', '✛'] as const;
/** The exact place of the point on the old studio's sheet, font units. */
export const POINT_CENTER = { x: 750, y: 225 };

let byCharOf: { from: unknown; map: Map<string, Sample[]> } | null = null;

/** The handwriting as the drawings read it. */
export function getHandwriting() {
  const h = getHand();
  const from = h.cut.length * 1e6 + h.imported.length + h.fontVersion * 1e12;
  if (byCharOf?.from !== from) {
    const map = new Map<string, Sample[]>();
    for (const s of [...h.cut, ...h.imported]) {
      const list = map.get(s.char);
      if (list) list.push(s);
      else map.set(s.char, [s]);
    }
    byCharOf = { from, map };
  }
  return { style: styleFor(h.neatness), fontVersion: h.fontVersion, byChar: byCharOf.map };
}

export const hasGlyph = (ch: string) => getHand().chars.has(ch);

export const fallbackWidths = measure;

/** The pen a drawing is drawn with. */
export interface DrawPen {
  tool: 'pen' | 'pencil';
  color: string | null;
  labelsInPen: boolean;
  wobble: number;
  weight: number;
  pressure: number;
  overshoot: number;
  points: number;
  joins: number;
  compass: boolean;
}
export const DEFAULT_DRAW_PEN: DrawPen = { tool: 'pen', color: null, labelsInPen: false, wobble: 1, weight: 1, pressure: 1, overshoot: 1, points: 1, joins: 1, compass: true };

interface CharStyles {
  scales: number[];
  colors: number[];
  shifts?: number[];
  deal?: Deal;
}

/** The engine with Handbook 1's call shape (fallback widths measured here). */
export const engine = {
  renderParagraph: (text: string, width: number, lineHeight: number, seed: number, cs: CharStyles) =>
    core.renderParagraph(text, width, lineHeight, seed, measure(text, (c) => getHand().written.has(c)), cs as unknown as Record<string, unknown>) as Promise<
      ParagraphRender & { deal: Deal }
    >,
};
