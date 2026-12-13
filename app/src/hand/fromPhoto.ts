// Handwriting from a photo of a written page: the ink is found, the notebook
// ruling removed, the page cut into text lines and each line's ink thinned
// into pen-like strokes in font units (1000/em, y up, baseline 0), the way
// the pen strip records them. Pure computation: runs in a worker.
import type { InkPoint, Stroke } from './types';

export interface PhotoLine {
  /** Font units, ordered left to right, t increasing. */
  strokes: Stroke[];
  /** The line's area in the input image, px. */
  box: { x: number; y: number; w: number; h: number };
  /** Image px (y) of the baseline (the stroke centre line). */
  baseline: number;
  /** Image px, centre line to centre line. */
  xHeight: number;
}
export interface PhotoPage {
  lines: PhotoLine[];
  width: number;
  height: number;
  /** The processing scale used, input px → work px. */
  scale: number;
}
export interface PageImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** x-height (ink, work px) the page is rescaled to before thinning. */
const TARGET_XH = 28;
/** The strip's dashed x-height guide, font units. */
const XH_UNITS = 450;
/** Pen speed, font units per ms, and the pause between strokes. */
const SPEED = 2.5;
const GAP_MS = 120;
/** Points along a stroke at most this far apart, font units. */
const STEP = 30;
const PAD = 3;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function median(a: ArrayLike<number>): number {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  return s[s.length >> 1];
}

export function linesFromPage(img: PageImage, opts: { onProgress?: (stage: string) => void } = {}): PhotoPage {
  const say = opts.onProgress ?? (() => {});
  const W = img.width;
  const H = img.height;
  const long = Math.max(W, H);
  say('gray');
  const gray = toGray(img);

  // A quick look at a modest size tells how big the writing is.
  say('probe');
  const s1 = Math.min(1, 1600 / long);
  const probe = analyse(gray, W, H, s1, Math.max(8, Math.round((long * s1) / 70)), () => {});
  // x-height by ink: lines with more writing count more.
  const xhs: { xh: number; ink: number }[] = [];
  let inkSum = 0;
  for (const li of probe.lines) {
    const c = cropLine(probe, li);
    const m = measure(c, probe.sw, probe.hTyp);
    if (!m) continue;
    let ink = 0;
    for (let i = 0; i < c.m.length; i++) ink += c.m[i];
    xhs.push({ xh: m.xhInk, ink });
    inkSum += ink;
  }
  let scale = Math.min(1, 2000 / long);
  if (xhs.length) {
    xhs.sort((a, b) => a.xh - b.xh);
    let acc = 0;
    let xh = xhs[xhs.length - 1].xh;
    for (const v of xhs) {
      acc += v.ink;
      if (acc * 2 >= inkSum) {
        xh = v.xh;
        break;
      }
    }
    scale = clamp((s1 * TARGET_XH) / xh, 0.05, Math.min(2, 4000 / long));
  }
  let an = probe;
  if (!xhs.length || Math.abs(scale / s1 - 1) > 0.1) {
    an = analyse(gray, W, H, scale, Math.round(TARGET_XH * 1.5), say);
  } else scale = s1;

  say('strokes');
  const lines: PhotoLine[] = [];
  for (const li of an.lines) {
    const l = traceLine(an, li, scale);
    if (l) lines.push(l);
  }
  return { lines, width: W, height: H, scale };
}

// ---------------------------------------------------------------- pixels

/** Darkness that keeps pen ink dark but lifts light or saturated ruling: (luma + max channel) / 2. */
function toGray(img: PageImage): Uint8Array {
  const { data, width, height } = img;
  const n = width * height;
  const g = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = data[j + 3] / 255;
    const r = 255 - (255 - data[j]) * a;
    const gg = 255 - (255 - data[j + 1]) * a;
    const b = 255 - (255 - data[j + 2]) * a;
    const l = 0.299 * r + 0.587 * gg + 0.114 * b;
    const v = r > gg ? (r > b ? r : b) : gg > b ? gg : b;
    g[i] = (l + v) * 0.5;
  }
  return g;
}

interface Gray {
  g: Uint8Array;
  w: number;
  h: number;
}

function resample(src: Uint8Array, W: number, H: number, s: number): Gray {
  const w = Math.max(1, Math.round(W * s));
  const h = Math.max(1, Math.round(H * s));
  const g = new Uint8Array(w * h);
  if (w === W && h === H) {
    g.set(src);
    return { g, w, h };
  }
  if (s < 0.7) {
    // Area average.
    const xs = new Int32Array(w + 1);
    for (let x = 0; x <= w; x++) xs[x] = Math.min(W, Math.round((x * W) / w));
    const acc = new Float32Array(W);
    for (let y = 0; y < h; y++) {
      const sy0 = Math.min(H - 1, Math.round((y * H) / h));
      const sy1 = Math.min(H, Math.max(sy0 + 1, Math.round(((y + 1) * H) / h)));
      acc.fill(0);
      for (let sy = sy0; sy < sy1; sy++) {
        const r = sy * W;
        for (let x = 0; x < W; x++) acc[x] += src[r + x];
      }
      const rows = sy1 - sy0;
      for (let x = 0; x < w; x++) {
        const a = Math.min(W - 1, xs[x]);
        const b = Math.min(W, Math.max(a + 1, xs[x + 1]));
        let sum = 0;
        for (let k = a; k < b; k++) sum += acc[k];
        g[y * w + x] = sum / ((b - a) * rows);
      }
    }
  } else {
    // Bilinear.
    for (let y = 0; y < h; y++) {
      const sy = clamp(((y + 0.5) * H) / h - 0.5, 0, H - 1);
      const y0 = Math.floor(sy);
      const y1 = Math.min(H - 1, y0 + 1);
      const fy = sy - y0;
      for (let x = 0; x < w; x++) {
        const sx = clamp(((x + 0.5) * W) / w - 0.5, 0, W - 1);
        const x0 = Math.floor(sx);
        const x1 = Math.min(W - 1, x0 + 1);
        const fx = sx - x0;
        const top = src[y0 * W + x0] * (1 - fx) + src[y0 * W + x1] * fx;
        const bot = src[y1 * W + x0] * (1 - fx) + src[y1 * W + x1] * fx;
        g[y * w + x] = top * (1 - fy) + bot * fy;
      }
    }
  }
  return { g, w, h };
}

