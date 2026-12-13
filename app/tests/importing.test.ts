// Moving the old Handbook's data over: nothing may be dropped on the way.
import { describe, expect, it, test } from 'vitest';
import { convertOldDoc, noteBaseline, noteLine, readHandFile, readIncoming, type NewDoc, type OldSketch, type Para } from '../src/workspace/importing';
import { compileSketch } from '../src/sketch/evaluate';
import { AI, backup, BLANK_SKETCH_CODE, blankRow, block, deskNew, deskOld, docOnBlank, docPlain, JPG, para, PEN, PNG, sample, SKETCH_CODE } from './fixtures/old';

const isSketch = (p: Para): p is OldSketch => typeof p !== 'string' && 'sketch' in p;
const sketches = (ps: Para[]) => ps.filter(isSketch).map((p) => p.sketch);
const texts = (ps: Para[]) => ps.filter((p) => !isSketch(p)).map((p) => (typeof p === 'string' ? p : (p as { text: string }).text));

/**
 * Where the picture of a blank `px` lies on this version's A4 sheet, mm, worked
 * out here on its own (not with the app's blankRect): fitted into the sheet,
 * shrunk by the printer's margins (4.2 mm each side), centred.
 */
function pictureOnA4(px: [number, number]) {
  const [W, H] = px[0] > px[1] ? [297, 210] : [210, 297];
  const fit = Math.min((W - 8.4) / W, (H - 8.4) / H);
  const k = Math.min(W / px[0], H / px[1]) * fit;
  const [w, h] = [px[0] * k, px[1] * k];
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/** The numbers of the first НаБланке(x, y[, unit]) of a drawing. */
function anchorOf(code: string) {
  const m = /НаБланке\(\s*(-?[\d.]+),\s*(-?[\d.]+)(?:,\s*(-?[\d.]+))?\)/u.exec(code);
  if (!m) throw new Error(`no НаБланке in ${code}`);
  return { x: Number(m[1]), y: Number(m[2]), unit: m[3] ? Number(m[3]) : 1 };
}

describe('readIncoming: a full backup of the old version', () => {
  const got = readIncoming('handbook-backup-2026-11-01.json', JSON.stringify(backup()));
  if (got.kind !== 'docs') throw new Error('expected docs');
  const [plain, onBlank] = got.docs as [NewDoc, NewDoc];

  it('keeps every document, in order, with its title', () => {
    expect(got.docs.map((d) => d.title)).toEqual(['Конспект', 'На бланке']);
  });

  it('keeps each old document whole as legacy', () => {
    expect(plain.legacy).toEqual(docPlain());
    expect(onBlank.legacy).toEqual(docOnBlank());
  });

  it('keeps every line of text: headings, paragraphs, empty lines, hard breaks; indices as LaTeX', () => {
    expect(texts(plain.paragraphs)).toEqual([
      'Тема 1',
      'Пусть $_{x}$ и формула $x_1 + x_2$ = 5',
      'a$^{2}$ + b$^{2}$',
      '',
      'до',
      'после',
      '```',
      '<div id="chart"></div>',
      '<script>draw()</script>',
      '```',
      'на полях',
      'конец',
    ]);
  });

  it('keeps a page break: that paragraph starts a sheet of its own', () => {
    expect(plain.paragraphs.filter((p) => typeof p !== 'string' && 'breakBefore' in p)).toEqual([{ text: '', breakBefore: true }]);
  });

  it('keeps the order of text and drawings', () => {
    const kinds = plain.paragraphs.map((p) => (isSketch(p) ? `sketch:${p.sketch.title}` : 'text'));
    expect(kinds.indexOf('sketch:Треугольник')).toBe(6);
    expect(plain.paragraphs.length).toBe(13);
  });

  it('keeps a drawing whole: code, pen, title, ai', () => {
    expect(sketches(plain.paragraphs)).toEqual([{ code: SKETCH_CODE, pen: PEN, title: 'Треугольник', ai: AI }]);
  });

  it('carries the handwriting over (a letter with no strokes is no letter)', () => {
    expect(got.samples.map((s) => s.char)).toEqual(['а', 'б']);
    expect(got.samples[0]).toEqual(sample('а'));
  });

  it('gives the blank to the document written on it, and none to the other', () => {
    expect(plain.blank).toBeUndefined();
    expect(onBlank.blank).toEqual({ src: PNG, name: 'Практична 4', w: 1000, h: 1414, white: 240, marks: [{ u: 0.5, v: 0.5, kind: 'circle' }], marksBy: 'hand' });
  });

  it('moves a drawing on the blank by the blank mapping, keeping pen, title and ai', () => {
    const [s] = sketches(onBlank.paragraphs);
    expect(s.pen).toEqual(PEN);
    expect(s.title).toBe('Задание 3');
    expect(s.ai).toEqual(AI);
    // Only the anchor line changes; every command after it stays.
    expect(s.code.split('\n').slice(1)).toEqual(BLANK_SKETCH_CODE.split('\n').slice(1));
    const r = pictureOnA4([1000, 1414]);
    const a = anchorOf(s.code);
    // The old sheet was the picture itself (210 × 297 mm): (50, 60) there is that share of the picture here.
    expect(a.x).toBeCloseTo(r.x + (50 / 210) * r.w, 1);
    expect(a.y).toBeCloseTo(r.y + (60 / 297) * r.h, 1);
    expect(a.unit).toBeCloseTo(r.w / 210, 3);
  });

  it('turns a note lying on the blank into НаБланке + Текст lines, at the same place on the picture', () => {
    const notes = sketches(onBlank.paragraphs).filter((s) => s.code.includes('Текст('));
    expect(notes).toHaveLength(1);
    const n = notes[0];
    expect(n.title).toBe('Ответ');
    expect(n.pen).toBeNull();
    const lines = n.code.split('\n');
    // The picture's centre on the old sheet is the picture's centre here.
    const r = pictureOnA4([1000, 1414]);
    const a = anchorOf(lines[0]);
    expect(a.x).toBeCloseTo(r.x + r.w / 2, 1);
    expect(a.y).toBeCloseTo(r.y + r.h / 2, 1);
    expect(a.x).toBeCloseTo(105, 1);
    expect(a.y).toBeCloseTo(148.5, 1);
    // Both lines, their words whole (formulas as indices, quotes out of the string), one under the other.
    const size = 5 * (r.w / 210);
    expect(lines.slice(1)).toEqual([
      `Текст("A_{1}B_{1} = 45 мм", (0, ${Math.round(-noteBaseline(size, 0) * 100) / 100}))`,
      `Текст("кут ″α″ = 30°", (0, ${Math.round(-noteBaseline(size, 1) * 100) / 100}))`,
    ]);
    // And it is a drawing that works.
    const scene = compileSketch(n.code);
    expect(scene.errors).toEqual([]);
    expect(scene.items.map((i) => (i.shape.type === 'text' ? i.shape.text : null))).toEqual(['A_{1}B_{1} = 45 мм', 'кут ″α″ = 30°']);
    expect(scene.view.blank?.x).toBeCloseTo(105, 1);
  });

  it('keeps a note that is not floating as lines of text', () => {
    expect(texts(onBlank.paragraphs)).toEqual(['Розв’язання', 'первая строка', 'вторая строка']);
  });

  it('moved drawings still compile without errors', () => {
    for (const s of sketches(onBlank.paragraphs)) expect(compileSketch(s.code).errors).toEqual([]);
  });

  it('brings the desks over: the old one-photo desk and the newer one', () => {
    expect(got.desks!.slice(0, 2)).toEqual([
      { name: 'Старый стол', photo: JPG, corners: deskOld().corners, updatedAt: 6 },
      { name: 'Кухня · 1', photo: JPG, corners: deskNew().photos[0].corners, updatedAt: 8 },
    ]);
    // The newer desk's other photos come too, a moment older than its first.
    expect(got.desks!.slice(2).every((d) => d.name.startsWith('Кухня · ') && d.updatedAt < 8)).toBe(true);
  });

  test('every photo of a desk with several photos is carried over', () => {
    expect(got.desks!.map((d) => d.photo)).toContain(PNG);
  });
});

describe('readIncoming: blanks', () => {
  it('a document whose blank is missing from the backup keeps its drawings unmoved', () => {
    const got = readIncoming('b.json', JSON.stringify(backup({ blanks: undefined })));
    if (got.kind !== 'docs') throw new Error();
    const d = got.docs[1];
    expect(d.blank).toBeUndefined();
    expect(sketches(d.paragraphs)[0].code).toBe(BLANK_SKETCH_CODE);
    // The note on a blank that is not there: its words stay as text.
    expect(texts(d.paragraphs)).toContain('$A_1B_1$ = 45 мм');
  });

  it('a blank that is not a picture data URL is skipped (the document keeps its text)', () => {
    const got = readIncoming('b.json', JSON.stringify(backup({ blanks: [blankRow({ image: 'blob:xyz' })] })));
    if (got.kind !== 'docs') throw new Error();
    expect(got.docs[1].blank).toBeUndefined();
  });

  it('a landscape picture of other proportions: its centre stays its centre, anchors move with it', () => {
    const px: [number, number] = [1200, 800];
    const b = { attrs: { src: PNG, name: 'Л', w: px[0], h: px[1], white: 245 }, from: { x: 0, y: 0, w: 297, h: 198 } };
    const out = convertOldDoc(
      {
        type: 'doc',
        content: [
          block({ kind: 'sketch', code: 'OnBlank(148.5, 99, 2)\nA = (0, 0)', title: 't' }),
          block({ kind: 'note', code: 'x', float: true, x: 0, y: 0, size: 4 }),
        ],
      },
      b,
    );
    const r = pictureOnA4(px);
    const s = sketches(out);
    const a = anchorOf(s[0].code.replace('OnBlank', 'НаБланке'));
    expect(s[0].code.startsWith('OnBlank(')).toBe(true);
    expect(a.x).toBeCloseTo(r.x + r.w / 2, 1);
    expect(a.y).toBeCloseTo(r.y + r.h / 2, 1);
    expect(a.unit).toBeCloseTo((2 * r.w) / 297, 2);
    // The old sheet's top left corner is the picture's top left corner here.
    const n = anchorOf(s[1].code);
    expect(n.x).toBeCloseTo(r.x, 1);
    expect(n.y).toBeCloseTo(r.y, 1);
  });

  // BUG: blanks saved before 0.8.1 (no `version` in the row) had the picture
  // shrunk «по размеру листа» on the format's paper, and drawings/notes were
  // placed by that sheet; the old app moved them once (src/blank/migrate.ts,
  // called from src/editor/Documents.tsx:207-221) when such a document was
  // opened. A backup taken before that happened still has the old places, but
  // readIncoming → blanksOf/mover (app/src/workspace/importing.ts:43-50,
  // 117-122) treats every blank as version 2 (the picture filling the paper).
  test('a pre-0.8.1 blank (no version, print fit): a point at the picture corner stays at the picture corner', () => {
    const r = pictureOnA4([1000, 1414]); // the same rect the old version used for an A4 picture «по листу»
    const doc = docOnBlank();
    doc.content.content[1] = block({ kind: 'sketch', title: 'угол', code: `НаБланке(${r.x.toFixed(2)}, ${r.y.toFixed(2)})\nA = (0, 0)`, float: true });
    const got = readIncoming('b.json', JSON.stringify(backup({ documents: [doc], blanks: [blankRow({ version: undefined })] })));
    if (got.kind !== 'docs') throw new Error();
    const a = anchorOf(sketches(got.docs[0].paragraphs)[0].code);
    expect(a.x).toBeCloseTo(r.x, 1); // actual: ≈ 8.23 (moved by 4 mm)
    expect(a.y).toBeCloseTo(r.y, 1);
    expect(a.unit).toBeCloseTo(1, 3); // actual: 0.96
  });
});

describe('convertOldDoc', () => {
  it('reads nothing from nothing', () => {
    expect(convertOldDoc(null)).toEqual([]);
    expect(convertOldDoc({ type: 'doc' })).toEqual([]);
  });

  it('a paragraph with no content is an empty line', () => {
    expect(convertOldDoc({ type: 'doc', content: [{ type: 'paragraph' }] })).toEqual(['']);
  });

  it('index marks on text already in LaTeX stay as written', () => {
    const out = convertOldDoc({ type: 'doc', content: [para('A', { text: '{1}', script: 'sub' }, { text: '  ', script: 'sup' })] });
    expect(out).toEqual(['A{1}  ']);
  });

  it('a drawing without a blank keeps its НаБланке as it was', () => {
    const out = convertOldDoc({ type: 'doc', content: [block({ kind: 'sketch', code: BLANK_SKETCH_CODE, title: 'x' })] });
    expect(sketches(out)[0]).toEqual({ code: BLANK_SKETCH_CODE, pen: null, title: 'x', ai: null });
  });

  it('a floating note without a blank stays text, line by line', () => {
    const out = convertOldDoc({ type: 'doc', content: [block({ kind: 'note', code: 'a\nb\n', float: true })] });
    expect(out).toEqual(['a', 'b', '']);
  });

  it('an html block becomes a ``` fence with every line of its code', () => {
    const code = '<b>x</b>\n\n<i>y</i>';
    expect(convertOldDoc({ type: 'doc', content: [block({ kind: 'html', code })] })).toEqual(['```', '<b>x</b>', '', '<i>y</i>', '```']);
  });
});

describe('noteLine / noteBaseline', () => {
  it('formulas become letters with indices, quotes leave the string', () => {
    expect(noteLine('$A_1B_1$ = 5')).toBe('A_{1}B_{1} = 5');
    expect(noteLine('$x^2$ + $\\alpha$')).toBe('x^{2} + α');
    expect(noteLine('он сказал "да"')).toBe('он сказал ″да″');
    expect(noteLine('просто текст')).toBe('просто текст');
  });

  it('lines go down by 1.9 capitals, the first 1.15 below the top', () => {
    expect(noteBaseline(4, 0)).toBeCloseTo(4.6);
    expect(noteBaseline(4, 1)).toBeCloseTo(4 * 3.05);
    expect(noteBaseline(4, 2) - noteBaseline(4, 1)).toBeCloseTo(7.6);
  });
});

describe('readIncoming: other files', () => {
  it('an old single document (exporters.ts): converted, kept as legacy, title from the file', () => {
    const data = { format: 'handbook-document', version: 1, title: 'Лекция', content: docPlain().content };
    const got = readIncoming('lekciya.json', JSON.stringify(data));
    expect(got.kind).toBe('docs');
    if (got.kind !== 'docs') return;
    expect(got.docs).toHaveLength(1);
    expect(got.docs[0].title).toBe('Лекция');
    expect(got.docs[0].legacy).toEqual(data);
    expect(sketches(got.docs[0].paragraphs)).toHaveLength(1);
    const untitled = readIncoming('без имени.json', JSON.stringify({ ...data, title: '' }));
    expect(untitled.kind === 'docs' && untitled.docs[0].title).toBe('без имени');
  });

  it('a handwriting file gives its letters', () => {
    const data = { format: 'handbook-handwriting', version: 1, style: {}, samples: [sample('я'), sample('ю')] };
    const got = readIncoming('hand.json', JSON.stringify(data));
    expect(got).toEqual({ kind: 'hand', samples: [sample('я'), sample('ю')] });
  });

  it('a .txt file: every line, empty ones too', () => {
    const got = readIncoming('Заметки.TXT', 'раз\r\n\r\nдва\nтри');
    expect(got).toEqual({ kind: 'docs', docs: [{ title: 'Заметки', paragraphs: ['раз', '', 'два', 'три'] }], samples: [] });
  });

  it('a Handbook 2 document is passed on whole', () => {
    const text = JSON.stringify({ format: 'handbook2-document', version: 1, content: { type: 'doc', content: [] } });
    expect(readIncoming('Мой.handbook', text)).toEqual({ kind: 'doc2', text, title: 'Мой' });
  });

  it('not a Handbook file: a clear error', () => {
    expect(() => readIncoming('x.json', '{oops')).toThrow('«x.json» — не файл Handbook');
    expect(() => readIncoming('x.json', '{"format":"other"}')).toThrow('не файл Handbook');
  });

  it('a backup with no desks, blanks or samples still reads', () => {
    const got = readIncoming('b.json', JSON.stringify({ format: 'handbook-backup', documents: [{ content: { type: 'doc', content: [para('x')] } }] }));
    expect(got).toMatchObject({ kind: 'docs', samples: [], desks: [] });
    if (got.kind === 'docs') expect(got.docs[0]).toMatchObject({ title: 'Без названия', paragraphs: ['x'] });
  });
});

describe('readHandFile', () => {
  it('reads letters from a handwriting file and from a full backup', () => {
    expect(readHandFile(JSON.stringify({ format: 'handbook-handwriting', samples: [sample('ы')] }))).toEqual([sample('ы')]);
    expect(readHandFile(JSON.stringify(backup())).map((s) => s.char)).toEqual(['а', 'б']);
  });

  it('says why it cannot', () => {
    expect(() => readHandFile('nope')).toThrow('это не копия почерка');
    expect(() => readHandFile(JSON.stringify({ samples: [] }))).toThrow('нет букв почерка');
    expect(() => readHandFile(JSON.stringify({ samples: [{ char: 'a', strokes: [] }] }))).toThrow('нет букв почерка');
  });
});
