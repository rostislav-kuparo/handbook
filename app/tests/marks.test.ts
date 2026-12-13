// Finding a blank's points on a picture drawn here: the picture's pixels go in
// through stand-ins for createImageBitmap / OffscreenCanvas (the only browser
// parts findMarks touches), everything after that is the app's own code.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMarks, freeAreas, markMm } from '../src/bridge/marks';
import type { Blank } from '../src/bridge/blank';

const W = 1000;
const H = 1414; // A4 upright: about 4.96 px per mm on the sheet

/** A white picture to draw black ink into. */
function picture() {
  const ink = new Uint8Array(W * H);
  const dot = (x: number, y: number) => {
    const [xi, yi] = [Math.round(x), Math.round(y)];
    if (xi >= 0 && yi >= 0 && xi < W && yi < H) ink[yi * W + xi] = 1;
  };
  return {
    ink,
    /** A line 2 px thick. */
    line(x0: number, y0: number, x1: number, y1: number) {
      const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0)) * 2;
      for (let i = 0; i <= n; i++) {
        const [x, y] = [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n];
        dot(x, y);
        dot(x + (y1 === y0 ? 0 : 1), y + (y1 === y0 ? 1 : 0));
      }
    },
    /** A ring: ink between radii r0 and r1. */
    ring(cx: number, cy: number, r0: number, r1: number) {
      for (let y = Math.floor(cy - r1); y <= cy + r1; y++)
        for (let x = Math.floor(cx - r1); x <= cx + r1; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d >= r0 && d <= r1) dot(x, y);
        }
    },
    /** A ring with a square hole (a letter like «В», «О» in a square font). */
    box(x0: number, y0: number, w: number, h: number, t = 2) {
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x < x0 + t || x >= x0 + w - t || y < y0 + t || y >= y0 + h - t) dot(x, y);
    },
    fill(x0: number, y0: number, w: number, h: number) {
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) dot(x, y);
    },
  };
}

/** Lets the app's pixels() read `ink` as the picture. */
function serve(ink: Uint8Array) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < ink.length; i++) {
    const v = ink[i] ? 0 : 255;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  vi.stubGlobal('createImageBitmap', async () => ({ width: W, height: H, close() {} }));
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return { fillStyle: '', fillRect() {}, drawImage() {}, getImageData: () => ({ data }) };
      }
    },
  );
}

let n = 0;
const blank = (): Blank => ({ id: `synthetic-${++n}`, name: 'синтетический', image: new Blob([]), px: [W, H], format: 'a4', landscape: false, white: 245 });
/** A mark back on the picture, px. */
const px = (m: { u: number; v: number }) => ({ x: m.u * W, y: m.v * H });
const near = (ms: { u: number; v: number; kind: string }[], x: number, y: number, r = 4) => ms.filter((m) => Math.hypot(px(m).x - x, px(m).y - y) <= r);

afterEach(() => vi.unstubAllGlobals());

describe('findMarks on a synthetic blank', () => {
  const p = picture();
  // A frame whose sides run on past the corners (crosses at the corners).
  p.line(70, 100, 930, 100);
  p.line(70, 500, 930, 500);
  p.line(100, 70, 100, 530);
  p.line(900, 70, 900, 530);
  // A line with two free ends.
  p.line(200, 700, 700, 700);
  // Printed points: a small circle with a line leaving it, a lone small circle.
  p.ring(300, 900, 5.5, 7.5);
  p.line(308, 900, 360, 900);
  p.ring(600, 900, 5.5, 7.5);
  // Letters: «ооо» (rings side by side, as in a word), a square «О», a solid blob, a «Ш»-like comb.
  for (const x of [400, 417, 434]) p.ring(x, 1100, 5.5, 7.5);
  p.box(600, 1090, 14, 16);
  p.fill(700, 1092, 10, 12);
  p.line(800, 1090, 800, 1106);
  p.line(806, 1090, 806, 1106);
  p.line(812, 1090, 812, 1106);
  p.line(800, 1106, 812, 1106);

  it('finds the printed points, not the letters', async () => {
    serve(p.ink);
    const ms = await findMarks(blank());
    const circles = ms.filter((m) => m.kind === 'circle');
    expect(near(circles, 300, 900)).toHaveLength(1);
    expect(near(circles, 600, 900)).toHaveLength(1);
    expect(circles).toHaveLength(2);
    // Nothing at all on the letters.
    expect(ms.filter((m) => px(m).y > 1080 && px(m).y < 1120)).toEqual([]);
  });

  it('finds the ends of the line and the frame’s corners', async () => {
    serve(p.ink);
    const ms = await findMarks(blank());
    expect(near(ms, 200, 700, 6).map((m) => m.kind)).toEqual(['end']);
    expect(near(ms, 700, 700, 6).map((m) => m.kind)).toEqual(['end']);
    for (const [x, y] of [
      [100, 100],
      [900, 100],
      [100, 500],
      [900, 500],
    ])
      expect(near(ms, x, y, 6).map((m) => m.kind)).toEqual(['cross']);
    // No crossing where the line leaves the printed point.
    expect(near(ms, 300, 900, 12).map((m) => m.kind)).toEqual(['circle']);
  });

  it('numbers them in reading order: top to bottom, then left to right', async () => {
    serve(p.ink);
    const b = blank();
    const ms = await findMarks(b);
    const at = ms.map((m) => markMm(b, m));
    for (let i = 1; i < at.length; i++) {
      const [a, c] = [at[i - 1], at[i]];
      expect(Math.round(a.y / 8) < Math.round(c.y / 8) || (Math.round(a.y / 8) === Math.round(c.y / 8) && a.x <= c.x)).toBe(true);
    }
  });

  it('an empty sheet has no points, and its free places fit on it', async () => {
    serve(new Uint8Array(W * H));
    const b = blank();
    expect(await findMarks(b)).toEqual([]);
    const areas = await freeAreas(b, 3);
    expect(areas.length).toBeGreaterThan(0);
    for (const a of areas) {
      expect(a.w).toBeGreaterThanOrEqual(25);
      expect(a.h).toBeGreaterThanOrEqual(12);
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w).toBeLessThanOrEqual(210);
      expect(a.y + a.h).toBeLessThanOrEqual(297);
    }
  });

  it('free places keep off the printing', async () => {
    serve(p.ink);
    const b = blank();
    const areas = await freeAreas(b, 8);
    // The frame's box on the sheet, mm.
    const tl = markMm(b, { u: 100 / W, v: 100 / H, kind: 'free' });
    const br = markMm(b, { u: 900 / W, v: 500 / H, kind: 'free' });
    for (const a of areas) {
      const crossesTop = a.y < tl.y && a.y + a.h > tl.y && a.x < br.x && a.x + a.w > tl.x;
      expect(crossesTop).toBe(false);
    }
  });
});