/** Sauvola with a sliding box window of radius r: ink is dark against the local paper. */
function binarize({ g, w, h }: Gray, r: number): Uint8Array {
  const K = 0.25;
  const MIN_CONTRAST = 18;
  const out = new Uint8Array(w * h);
  const cs = new Float64Array(w);
  const cs2 = new Float64Array(w);
  const addRow = (y: number, sign: number) => {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const v = g[o + x];
      cs[x] += sign * v;
      cs2[x] += sign * v * v;
    }
  };
  for (let y = 0; y < Math.min(h, r); y++) addRow(y, 1);
  for (let y = 0; y < h; y++) {
    if (y + r < h) addRow(y + r, 1);
    if (y - r - 1 >= 0) addRow(y - r - 1, -1);
    const ny = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
    let s = 0;
    let s2 = 0;
    for (let x = 0; x < Math.min(w, r); x++) {
      s += cs[x];
      s2 += cs2[x];
    }
    const o = y * w;
    for (let x = 0; x < w; x++) {
      if (x + r < w) {
        s += cs[x + r];
        s2 += cs2[x + r];
      }
      if (x - r - 1 >= 0) {
        s -= cs[x - r - 1];
        s2 -= cs2[x - r - 1];
      }
      const n = (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1) * ny;
      const m = s / n;
      const sd = Math.sqrt(Math.max(0, s2 / n - m * m));
      const t = m * (1 + K * (sd / 128 - 1));
      const v = g[o + x];
      if (v < t && m - v > MIN_CONTRAST) out[o + x] = 1;
    }
  }
  return out;
}

/** Length of the row run through each ink pixel; gaps up to `gap` px don't break a run. */
function hRuns(bin: Uint8Array, w: number, h: number, gap = 0): Uint16Array {
  const r = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let x = 0;
    while (x < w) {
      if (!bin[o + x]) {
        x++;
        continue;
      }
      let e = x + 1;
      for (;;) {
        while (e < w && bin[o + e]) e++;
        let g = e;
        while (g < w && !bin[o + g] && g - e < gap) g++;
        if (g < w && bin[o + g] && g > e) e = g;
        else break;
      }
      const len = Math.min(65535, e - x);
      for (let k = x; k < e; k++) r[o + k] = len;
      x = e;
    }
  }
  return r;
}

function vRuns(bin: Uint8Array, w: number, h: number): Uint16Array {
  const r = new Uint16Array(w * h);
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!bin[y * w + x]) {
        y++;
        continue;
      }
      let e = y;
      while (e < h && bin[e * w + x]) e++;
      const len = Math.min(65535, e - y);
      for (let k = y; k < e; k++) r[k * w + x] = len;
      y = e;
    }
  }
  return r;
}

function transpose(src: Uint8Array, w: number, h: number, out: Uint8Array = new Uint8Array(w * h)): Uint8Array {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) out[x * h + y] = src[o + x];
  }
  return out;
}

/** Ruling bands found by removeRows: mask[y * n + strip], strips of `step` px. */
interface Bands {
  mask: Uint8Array;
  n: number;
  step: number;
}

/**
 * Erases ruling along rows. In vertical strips (a straightened page still
 * tilts a little), bands of rows that long thin runs cover; there, pixels whose
 * run across the line is no thicker than the line go (letters crossing it are
 * thicker there and stay).
 */
function removeRows(bin: Uint8Array, w: number, h: number, minLong: number): Bands {
  // Runs along the row with small gaps bridged: noisy, dashed ruling still reads as long.
  const hr = hRuns(bin, w, h, 4);
  const vr = vRuns(bin, w, h);
  const ns = Math.max(1, Math.round(w / Math.max(100, 2 * minLong)));
  const step = Math.ceil(w / ns);
  const mask = new Uint8Array(h * ns);
  const kill = new Uint8Array(w * h);
  let any = false;
  const cov = new Float32Array(h);
  const rule = new Uint8Array(h);
  const hist = new Uint32Array(64);
  for (let s = 0; s < ns; s++) {
    const xa = s * step;
    const xb = Math.min(w, xa + step);
    if (xb <= xa) continue;
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let c = 0;
      for (let x = xa; x < xb; x++) if (hr[o + x] >= minLong) c++;
      cov[y] = c;
    }
    for (let y = 0; y < h; y++) {
      const c = cov[y] + (y > 0 ? cov[y - 1] : 0) + (y < h - 1 ? cov[y + 1] : 0);
      rule[y] = c >= 0.35 * (xb - xa) ? 1 : 0;
    }
    for (let y = 0; y < h; ) {
      if (!rule[y]) {
        y++;
        continue;
      }
      let y1 = y;
      while (y1 + 1 < h && rule[y1 + 1]) y1++;
      hist.fill(0);
      let n = 0;
      for (let yy = y; yy <= y1; yy++) {
        const o = yy * w;
        for (let x = xa; x < xb; x++) {
          if (hr[o + x] >= minLong) {
            hist[Math.min(63, vr[o + x])]++;
            n++;
          }
        }
      }
      let thick = 1;
      for (let k = 0, acc = 0; k < 64; k++) {
        acc += hist[k];
        if (acc * 4 >= n * 3) {
          thick = Math.max(1, k);
          break;
        }
      }
      // Thicker than a printed line: writing, not ruling.
      if (y1 - y + 1 > 2 * thick + 6) {
        y = y1 + 1;
        continue;
      }
      // Where the line runs: a straight fit through its long-run pixels.
      let sn = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y1 + 2); yy++) {
        const o = yy * w;
        for (let x = xa; x < xb; x++) {
          if (hr[o + x] < minLong) continue;
          const u = x - xa;
          sn++;
          sx += u;
          sy += yy;
          sxx += u * u;
          sxy += u * yy;
        }
      }
      const den = sn * sxx - sx * sx;
      const slope = sn > 1 && Math.abs(den) > 1e-9 ? clamp((sn * sxy - sx * sy) / den, -0.1, 0.1) : 0;
      const icpt = sn ? (sy - slope * sx) / sn : (y + y1) / 2;
      // Erase only ink runs across the line that stay within its thickness: a
      // letter touching the line, or just passing near it, keeps its pixels.
      const half = thick / 2 + 1;
      const minRun = Math.max(4, 3 * thick);
      for (let x = xa; x < xb; x++) {
        const c = icpt + slope * (x - xa);
        const lo = Math.max(0, Math.floor(c - half));
        const hi = Math.min(h - 1, Math.ceil(c + half));
        for (let yy = lo; yy <= hi; yy++) mask[yy * ns + s] = 1;
        for (let yy = lo; yy <= hi; ) {
          if (!bin[yy * w + x]) {
            yy++;
            continue;
          }
          let s0 = yy;
          while (s0 > 0 && bin[(s0 - 1) * w + x]) s0--;
          let e0 = yy;
          while (e0 < h - 1 && bin[(e0 + 1) * w + x]) e0++;
          if (s0 >= lo && e0 <= hi) {
            for (let k = s0; k <= e0; k++) {
              if (hr[k * w + x] >= minRun) {
                kill[k * w + x] = 1;
                any = true;
              }
            }
          }
          yy = e0 + 1;
        }
      }
      y = y1 + 1;
    }
  }
  if (any) for (let p = 0; p < w * h; p++) if (kill[p]) bin[p] = 0;
  return { mask, n: ns, step };
}

