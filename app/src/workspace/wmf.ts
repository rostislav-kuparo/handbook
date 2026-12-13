// A small Windows Metafile (WMF) painter: enough for old Word equations
// (Equation 3.0, MathType) and simple clip art — text, lines, polygons, rectangles.
// Browsers can't show WMF, so it's drawn on a canvas and handed back as a PNG data URL.

type Obj =
  | { t: 'pen'; color: string; width: number; none: boolean }
  | { t: 'brush'; color: string; none: boolean }
  | { t: 'font'; height: number; weight: number; italic: boolean; underline: boolean; face: string; charset: number; escapement: number }
  | { t: 'other' };

type State = {
  pen: Extract<Obj, { t: 'pen' }>;
  brush: Extract<Obj, { t: 'brush' }>;
  font: Extract<Obj, { t: 'font' }>;
  textColor: string;
  align: number;
  orgX: number; orgY: number; extX: number; extY: number;
  x: number; y: number;
};

const SYMBOL_MAP: Record<number, string> = {
  0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2a: '∗', 0x2d: '−', 0x40: '≅', 0x5c: '∴', 0x5e: '⊥',
  0xa2: '′', 0xa3: '≤', 0xa5: '∞', 0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±',
  0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈',
  0xbc: '…', 0xbe: '⎯', 0xc5: '⊕', 0xc4: '⊗', 0xc6: '∅', 0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcc: '⊂',
  0xcd: '⊆', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅', 0xd8: '¬', 0xd9: '∧',
  0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓', 0xe5: '∑', 0xf2: '∫', 0xe1: '〈', 0xf1: '〉',
  0xe6: '⎛', 0xe7: '⎜', 0xe8: '⎝', 0xf6: '⎞', 0xf7: '⎟', 0xf8: '⎠', 0xe9: '⎡', 0xea: '⎢', 0xeb: '⎣', 0xf9: '⎤',
  0xfa: '⎥', 0xfb: '⎦', 0xec: '⎧', 0xed: '⎨', 0xee: '⎩', 0xef: '⎪', 0xfc: '⎫', 0xfd: '⎬', 0xfe: '⎭', 0xf3: '⌠',
  0xf4: '⎮', 0xf5: '⌡', 0xbd: '⏐',
};
const GREEK_UP = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
const GREEK_LO = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
function symbol(c: number): string {
  if (c >= 0x41 && c <= 0x5a) return GREEK_UP[c - 0x41];
  if (c >= 0x61 && c <= 0x7a) return GREEK_LO[c - 0x61];
  return SYMBOL_MAP[c] ?? String.fromCharCode(c);
}
// MT Extra: the few signs equations use most.
const MT_EXTRA: Record<number, string> = { 0x72: '⃗', 0x4c: '…', 0x4d: '⋯', 0x2f: '∕', 0x3c: '◃', 0x3e: '▹', 0x6c: 'ℓ', 0x68: 'ℏ', 0x41: '↼', 0x42: '⇀' };

const colorRef = (dv: DataView, p: number) => `rgb(${dv.getUint8(p)},${dv.getUint8(p + 1)},${dv.getUint8(p + 2)})`;

function decodeText(bytes: Uint8Array, font: Extract<Obj, { t: 'font' }>): string {
  const face = font.face.toLowerCase();
  if (face === 'symbol' || font.charset === 2 && !face.includes('mt extra')) return Array.from(bytes, symbol).join('');
  if (face.includes('mt extra')) return Array.from(bytes, (c) => MT_EXTRA[c] ?? String.fromCharCode(c)).join('');
  const enc = font.charset === 204 ? 'windows-1251' : font.charset === 161 ? 'windows-1253' : font.charset === 238 ? 'windows-1250' : 'windows-1252';
  try {
    return new TextDecoder(enc).decode(bytes);
  } catch {
    return String.fromCharCode(...bytes);
  }
}

const isWmf = (b: Uint8Array) =>
  (b[0] === 0xd7 && b[1] === 0xcd && b[2] === 0xc6 && b[3] === 0x9a) || ((b[0] === 1 || b[0] === 2) && b[1] === 0 && b[2] === 9 && b[3] === 0);

