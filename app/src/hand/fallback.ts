// Widths of characters the hand has no letters for (drawn in a fallback
// font), so the core leaves the right room for them.
import { FALLBACK_FONTS } from './store';

const cache = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null = null;

export function fallbackWidths(text: string, has: (ch: string) => boolean): Record<string, number> {
  ctx ??= document.createElement('canvas').getContext('2d');
  const out: Record<string, number> = {};
  for (const ch of new Set(text)) {
    if (/\s/u.test(ch) || has(ch)) continue;
    let w = cache.get(ch);
    if (w === undefined && ctx) {
      ctx.font = `1000px ${FALLBACK_FONTS}`;
      w = ctx.measureText(ch).width;
      cache.set(ch, w);
    }
    if (w !== undefined) out[ch] = w;
  }
  return out;
}