/** 8-connected components, labels 1..n. */
function label(bin: Uint8Array, w: number, h: number): { lab: Int32Array; n: number } {
  const lab = new Int32Array(w * h);
  let parent = new Int32Array(4096);
  let n = 0;
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const unite = (a: number, b: number) => {
    a = find(a);
    b = find(b);
    if (a < b) parent[b] = a;
    else if (b < a) parent[a] = b;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!bin[p]) continue;
      let l = 0;
      const take = (q: number) => {
        const m = lab[q];
        if (!m) return;
        if (!l) l = m;
        else if (m !== l) unite(l, m);
      };
      if (x > 0) take(p - 1);
      if (y > 0) {
        if (x > 0) take(p - w - 1);
        take(p - w);
        if (x < w - 1) take(p - w + 1);
      }
      if (!l) {
        n++;
        if (n >= parent.length) {
          const np = new Int32Array(parent.length * 2);
          np.set(parent);
          parent = np;
        }
        parent[n] = n;
        l = n;
      }
      lab[p] = l;
    }
  }
  const map = new Int32Array(n + 1);
  let m = 0;
  for (let i = 1; i <= n; i++) {
    const r = find(i);
    map[i] = r === i ? ++m : map[r];
  }
  for (let p = 0; p < w * h; p++) if (lab[p]) lab[p] = map[lab[p]];
  return { lab, n: m };
}

function smooth1d(a: Float32Array, sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let ks = 0;
  for (let i = -r; i <= r; i++) ks += k[i + r] = Math.exp((-i * i) / (2 * sigma * sigma));
  const out = new Float32Array(a.length);
  for (let y = 0; y < a.length; y++) {
    let s = 0;
    for (let i = -r; i <= r; i++) {
      const j = y + i;
      if (j >= 0 && j < a.length) s += a[j] * k[i + r];
    }
    out[y] = s / ks;
  }
  return out;
}

// ---------------------------------------------------------------- page → lines

interface Band {
  idx: number;
  comps: number[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Analysis {
  w: number;
  h: number;
  lab: Int32Array;
  x0: Int32Array;
  y0: Int32Array;
  x1: Int32Array;
  y1: Int32Array;
  /** Per label: line index or -1. */
  lineOf: Int32Array;
  /** Per label: a dot (і, ї, punctuation). */
  dot: Uint8Array;
  sw: number;
  hTyp: number;
  lines: Band[];
}

function analyse(gray: Uint8Array, W: number, H: number, s: number, r: number, say: (stage: string) => void): Analysis {
  const gr = resample(gray, W, H, s);
  const { w, h } = gr;
  say('ink');
  const bin = binarize(gr, r);

  say('ruling');
  const minLong = Math.max(40, Math.round(Math.max(w, h) / 30));
  const bandRows = removeRows(bin, w, h, minLong);
  const t = transpose(bin, w, h);
  const bandCols = removeRows(t, h, w, minLong);
  transpose(t, h, w, bin);

  say('lines');
  const { lab, n } = label(bin, w, h);
  const area = new Int32Array(n + 1);
  const x0 = new Int32Array(n + 1).fill(w);
  const y0 = new Int32Array(n + 1).fill(h);
  const x1 = new Int32Array(n + 1).fill(-1);
  const y1 = new Int32Array(n + 1).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = lab[y * w + x];
      if (!l) continue;
      area[l]++;
      if (x < x0[l]) x0[l] = x;
      if (x > x1[l]) x1[l] = x;
      if (y < y0[l]) y0[l] = y;
      if (y > y1[l]) y1[l] = y;
    }
  }

  // Stroke width: the median of the shorter run through each ink pixel.
  const hr = hRuns(bin, w, h);
  const vr = vRuns(bin, w, h);
  const hist = new Uint32Array(256);
  let total = 0;
  for (let p = 0; p < w * h; p++) {
    if (!bin[p]) continue;
    hist[Math.min(255, Math.min(hr[p], vr[p]))]++;
    total++;
  }
  let sw = 2;
  for (let k = 0, acc = 0; k < 256; k++) {
    acc += hist[k];
    if (acc * 2 >= total) {
      sw = Math.max(1, k);
      break;
    }
  }