/** The metafile drawn as a PNG data URL, or null if it isn't a WMF it can read. */
export async function wmfToPng(b: Uint8Array): Promise<string | null> {
  if (b.length < 40 || !isWmf(b)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 0;
  let bbox: { l: number; t: number; r: number; b: number } | null = null;
  let inch = 1440;
  if (dv.getUint32(0, true) === 0x9ac6cdd7) {
    bbox = { l: dv.getInt16(6, true), t: dv.getInt16(8, true), r: dv.getInt16(10, true), b: dv.getInt16(12, true) };
    inch = dv.getUint16(14, true) || 1440;
    p = 22;
  }
  const headerWords = dv.getUint16(p + 2, true);
  const nObjects = dv.getUint16(p + 10, true);
  p += headerWords * 2;
  const recStart = p;

  // First pass: window origin and extent (if the file has no placeable header).
  if (!bbox) {
    let q = recStart, ox = 0, oy = 0, ex = 0, ey = 0;
    while (q + 6 <= b.length) {
      const size = dv.getUint32(q, true) * 2, fn = dv.getUint16(q + 4, true);
      if (size < 6 || fn === 0) break;
      if (fn === 0x020b) { oy = dv.getInt16(q + 6, true); ox = dv.getInt16(q + 8, true); }
      if (fn === 0x020c) { ey = dv.getInt16(q + 6, true); ex = dv.getInt16(q + 8, true); }
      q += size;
    }
    if (!ex || !ey) return null;
    bbox = { l: ox, t: oy, r: ox + ex, b: oy + ey };
  }
  const wIn = Math.abs(bbox.r - bbox.l) / inch, hIn = Math.abs(bbox.b - bbox.t) / inch;
  if (!(wIn > 0 && hIn > 0)) return null;
  // About 4 px per CSS px of the picture's natural size, within canvas limits.
  const k = Math.min(384, 4000 / Math.max(wIn, hIn));
  const W = Math.max(1, Math.round(wIn * k)), H = Math.max(1, Math.round(hIn * k));
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d')!;

  const objs: (Obj | null)[] = new Array(Math.max(nObjects, 1)).fill(null);
  const add = (o: Obj) => {
    let i = objs.indexOf(null);
    if (i < 0) { i = objs.length; objs.push(null); }
    objs[i] = o;
  };
  let s: State = {
    pen: { t: 'pen', color: '#000', width: 0, none: false },
    brush: { t: 'brush', color: '#fff', none: false },
    font: { t: 'font', height: 12, weight: 400, italic: false, underline: false, face: 'Times New Roman', charset: 0, escapement: 0 },
    textColor: '#000', align: 0,
    orgX: bbox.l, orgY: bbox.t, extX: bbox.r - bbox.l, extY: bbox.b - bbox.t, x: 0, y: 0,
  };
  const stack: State[] = [];
  const X = (x: number) => ((x - s.orgX) / s.extX) * W;
  const Y = (y: number) => ((y - s.orgY) / s.extY) * H;
  const sx = () => Math.abs(W / s.extX);
  const sy = () => Math.abs(H / s.extY);
  const paint = (fill: boolean) => {
    if (fill && !s.brush.none) { ctx.fillStyle = s.brush.color; ctx.fill('evenodd'); }
    if (!s.pen.none) {
      ctx.strokeStyle = s.pen.color;
      ctx.lineWidth = Math.max(1, s.pen.width * sx());
      ctx.stroke();
    }
  };
  const points = (q: number, n: number) => {
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = X(dv.getInt16(q + i * 4, true)), y = Y(dv.getInt16(q + i * 4 + 2, true));
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
  };
  const text = (x: number, y: number, bytes: Uint8Array, dx: number[] | null) => {
    const f = s.font;
    const size = Math.abs(f.height) * sy() * (f.height < 0 ? 1 : 0.85);
    if (!(size > 0)) return;
    const face = f.face.toLowerCase();
    const family = face === 'symbol' || face.includes('mt extra') ? "'Cambria Math', 'Times New Roman', serif" : `'${f.face.replace(/'/g, '')}', 'Times New Roman', serif`;
    ctx.font = `${f.italic ? 'italic ' : ''}${f.weight >= 600 ? 'bold ' : ''}${size.toFixed(2)}px ${family}`;
    ctx.fillStyle = s.textColor;
    const va = s.align & 24;
    ctx.textBaseline = va === 24 ? 'alphabetic' : va === 8 ? 'bottom' : 'top';
    const ha = s.align & 6;
    const str = decodeText(bytes, f);
    let px = X(x), py = Y(y);
    if (s.align & 1) { px = X(s.x); py = Y(s.y); }
    ctx.save();
    if (f.escapement) {
      ctx.translate(px, py);
      ctx.rotate((-f.escapement / 10) * Math.PI / 180);
      ctx.translate(-px, -py);
    }
    if (dx && dx.length >= str.length && ha === 0) {
      ctx.textAlign = 'left';
      let cx = px;
      const chars = Array.from(str);
      chars.forEach((c, i) => {
        ctx.fillText(c, cx, py);
        cx += (dx[i] ?? 0) * sx();
      });
    } else {
      ctx.textAlign = ha === 6 ? 'center' : ha === 2 ? 'right' : 'left';
      ctx.fillText(str, px, py);
    }
    ctx.restore();
  };

  p = recStart;
  let guard = 0;
  while (p + 6 <= b.length && guard++ < 200000) {
    const size = dv.getUint32(p, true) * 2;
    const fn = dv.getUint16(p + 4, true);
    if (fn === 0 || size < 6 || p + size > b.length) break;
    const a = p + 6;
    const i16 = (n: number) => dv.getInt16(a + n * 2, true);
    switch (fn) {
      case 0x020b: s.orgY = i16(0); s.orgX = i16(1); break;
      case 0x020c: s.extY = i16(0) || s.extY; s.extX = i16(1) || s.extX; break;
      case 0x0209: s.textColor = colorRef(dv, a); break;
      case 0x012e: s.align = dv.getUint16(a, true); break;
      case 0x001e: stack.push({ ...s }); break;
      case 0x0127: { const r = stack.pop(); if (r) s = r; break; }
      case 0x02fb: {
        let face = '';
        for (let i = 0; i < 32 && a + 18 + i < p + size; i++) {
          const c = dv.getUint8(a + 18 + i);
          if (!c) break;
          face += String.fromCharCode(c);
        }
        add({ t: 'font', height: i16(0), escapement: i16(2), weight: i16(4), italic: !!dv.getUint8(a + 10), underline: !!dv.getUint8(a + 11), charset: dv.getUint8(a + 13), face: face || 'Times New Roman' });
        break;
      }
      case 0x02fa: add({ t: 'pen', none: (dv.getUint16(a, true) & 15) === 5, width: i16(1), color: colorRef(dv, a + 6) }); break;
      case 0x02fc: add({ t: 'brush', none: dv.getUint16(a, true) === 1, color: colorRef(dv, a + 2) }); break;
      case 0x00f7: case 0x01f9: case 0x06ff: case 0x0142: add({ t: 'other' }); break; // palettes, regions, pattern brushes
      case 0x01f0: { const i = dv.getUint16(a, true); if (i < objs.length) objs[i] = null; break; }
      case 0x012d: {
        const o = objs[dv.getUint16(a, true)];
        if (o?.t === 'pen') s.pen = o;
        else if (o?.t === 'brush') s.brush = o;
        else if (o?.t === 'font') s.font = o;
        break;
      }
      case 0x0214: s.y = i16(0); s.x = i16(1); break;
      case 0x0213: {
        const y = i16(0), x = i16(1);
        ctx.beginPath();
        ctx.moveTo(X(s.x), Y(s.y));
        ctx.lineTo(X(x), Y(y));
        paint(false);
        s.x = x; s.y = y;
        break;
      }
      case 0x0325: points(a + 2, i16(0)); paint(false); break;
      case 0x0324: points(a + 2, i16(0)); ctx.closePath(); paint(true); break;
      case 0x0538: {
        const n = i16(0);
        let q = a + 2 + n * 2;
        ctx.beginPath();
        for (let j = 0; j < n; j++) {
          const c = i16(1 + j);
          for (let i = 0; i < c; i++) {
            const x = X(dv.getInt16(q + i * 4, true)), y = Y(dv.getInt16(q + i * 4 + 2, true));
            if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          }
          ctx.closePath();
          q += c * 4;
        }
        paint(true);
        break;
      }
      case 0x041b: case 0x0418: {
        const bt = Y(i16(0)), r = X(i16(1)), t = Y(i16(2)), l = X(i16(3));
        ctx.beginPath();
        if (fn === 0x041b) ctx.rect(l, t, r - l, bt - t);
        else ctx.ellipse((l + r) / 2, (t + bt) / 2, Math.abs(r - l) / 2, Math.abs(bt - t) / 2, 0, 0, Math.PI * 2);
        paint(true);
        break;
      }
      case 0x0521: {
        const n = i16(0);
        const str = b.subarray(a + 2, a + 2 + n);
        const q = a + 2 + n + (n & 1);
        text(dv.getInt16(q + 2, true), dv.getInt16(q, true), str, null);
        break;
      }
      case 0x0a32: {
        const y = i16(0), x = i16(1), n = i16(2), opts = dv.getUint16(a + 6, true);
        let q = a + 8 + (opts & 6 ? 8 : 0);
        const str = b.subarray(q, q + n);
        q += n + (n & 1);
        const dx: number[] = [];
        for (let i = 0; i < n && q + i * 2 + 2 <= p + size; i++) dx.push(dv.getInt16(q + i * 2, true));
        text(x, y, str, dx.length === n ? dx : null);
        break;
      }
    }
    p += size;
  }

  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const u8 = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(bin)}`;
}
