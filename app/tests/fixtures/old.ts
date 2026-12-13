// Synthetic files of the old Handbook (version 1), built the way it saved them:
// src/storage/db.ts (FullBackup, HandwritingBackup), src/editor/exporters.ts
// ('handbook-document'), src/blank/blank.ts (exportBlanks: the Blank row with
// its picture as a data URL), src/desk/desks.ts (exportDesks) and
// src/blocks/HtmlBlock.ts (the 'htmlBlock' node and its attributes).
// No real user data: everything here is made up.

export const MM = 96 / 25.4;

/** A tiny picture as a data URL (its bytes do not matter to the importer). */
export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
export const JPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////////////8=';

export const sample = (char: string, id = `s-${char}`) => ({
  id,
  char,
  strokes: [
    [
      { x: 0, y: 0, t: 0, p: 0.5 },
      { x: 120, y: 340, t: 16, p: 0.6 },
      { x: 260, y: 20, t: 33, p: 0.4 },
    ],
  ],
  entry: { x: 0, y: 0, connect: true },
  exit: { x: 260, y: 20, connect: true },
  pointerType: 'pen',
  createdAt: 1_700_000_000_000,
});

/** An old paragraph: text runs, optionally with an index mark (the old 'script' mark). */
export const para = (...runs: (string | { text: string; script: 'sub' | 'sup' })[]) => ({
  type: 'paragraph',
  attrs: { pageBreak: false },
  content: runs.map((r) =>
    typeof r === 'string' ? { type: 'text', text: r } : { type: 'text', text: r.text, marks: [{ type: 'script', attrs: { kind: r.script } }] },
  ),
});

/** An old htmlBlock node with every attribute the old schema had (blocks/HtmlBlock.ts). */
export const block = (attrs: Record<string, unknown>) => ({
  type: 'htmlBlock',
  attrs: { kind: 'html', title: 'Блок', code: '', data: {}, height: 260, float: false, x: 0, y: 0, w: 360, pen: null, size: 4, ...attrs },
});

export const PEN = { color: '#1f2a6b', width: 1.2, compass: true };
export const AI = { task: '3', raw: 'задание 3\nначало @2', names: { A_1: 7 } };

export const SKETCH_CODE = 'A = (0, 0)\nB = (30, 20)\nSegment(A, B)';
export const BLANK_SKETCH_CODE = 'НаБланке(50, 60)\nA = (0, 0)\nB = (30, 20)\nSegment(A, B)';

/** An old blank row as exportBlanks wrote it (version 2: the sheet is the blank itself, 0.8.1+). */
export const blankRow = (over: Record<string, unknown> = {}) => ({
  id: 'blank-1',
  name: 'Практична 4',
  image: PNG,
  px: [1000, 1414],
  format: 'a4',
  landscape: false,
  white: 240,
  print: 'fit',
  createdAt: 1_700_000_000_000,
  version: 2,
  letters: 3.5,
  marks: [{ u: 0.5, v: 0.5, kind: 'circle' }],
  ...over,
});

/** The document written on the blank: a drawing on it, a note lying on it, a note in the text. */
export const docOnBlank = () => ({
  id: 'doc-blank',
  title: 'На бланке',
  page: { blank: 'blank-1', margins: { top: 20, bottom: 20, left: 25, right: 15 } },
  createdAt: 1,
  updatedAt: 2,
  content: {
    type: 'doc',
    content: [
      para('Розв’язання'),
      block({ kind: 'sketch', title: 'Задание 3', code: BLANK_SKETCH_CODE, pen: PEN, ai: AI, float: true }),
      // Lies on the blank: its top left corner at the picture's centre (old sheet = A4 210 × 297 mm).
      block({ kind: 'note', title: 'Ответ', code: '$A_1B_1$ = 45 мм\nкут "α" = 30°', float: true, x: 105 * MM, y: 148.5 * MM, w: 200, size: 5 }),
      // A note in the flow of the text (not floating): its lines become paragraphs.
      block({ kind: 'note', title: 'Заметка', code: 'первая строка\nвторая строка', float: false }),
    ],
  },
});

export const docPlain = () => ({
  id: 'doc-plain',
  title: 'Конспект',
  createdAt: 3,
  updatedAt: 4,
  content: {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Тема 1' }] },
      para('Пусть ', { text: 'x', script: 'sub' }, ' и формула $x_1 + x_2$ = 5'),
      para('a', { text: '2', script: 'sup' }, ' + b', { text: '2', script: 'sup' }),
      { type: 'paragraph', attrs: { pageBreak: true } },
      { type: 'paragraph', content: [{ type: 'text', text: 'до' }, { type: 'hardBreak' }, { type: 'text', text: 'после' }] },
      block({ kind: 'sketch', title: 'Треугольник', code: SKETCH_CODE, pen: PEN, ai: AI }),
      block({ kind: 'html', title: 'График', code: '<div id="chart"></div>\n<script>draw()</script>', data: { points: [1, 2, 3] } }),
      // A floating note in a document without a blank: its lines stay as text.
      block({ kind: 'note', title: 'Сбоку', code: 'на полях', float: true, x: 300, y: 40 }),
      para('конец'),
    ],
  },
});

export const deskOld = () => ({
  id: 'desk-old',
  name: 'Старый стол',
  photo: JPG,
  thumb: JPG,
  corners: [
    [10, 20],
    [900, 25],
    [910, 1200],
    [5, 1190],
  ],
  snapped: [true, true, true, true],
  kind: 'a4',
  paper: 'plain',
  mask: null,
  calib: null,
  createdAt: 5,
  updatedAt: 6,
});

export const deskNew = () => ({
  id: 'desk-new',
  name: 'Кухня',
  thumb: JPG,
  photos: [
    { id: 'p1', name: 'Кухня 1', corners: [[1, 2], [3, 4], [5, 6], [7, 8]], snapped: [false, false, false, false], bend: null, margins: null, maskKey: null, photo: JPG, mask: null },
    { id: 'p2', name: 'Кухня 2', corners: [[9, 9], [9, 9], [9, 9], [9, 9]], snapped: [false, false, false, false], bend: null, margins: null, maskKey: null, photo: PNG, mask: null },
  ],
  settings: {},
  createdAt: 7,
  updatedAt: 8,
});

export const backup = (over: Record<string, unknown> = {}) => ({
  format: 'handbook-backup',
  version: 1,
  exportedAt: 1_700_000_000_000,
  samples: [sample('а'), sample('б'), { ...sample('в'), strokes: [] }],
  documents: [docPlain(), docOnBlank()],
  settings: [{ key: 'style', value: { variants: 5 } }],
  desks: [deskOld(), deskNew()],
  blanks: [blankRow()],
  ...over,
});