  const minArea = Math.max(4, Math.round(0.7 * sw * sw));
  const hs: number[] = [];
  for (let l = 1; l <= n; l++) {
    const ch = y1[l] - y0[l] + 1;
    if (area[l] >= Math.max(3 * minArea, 2 * sw * sw) && ch >= 2 * sw) hs.push(ch);
  }
  const hTyp = Math.max(4 * sw, median(hs) || 6 * sw);

  // Pixels off the ruling bands: a component with hardly any is a leftover of the ruling.
  const offBand = new Int32Array(n + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const l = lab[o + x];
      if (!l) continue;
      const inRow = bandRows.mask[y * bandRows.n + Math.floor(x / bandRows.step)];
      const inCol = bandCols.mask[x * bandCols.n + Math.floor(y / bandCols.step)];
      if (!inRow && !inCol) offBand[l]++;
    }
  }
  const keep = new Uint8Array(n + 1);
  const dot = new Uint8Array(n + 1);
  for (let l = 1; l <= n; l++) {
    const bw = x1[l] - x0[l] + 1;
    const bh = y1[l] - y0[l] + 1;
    if (area[l] < minArea) continue;
    if (bh > 4 * hTyp || bw > 0.6 * w) continue;
    if (bw >= 8 * hTyp && bh <= 2 * sw + 1) continue;
    if (area[l] / (bw * bh) > 0.6 && Math.min(bw, bh) > 2 * hTyp) continue;
    const dotLike = Math.max(bw, bh) <= 2.5 * sw && area[l] <= 6 * sw * sw;
    if (offBand[l] <= 0.1 * area[l] && !dotLike) continue;
    keep[l] = 1;
    if (Math.max(bw, bh) <= 2.5 * sw && area[l] <= 6 * sw * sw) dot[l] = 1;
  }

  // Text lines: peaks of the smoothed row profile, cut at the valleys.
  const prof = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let c = 0;
    for (let x = 0; x < w; x++) {
      const l = lab[o + x];
      if (l && keep[l]) c++;
    }
    prof[y] = c;
  }
  const ps = smooth1d(prof, Math.max(2, 0.2 * hTyp));
  let mx = 0;
  for (let y = 0; y < h; y++) if (ps[y] > mx) mx = ps[y];
  const peaks: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    if (!(ps[y] >= 0.06 * mx && ps[y] > ps[y - 1] && ps[y] >= ps[y + 1])) continue;
    const last = peaks.length ? peaks[peaks.length - 1] : -1;
    if (last >= 0) {
      let v = Infinity;
      for (let k = last; k <= y; k++) if (ps[k] < v) v = ps[k];
      if (y - last < 0.75 * hTyp || v > 0.8 * Math.min(ps[last], ps[y])) {
        if (ps[y] > ps[last]) peaks[peaks.length - 1] = y;
        continue;
      }
    }
    peaks.push(y);
  }
  const cuts: number[] = [];
  for (let i = 0; i + 1 < peaks.length; i++) {
    let b = peaks[i];
    for (let y = peaks[i]; y <= peaks[i + 1]; y++) if (ps[y] < ps[b]) b = y;
    cuts.push(b);
  }

  // Each component goes to the band holding most of its pixels.
  const nb = peaks.length;
  const bandOf = new Int32Array(h);
  for (let y = 0, b = 0; y < h; y++) {
    while (b < cuts.length && y >= cuts[b]) b++;
    bandOf[y] = b;
  }
  const cnt = new Int32Array(n + 1);
  const best = new Int32Array(n + 1).fill(-1);
  const bestCnt = new Int32Array(n + 1);
  const second = new Int32Array(n + 1).fill(-1);
  const secondCnt = new Int32Array(n + 1);
  const touched: number[] = [];
  for (let b = 0; b < nb; b++) {
    const ya = b === 0 ? 0 : cuts[b - 1];
    const yb = b === nb - 1 ? h : cuts[b];
    for (let y = ya; y < yb; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        const l = lab[o + x];
        if (!l || !keep[l]) continue;
        if (!cnt[l]) touched.push(l);
        cnt[l]++;
      }
    }
    for (const l of touched) {
      if (cnt[l] > bestCnt[l]) {
        second[l] = best[l];
        secondCnt[l] = bestCnt[l];
        bestCnt[l] = cnt[l];
        best[l] = b;
      } else if (cnt[l] > secondCnt[l]) {
        secondCnt[l] = cnt[l];
        second[l] = b;
      }
      cnt[l] = 0;
    }
    touched.length = 0;
  }

  // Words of neighbouring lines touching (a descender on an ascender): cut at the valley.
  const splits: number[] = [];
  for (let l = 1; l <= n; l++) {
    const sc = secondCnt[l];
    if (second[l] >= 0 && Math.abs(second[l] - best[l]) === 1 && sc >= 0.3 * (sc + bestCnt[l]) && sc >= 6 * sw * sw) splits.push(l);
  }
  const nn = n + splits.length;
  const grow = (a: Int32Array) => {
    const b = new Int32Array(nn + 1);
    b.set(a);
    return b;
  };
  const X0 = grow(x0), Y0 = grow(y0), X1 = grow(x1), Y1 = grow(y1), BEST = grow(best);
  const DOT = new Uint8Array(nn + 1);
  DOT.set(dot);
  splits.forEach((l, i) => {
    const nl = n + 1 + i;
    const b2 = second[l];
    BEST[nl] = b2;
    X0[l] = X0[nl] = w;
    Y0[l] = Y0[nl] = h;
    X1[l] = X1[nl] = -1;
    Y1[l] = Y1[nl] = -1;
    for (let y = y0[l]; y <= y1[l]; y++) {
      const to = bandOf[y] === b2 ? nl : l;
      for (let x = x0[l]; x <= x1[l]; x++) {
        const p = y * w + x;
        if (lab[p] !== l) continue;
        lab[p] = to;
        if (x < X0[to]) X0[to] = x;
        if (x > X1[to]) X1[to] = x;
        if (y < Y0[to]) Y0[to] = y;
        if (y > Y1[to]) Y1[to] = y;
      }
    }
  });

  const groups: number[][] = Array.from({ length: nb }, () => []);
  for (let l = 1; l <= nn; l++) if (BEST[l] >= 0 && X1[l] >= 0) groups[BEST[l]].push(l);

  const lineOf = new Int32Array(nn + 1).fill(-1);
  const lines: Band[] = [];
  for (const all of groups) {
    // Stray marks far from the rest of the line (page edge, spiral, a speck) go.
    const body = all.filter((l) => !DOT[l]).sort((a, b) => X0[a] - X0[b]);
    const far = 3 * hTyp;
    const stray = new Set<number>();
    for (let i = 0; i < body.length; i++) {
      const l = body[i];
      if (X1[l] - X0[l] + 1 >= hTyp) continue;
      let left = Infinity;
      let right = Infinity;
      for (let j = 0; j < body.length; j++) {
        if (j === i) continue;
        const m = body[j];
        if (X1[m] < X0[l]) left = Math.min(left, X0[l] - X1[m]);
        else if (X0[m] > X1[l]) right = Math.min(right, X0[m] - X1[l]);
        else left = right = 0;
      }
      if (Math.min(left, right) > far) stray.add(l);
    }
    const kept = body.filter((l) => !stray.has(l));
    const comps = all.filter((l) => {
      if (stray.has(l)) return false;
      if (!DOT[l]) return true;
      return kept.some((m) => X0[l] >= X0[m] - hTyp && X1[l] <= X1[m] + hTyp);
    });
    // Some letter-sized ink, not only specks and dots.
    if (!comps.some((l) => !DOT[l] && Y1[l] - Y0[l] + 1 >= 0.5 * hTyp && X1[l] - X0[l] + 1 >= 2 * sw)) continue;
    const li: Band = { idx: lines.length, comps, x0: w, y0: h, x1: -1, y1: -1 };
    for (const l of comps) {
      lineOf[l] = li.idx;
      li.x0 = Math.min(li.x0, X0[l]);
      li.y0 = Math.min(li.y0, Y0[l]);
      li.x1 = Math.max(li.x1, X1[l]);
      li.y1 = Math.max(li.y1, Y1[l]);
    }
    lines.push(li);
  }
  return { w, h, lab, x0: X0, y0: Y0, x1: X1, y1: Y1, lineOf, dot: DOT, sw, hTyp, lines };
}

