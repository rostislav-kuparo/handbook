// A paragraph render from the core → SVG markup (font units, y down).
import type { ParagraphRender } from '../engine/client';
import { FALLBACK_FONTS } from './store';
import { lineTransform, type LineLook } from './realism';

export const LINE_HEIGHT_EM = 1.6;
export const LINE_UNITS = LINE_HEIGHT_EM * 1000;
const ASCENT = 850;
const DESCENT = 300;
/** The core puts the first baseline at y = ASCENT; CSS puts it half a leading lower. */
export const INK_TOP = ASCENT - ((LINE_UNITS - (ASCENT + DESCENT)) / 2 + ASCENT);

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** SVG for a paragraph `widthUnits` wide; `lines` at least this many lines tall. */
export function inkSvg(r: ParagraphRender, widthUnits: number, lines = r.lines): string {
  const h = Math.max(lines, r.lines, 1) * LINE_UNITS;
  const fb = r.fallback
    .map((f) => `<text x="${f.x.toFixed(1)}" y="${f.y.toFixed(1)}" font-size="${(1000 * f.scale).toFixed(0)}">${esc(f.ch)}</text>`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${INK_TOP} ${widthUnits.toFixed(1)} ${h}" ` +
    `style="width:100%;height:${h / 1000}em" preserveAspectRatio="xMinYMin meet">` +
    `<path d="${r.d}"/>` +
    (fb ? `<g font-family='${FALLBACK_FONTS.replace(/"/g, '')}'>${fb}</g>` : '') +
    `</svg>`
  );
}

/** A paragraph's ink, kept per line so the lines can go onto different sheets. */
export interface InkEntry {
  svg: string;
  /** Path data of each line (font units, the paragraph's coordinates). */
  lines: string[];
  fallback: ParagraphRender['fallback'];
  /** Where its lines start (text offsets), as the editor broke them. */
  breaks: number[];
  widthUnits: number;
}

export function inkEntry(r: ParagraphRender, widthUnits: number, breaks: number[]): InkEntry {
  const lines = breaks.length + 1;
  return {
    breaks,
    widthUnits,
    svg: inkSvg(r, widthUnits, lines),
    lines: r.lineD.map((parts) => parts.map((p) => p.d).join('')),
    fallback: r.fallback,
  };
}

export const escXml = esc;

/**
 * The paragraph's ink with room left in it where a sheet ends: lines from
 * `gap.line` on go `gap.units` lower (font units). Several gaps add up.
 * `looks`: each line's own look (a tired hand, another pen), if any.
 */
export function inkSvgGapped(e: InkEntry, gaps: { line: number; units: number }[], looks?: LineLook[]): string {
  const n = Math.max(e.lines.length, e.breaks.length + 1, 1);
  const shift = (line: number) => gaps.reduce((s, g) => (line >= g.line ? s + g.units : s), 0);
  const h = n * LINE_UNITS + shift(n);
  const attrs = (j: number) => {
    const look = looks?.[j];
    const t = [shift(j) ? `translate(0 ${shift(j).toFixed(1)})` : '', look ? lineTransform(look, j) : ''].filter(Boolean).join(' ');
    return (t ? ` transform="${t}"` : '') + (look?.color ? ` fill="${look.color}"` : '') + (look && look.alpha < 0.999 ? ` fill-opacity="${look.alpha.toFixed(3)}"` : '');
  };
  const paths = e.lines.map((d, j) => (d ? `<path${attrs(j)} d="${d}"/>` : '')).join('');
  const fb = e.fallback
    .map((f) => `<text${attrs(f.line)} x="${f.x.toFixed(1)}" y="${f.y.toFixed(1)}" font-size="${(1000 * f.scale).toFixed(0)}">${esc(f.ch)}</text>`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${INK_TOP} ${e.widthUnits.toFixed(1)} ${h}" ` +
    `style="width:100%;height:${h / 1000}em;overflow:visible" preserveAspectRatio="xMinYMin meet">` +
    paths +
    (fb ? `<g font-family='${FALLBACK_FONTS.replace(/"/g, '')}'>${fb}</g>` : '') +
    `</svg>`
  );
}