// ---------------------------------------------------------------- one line

interface Crop {
  m: Uint8Array;
  cw: number;
  ch: number;
  ox: number;
  oy: number;
  /** Dot centres, crop px. */
  dots: [number, number][];
}

function cropLine(an: Analysis, li: Band): Crop {
  const ox = li.x0 - PAD;
  const oy = li.y0 - PAD;
  const cw = li.x1 - li.x0 + 1 + 2 * PAD;
  const ch = li.y1 - li.y0 + 1 + 2 * PAD;
  const m = new Uint8Array(cw * ch);
  for (let y = li.y0; y <= li.y1; y++) {
    for (let x = li.x0; x <= li.x1; x++) {
      const l = an.lab[y * an.w + x];
      if (l && an.lineOf[l] === li.idx && !an.dot[l]) m[(y - oy) * cw + x - ox] = 1;
    }
  }
  const dots: [number, number][] = [];
  for (const l of li.comps) {
    if (an.dot[l]) dots.push([(an.x0[l] + an.x1[l] + 1) / 2 - ox, (an.y0[l] + an.y1[l] + 1) / 2 - oy]);
  }
  return { m, cw, ch, ox, oy, dots };
}

/** Body band of the row profile: baseline and x-height, centre-line based (crop px). */
function measure(c: Crop, sw: number, hTyp: number): { base: number; xh: number; xhInk: number } | null {
  const { m, cw, ch } = c;
  const prof = new Float32Array(ch);
  let total = 0;
  for (let y = 0; y < ch; y++) {
    let s = 0;
    for (let x = 0, o = y * cw; x < cw; x++) s += m[o + x];
    prof[y] = s;
    total += s;
  }
  if (!total) return null;
  const ps = smooth1d(prof, Math.max(0.7, sw / 2));
  let ym = 0;
  for (let y = 0; y < ch; y++) if (ps[y] > ps[ym]) ym = y;
  const M = ps[ym];
  const thr = 0.3 * M;
  let top = ym;
  let bot = ym;
  const grow = () => {
    while (top > 0 && ps[top - 1] >= thr) top--;
    while (bot < ch - 1 && ps[bot + 1] >= thr) bot++;
  };
  grow();
  // A body with weak middle rows: join a strong run close by.
  for (let pass = 0; pass < 2; pass++) {
    const span = bot - top + 1;
    for (let y = top - 1; y >= Math.max(0, top - span); y--) {
      if (ps[y] >= 0.6 * M) {
        top = y;
        break;
      }
    }
    for (let y = bot + 1; y <= Math.min(ch - 1, bot + span); y++) {
      if (ps[y] >= 0.6 * M) {
        bot = y;
        break;
      }
    }
    grow();
  }
  let xhInk = bot - top + 1;
  let baseInk = bot + 1;
  if (xhInk < 2 * sw) {
    xhInk = 0.55 * hTyp;
    baseInk = Math.min(ch - PAD, ym + xhInk / 2);
  }
  const xh = Math.max(xhInk - sw, 0.5 * xhInk);
  return { base: baseInk - sw / 2, xh, xhInk };
}

interface Edge {
  a: number;
  b: number;
  px: number[];
  alive: boolean;
}

function traceLine(an: Analysis, li: Band, scale: number): PhotoLine | null {
  const c = cropLine(an, li);
  const meas = measure(c, an.sw, an.hTyp);
  if (!meas) return null;
  const { cw, ch } = c;
  const sw = an.sw;
  const N = cw * ch;

  // Clean the shape: fill pin holes, round off ragged edges.
  const m = c.m;
  fillHoles(m, cw, ch, Math.max(2, Math.round(0.8 * sw * sw)));
  if (sw >= 3) majority(m, cw, ch);
  const dt = chamfer(m, cw, ch);

  const S = Uint8Array.from(m);
  thin(S, cw, ch);

  // Skeleton graph under m-adjacency (no staircase triangles).
  const nb = new Int32Array(8);
  const nbrs = (p: number, out: Int32Array): number => {
    let k = 0;
    const n = S[p - cw], s = S[p + cw], e = S[p + 1], w = S[p - 1];
    if (n) out[k++] = p - cw;
    if (s) out[k++] = p + cw;
    if (e) out[k++] = p + 1;
    if (w) out[k++] = p - 1;
    if (S[p - cw + 1] && !n && !e) out[k++] = p - cw + 1;
    if (S[p - cw - 1] && !n && !w) out[k++] = p - cw - 1;
    if (S[p + cw + 1] && !s && !e) out[k++] = p + cw + 1;
    if (S[p + cw - 1] && !s && !w) out[k++] = p + cw - 1;
    return k;
  };
  const deg = new Uint8Array(N);
  const skel: number[] = [];
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const p = y * cw + x;
      if (!S[p]) continue;
      deg[p] = nbrs(p, nb);
      skel.push(p);
    }
  }
  const nodeOf = new Int32Array(N).fill(-1);
  const nodes: { x: number; y: number; edges: number[]; px: number[] }[] = [];
  const dotsPx: [number, number][] = [...c.dots];
  for (const p of skel) {
    if (deg[p] === 2 || nodeOf[p] >= 0) continue;
    if (deg[p] === 0) {
      dotsPx.push([(p % cw) + 0.5, Math.floor(p / cw) + 0.5]);
      continue;
    }
    const id = nodes.length;
    const px = [p];
    nodeOf[p] = id;
    if (deg[p] >= 3) {
      // Junction pixels next to each other make one node.
      for (let i = 0; i < px.length; i++) {
        const q = px[i];
        for (const d of [-cw - 1, -cw, -cw + 1, -1, 1, cw - 1, cw, cw + 1]) {
          const r = q + d;
          if (S[r] && deg[r] >= 3 && nodeOf[r] < 0) {
            nodeOf[r] = id;
            px.push(r);
          }
        }
      }
    }
    let sx = 0;
    let sy = 0;
    for (const q of px) {
      sx += (q % cw) + 0.5;
      sy += Math.floor(q / cw) + 0.5;
    }
    nodes.push({ x: sx / px.length, y: sy / px.length, edges: [], px });
  }
  const edges: Edge[] = [];
  const visited = new Uint8Array(N);
  const seen = new Set<number>();
  const nb2 = new Int32Array(8);
  for (let v = 0; v < nodes.length; v++) {
    for (const p of nodes[v].px) {
      const k = nbrs(p, nb);
      for (let i = 0; i < k; i++) {
        const q = nb[i];
        if (nodeOf[q] === v) continue;
        if (nodeOf[q] >= 0) {
          const key = Math.min(p, q) * N + Math.max(p, q);
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ a: v, b: nodeOf[q], px: [p, q], alive: true });
          continue;
        }
        if (visited[q]) continue;
        const path = [p];
        let prev = p;
        let cur = q;
        while (nodeOf[cur] < 0) {
          visited[cur] = 1;
          path.push(cur);
          const kk = nbrs(cur, nb2);
          let next = -1;
          for (let j = 0; j < kk; j++) if (nb2[j] !== prev) next = nb2[j];
          if (next < 0 || visited[next]) break;
          prev = cur;
          cur = next;
        }
        if (nodeOf[cur] < 0) continue;
        path.push(cur);
        edges.push({ a: v, b: nodeOf[cur], px: path, alive: true });
      }
    }
  }
  // Closed loops with no ends (о written in one go).
  for (const p of skel) {
    if (deg[p] !== 2 || visited[p] || nodeOf[p] >= 0) continue;
    const path = [p];
    visited[p] = 1;
    let prev = p;
    nbrs(p, nb);
    let cur = nb[0];
    while (cur !== p && !visited[cur] && nodeOf[cur] < 0) {
      visited[cur] = 1;
      path.push(cur);
      const kk = nbrs(cur, nb2);
      let next = -1;
      for (let j = 0; j < kk; j++) if (nb2[j] !== prev) next = nb2[j];
      if (next < 0) break;
      prev = cur;
      cur = next;
    }
    if (cur === p) path.push(p);
    edges.push({ a: -1, b: -1, px: path, alive: true });
  }
  for (let e = 0; e < edges.length; e++) {
    const E = edges[e];
    if (E.a >= 0) nodes[E.a].edges.push(e);
    if (E.b >= 0 && E.b !== E.a) nodes[E.b].edges.push(e);
  }

  const pxLen = (px: number[]) => {
    let L = 0;
    for (let i = 1; i < px.length; i++) {
      const d = Math.abs(px[i] - px[i - 1]);
      L += d === 1 || d === cw ? 1 : Math.SQRT2;
    }
    return L;
  };
  const degOf = (v: number) => {
    let d = 0;
    for (const e of nodes[v].edges) if (edges[e].alive) d += edges[e].a === edges[e].b ? 2 : 1;
    return d;
  };

  // Prune spurs, tiny loops.
  const spur = Math.max(3, 1.3 * sw);
  for (let iter = 0; iter < 3; iter++) {
    let changed = false;
    for (const E of edges) {
      if (!E.alive) continue;
      const L = pxLen(E.px);
      if (E.a === E.b) {
        if (L < 2 * sw + 2) {
          E.alive = false;
          changed = true;
        }
        continue;
      }
      const da = degOf(E.a);
      const db = degOf(E.b);
      if (((da === 1 && db >= 3) || (db === 1 && da >= 3)) && L < spur) {
        E.alive = false;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Trace: from the leftmost free ends, at a junction go on the straightest way.
  const used = new Uint8Array(edges.length);
  const look = Math.max(3, Math.round(1.5 * sw));
  const dir = (px: number[], fromEnd: boolean): [number, number] => {
    const n = px.length;
    const i0 = fromEnd ? Math.max(0, n - 1 - look) : 0;
    const i1 = fromEnd ? n - 1 : Math.min(n - 1, look);
    const dx = (px[i1] % cw) - (px[i0] % cw);
    const dy = Math.floor(px[i1] / cw) - Math.floor(px[i0] / cw);
    const L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L];
  };
  const fromNode = (e: number, v: number, rev: boolean) => (rev || edges[e].a !== v ? [...edges[e].px].reverse() : edges[e].px);
  const COS_LIMIT = Math.cos((115 * Math.PI) / 180);
  const hasUnused = (v: number) => nodes[v].edges.some((e) => edges[e].alive && !used[e]);
  const walk = (v: number, e: number, rev: boolean): number[] => {
    const path = [...fromNode(e, v, rev)];
    used[e] = 1;
    let at = rev ? edges[e].a : edges[e].a === v ? edges[e].b : edges[e].a;
    while (at >= 0) {
      const [ix, iy] = dir(path, true);
      let best = -1;
      let bestRev = false;
      let bestCos = -2;
      for (const f of nodes[at].edges) {
        if (!edges[f].alive || used[f]) continue;
        const opts = edges[f].a === edges[f].b ? [false, true] : [edges[f].a !== at];
        for (const r of opts) {
          const px = r ? [...edges[f].px].reverse() : edges[f].px;
          const [ox, oy] = dir(px, false);
          let cos = ix * ox + iy * oy;
          // Short dead ends first: the pen goes up a stem and back before moving on.
          const end = r ? edges[f].a : edges[f].b;
          if (cos >= COS_LIMIT && end !== at && degOf(end) === 1 && pxLen(px) <= 1.6 * meas.xh) cos += 1;
          if (cos > bestCos) {
            bestCos = cos;
            best = f;
            bestRev = r;
          }
        }
      }
      if (best < 0 || bestCos < COS_LIMIT) break;
      const px = bestRev ? [...edges[best].px].reverse() : edges[best].px;
      for (const q of px) if (q !== path[path.length - 1]) path.push(q);
      used[best] = 1;
      const next = bestRev ? edges[best].a : edges[best].b;
      // A short dead end with more to write here: the pen goes back down it (u, n, т).
      if (next !== at && degOf(next) === 1 && pxLen(px) <= 1.6 * meas.xh && hasUnused(at)) {
        for (let i = px.length - 2; i >= 0; i--) path.push(px[i]);
        continue;
      }
      at = next;
    }
    return path;
  };
  const order = nodes.map((_, i) => i).sort((a, b) => nodes[a].x - nodes[b].x);
  const paths: number[][] = [];
  for (const v of order) {
    if (degOf(v) !== 1) continue;
    for (const e of nodes[v].edges) if (edges[e].alive && !used[e]) paths.push(walk(v, e, false));
  }
  for (const v of order) {
    for (;;) {
      let pick = -1;
      let pickRev = false;
      let bx = -2;
      for (const e of nodes[v].edges) {
        if (!edges[e].alive || used[e]) continue;
        const r = edges[e].a !== v;
        const [dx] = dir(r ? [...edges[e].px].reverse() : edges[e].px, false);
        if (dx > bx) {
          bx = dx;
          pick = e;
          pickRev = r;
        }
      }
      if (pick < 0) break;
      paths.push(walk(v, pick, pickRev));
    }
  }
  for (let e = 0; e < edges.length; e++) if (edges[e].a < 0 && edges[e].alive) paths.push(edges[e].px);

  // Pixel paths → smooth polylines with widths.
  interface Pts {
    x: number[];
    y: number[];
    w: number[];
    x0: number;
    x1: number;
  }
  const widthAt = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let d = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) d = Math.max(d, dt[clamp(yi + j, 0, ch - 1) * cw + clamp(xi + i, 0, cw - 1)]);
    return Math.max(1, (2 * d) / 3 - 1);
  };
  const out: Pts[] = [];
  for (const path of paths) {
    let xs = path.map((p) => (p % cw) + 0.5);
    let ys = path.map((p) => Math.floor(p / cw) + 0.5);
    for (let pass = 0; pass < 2; pass++) {
      const nx = xs.slice();
      const ny = ys.slice();
      for (let i = 1; i < xs.length - 1; i++) {
        nx[i] = (xs[i - 1] + 2 * xs[i] + xs[i + 1]) / 4;
        ny[i] = (ys[i - 1] + 2 * ys[i] + ys[i + 1]) / 4;
      }
      xs = nx;
      ys = ny;
    }
    let L = 0;
    for (let i = 1; i < xs.length; i++) L += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    if (L < 1.5 * sw) continue;
    const keep = rdp(xs, ys, 0.6);
    const s: Pts = { x: [], y: [], w: [], x0: Infinity, x1: -Infinity };
    for (const i of keep) {
      s.x.push(xs[i]);
      s.y.push(ys[i]);
      s.w.push(widthAt(xs[i], ys[i]));
      s.x0 = Math.min(s.x0, xs[i]);
      s.x1 = Math.max(s.x1, xs[i]);
    }
    out.push(s);
  }
  // Dots: a short tick, like a pen tap.
  for (const [x, y] of dotsPx) {
    const d = Math.max(0.6, 0.25 * sw);
    out.push({ x: [x - d, x + d], y: [y + d * 0.3, y - d * 0.3], w: [sw, sw], x0: x - d, x1: x + d });
  }
  if (!out.length) return null;

  // Pen order: by left edge; a stroke lying within a wider one comes after it.
  const key = out.map((s) => s.x0);
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    const sw0 = s.x1 - s.x0;
    for (const t of out) {
      if (t === s || t.x1 - t.x0 < 1.5 * sw0 || t.x1 - t.x0 < sw) continue;
      const ov = Math.min(s.x1, t.x1) - Math.max(s.x0, t.x0);
      if (ov >= 0.7 * sw0 && (sw0 > 0 || (s.x0 >= t.x0 && s.x0 <= t.x1)) && t.x0 <= s.x0) key[i] = Math.max(key[i], t.x1);
    }
  }
  const idx = out.map((_, i) => i).sort((a, b) => key[a] - key[b] || out[a].x0 - out[b].x0);

  const k = XH_UNITS / meas.xh;
  const left = Math.min(...out.map((s) => s.x0));
  const strokes: Stroke[] = [];
  let t = 0;
  let inkLen = 0;
  for (let n = 0; n < idx.length; n++) {
    const s = out[idx[n]];
    // Start from the leftmost end.
    if (s.x[0] > s.x[s.x.length - 1] + 0.15 * meas.xh) {
      s.x.reverse();
      s.y.reverse();
      s.w.reverse();
    }
    const fx = s.x.map((x) => (x - left) * k);
    const fy = s.y.map((y) => (meas.base - y) * k);
    const fp = s.w.map((w) => clamp((0.5 * w) / sw, 0.3, 0.8));
    if (n > 0) t += GAP_MS;
    const st: InkPoint[] = [{ x: r1(fx[0]), y: r1(fy[0]), t: Math.round(t), p: r2(fp[0]) }];
    for (let i = 1; i < fx.length; i++) {
      const L = Math.hypot(fx[i] - fx[i - 1], fy[i] - fy[i - 1]);
      inkLen += L / k;
      const parts = Math.max(1, Math.ceil(L / STEP));
      for (let j = 1; j <= parts; j++) {
        const u = j / parts;
        t += Math.max(1, L / parts / SPEED);
        st.push({
          x: r1(fx[i - 1] + (fx[i] - fx[i - 1]) * u),
          y: r1(fy[i - 1] + (fy[i] - fy[i - 1]) * u),
          t: Math.round(t),
          p: r2(fp[i - 1] + (fp[i] - fp[i - 1]) * u),
        });
      }
    }
    strokes.push(st);
  }
  // Not a line of writing: too little ink.
  if (inkLen < 2 * meas.xh) return null;

  return {
    strokes,
    box: { x: li.x0 / scale, y: li.y0 / scale, w: (li.x1 - li.x0 + 1) / scale, h: (li.y1 - li.y0 + 1) / scale },
    baseline: (c.oy + meas.base) / scale,
    xHeight: meas.xh / scale,
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Background pockets smaller than maxArea (pen skips, specks of paper) become ink. */
function fillHoles(m: Uint8Array, w: number, h: number, maxArea: number): void {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const comp: number[] = [];
  for (let p0 = 0; p0 < w * h; p0++) {
    if (m[p0] || seen[p0]) continue;
    comp.length = 0;
    let border = false;
    stack.push(p0);
    seen[p0] = 1;
    const visit = (q: number) => {
      if (!m[q] && !seen[q]) {
        seen[q] = 1;
        stack.push(q);
      }
    };
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      const x = p % w;
      const y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }
    if (!border && comp.length <= maxArea) for (const p of comp) m[p] = 1;
  }
}

/** 3×3 majority vote (keeps strokes ≥ 2 px wide). */
function majority(m: Uint8Array, w: number, h: number): void {
  const src = Uint8Array.from(m);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const s =
        src[p - w - 1] + src[p - w] + src[p - w + 1] + src[p - 1] + src[p] + src[p + 1] + src[p + w - 1] + src[p + w] + src[p + w + 1];
      m[p] = s >= 5 ? 1 : 0;
    }
  }
}

/** Chamfer 3-4 distance to the background (÷3 ≈ px). */
function chamfer(m: Uint8Array, w: number, h: number): Uint16Array {
  const d = new Uint16Array(w * h);
  const BIG = 60000;
  for (let p = 0; p < w * h; p++) d[p] = m[p] ? BIG : 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (!d[p]) continue;
      d[p] = Math.min(d[p], d[p - 1] + 3, d[p - w] + 3, d[p - w - 1] + 4, d[p - w + 1] + 4);
    }
  }
  for (let y = h - 2; y >= 1; y--) {
    for (let x = w - 2; x >= 1; x--) {
      const p = y * w + x;
      if (!d[p]) continue;
      d[p] = Math.min(d[p], d[p + 1] + 3, d[p + w] + 3, d[p + w + 1] + 4, d[p + w - 1] + 4);
    }
  }
  return d;
}

/** Zhang–Suen thinning in place (the border must be empty). */
function thin(m: Uint8Array, w: number, h: number): void {
  const del: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const p = y * w + x;
          if (!m[p]) continue;
          const p2 = m[p - w], p3 = m[p - w + 1], p4 = m[p + 1], p5 = m[p + w + 1];
          const p6 = m[p + w], p7 = m[p + w - 1], p8 = m[p - 1], p9 = m[p - w - 1];
          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (b < 2 || b > 6) continue;
          const a =
            ((1 - p2) & p3) + ((1 - p3) & p4) + ((1 - p4) & p5) + ((1 - p5) & p6) +
            ((1 - p6) & p7) + ((1 - p7) & p8) + ((1 - p8) & p9) + ((1 - p9) & p2);
          if (a !== 1) continue;
          if (step === 0 ? p2 & p4 & p6 || p4 & p6 & p8 : p2 & p4 & p8 || p2 & p6 & p8) continue;
          del.push(p);
        }
      }
      for (const p of del) m[p] = 0;
      if (del.length) changed = true;
    }
  }
}

/** Ramer–Douglas–Peucker: indices of the points kept. */
function rdp(xs: number[], ys: number[], eps: number): number[] {
  const n = xs.length;
  if (n < 3) return xs.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    const dx = xs[b] - xs[a];
    const dy = ys[b] - ys[a];
    const L = Math.hypot(dx, dy);
    let md = 0;
    let mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = L > 1e-9 ? Math.abs(dx * (ys[a] - ys[i]) - dy * (xs[a] - xs[i])) / L : Math.hypot(xs[i] - xs[a], ys[i] - ys[a]);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps && mi > 0) {
      keep[mi] = 1;
      stack.push(a, mi, mi, b);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}
