// A neural net's answer for a blank (the ```бланк block, format from
// src/bridge/prompt.ts): read without throwing, every problem listed.
import { describe, expect, it } from 'vitest';
import { answerBlocks, isAnswer, parseAnswer } from '../src/bridge/answer';
import { blankSheet, type Blank, type BlankMark } from '../src/bridge/blank';
import { markMm, type Area } from '../src/bridge/marks';
import { ANSWER_EXAMPLE } from '../src/bridge/prompt';
import { compileSketch } from '../src/sketch/evaluate';

const MM = 96 / 25.4;

/** A4 upright task, 1000 × 1414 px; the bridge never reads its picture here. */
const B: Blank = { id: 'test-blank', name: 'Т', image: new Blob([]), px: [1000, 1414], format: 'a4', landscape: false, white: 245 };
const sheet = blankSheet(B);
const marks: BlankMark[] = [
  { u: 0.25, v: 0.5, kind: 'cross' }, // @1: the origin (0 on x₁₂)
  { u: 0.5, v: 0.5, kind: 'circle' }, // @2
  { u: 0.5, v: 0.25, kind: 'circle' }, // @3
  { u: 0.75, v: 0.75, kind: 'end' }, // @4
];
const areas: Area[] = [{ x: 20, y: 220, w: 80, h: 40 }];
/** Nothing printed anywhere: no note is pushed aside. */
const blankDark = { w: 100, h: 141, on: new Uint8Array(100 * 141) };
const at = (n: number) => markMm(B, marks[n - 1], sheet);

const fenced = (body: string) => `Вот ответ:\n\`\`\`бланк\n${body}\n\`\`\``;

describe('isAnswer', () => {
  it('knows an answer', () => {
    expect(isAnswer(ANSWER_EXAMPLE)).toBe(true);
    expect(isAnswer(fenced('задание 1\nначало (40, 60)\nA = (0, 0)'))).toBe(true);
    expect(isAnswer('завдання 2\nнапис у @3 справа: так')).toBe(true);
  });
  it('and ordinary text is no answer', () => {
    expect(isAnswer('Привет! Как дела?')).toBe(false);
    expect(isAnswer('задание 3')).toBe(false);
    expect(isAnswer('Отрезок AB, точка @1')).toBe(false);
    expect(isAnswer('')).toBe(false);
  });
});

describe('parseAnswer', () => {
  it('reads the example of the prompt', () => {
    const { tasks, problems } = parseAnswer(ANSWER_EXAMPLE);
    expect(problems).toEqual([]);
    expect(tasks.map((t) => t.id)).toEqual(['3', '2']);
    expect(tasks[0].origin).toEqual({ mark: 2 });
    expect(tasks[0].lines).toEqual(['A = FromProjections(@7, @6)', 'B = FromProjections(@9, @8)', 'h = TrueLength(A, B, 1)', 'g = TrueLength(A, B, 2)']);
    expect(tasks[0].notes).toEqual([
      { place: { at: 'mark', mark: 9, side: 'right' }, text: '$\\alpha$ = {Inclination(A, B, 1):0}°, $\\beta$ = {Inclination(A, B, 2):0}°' },
      { place: { at: 'area', area: 1 }, text: '|AB| = {Length(h):0} мм' },
    ]);
    expect(tasks[1].notes[0]).toEqual({ place: { at: 'area', area: 2 }, text: 'Пряма l проходить через {Quarters(L, M)} чверті' });
  });

  it('fences, words round them, task ids, origins in mm, every side of a mark, notes on several lines', () => {
    const text = fenced(
      [
        'задание 4а',
        'начало (120.5, 88)',
        '# комментарий',
        'K = (10, -5)',
        'надпись у @3 слева: левая',
        'надпись у @3 сверху: верх',
        'надпись над @3: тоже верх',
        'надпись у @3 снизу: низ',
        'надпись (15, 30): длинная',
        '  вторая строка',
        '  третья: с двоеточием',
        'Task № 5:',
        'origin: @4',
        'note in R1: done',
      ].join('\n'),
    );
    const { tasks, problems } = parseAnswer(text);
    expect(problems).toEqual([]);
    expect(tasks.map((t) => t.id)).toEqual(['4а', '5']);
    const [t4, t5] = tasks;
    expect(t4.origin).toEqual({ mm: { x: 120.5, y: 88 } });
    expect(t4.lines).toEqual(['# комментарий', 'K = (10, -5)']);
    expect(t4.notes.map((n) => n.place)).toEqual([
      { at: 'mark', mark: 3, side: 'left' },
      { at: 'mark', mark: 3, side: 'above' },
      { at: 'mark', mark: 3, side: 'above' },
      { at: 'mark', mark: 3, side: 'below' },
      { at: 'mm', x: 15, y: 30 },
    ]);
    expect(t4.notes[4].text).toBe('длинная\nвторая строка\nтретья: с двоеточием');
    expect(t5.origin).toEqual({ mark: 4 });
    expect(t5.notes).toEqual([{ place: { at: 'area', area: 1 }, text: 'done' }]);
  });

  it('a note it cannot place, and no task at all: problems, no throw', () => {
    const { tasks, problems } = parseAnswer('задание 1\nнадпись где-нибудь: текст');
    expect(tasks).toHaveLength(1);
    expect(tasks[0].notes).toEqual([]);
    expect(problems).toEqual([{ task: '1', text: 'непонятно, где надпись «текст»: «где-нибудь»' }]);
    expect(parseAnswer('просто текст').problems).toEqual([{ task: '?', text: 'нет ни одной строки «задание N»' }]);
    expect(parseAnswer('').tasks).toEqual([]);
  });

  // BUG: parseAnswer (app/src/bridge/answer.ts:65-97) skips fence lines but
  // does not stop at the closing ```: a chat's words after the block (the
  // prompt forbids them, but chats add them) become commands of the last task.
  it('words after the closing ``` are not read as commands', () => {
    const { tasks } = parseAnswer('```бланк\nзадание 1\nA = (0, 0)\n```\nУдачи! Если что — спрашивай.');
    expect(tasks[0].lines).toEqual(['A = (0, 0)']); // actual: [..., 'Удачи! Если что — спрашивай.']
  });

  it('lines before the first task are not taken', () => {
    expect(parseAnswer('A = (1, 1)\nзадание 1\nB = (2, 2)').tasks[0].lines).toEqual(['B = (2, 2)']);
  });
});

describe('answerBlocks', () => {
  it('a task from @1 with printed points: @n become numbers from the origin, printed points hidden, numbers counted', () => {
    const text = fenced(
      [
        'задание 3',
        'начало @1',
        'A_1 = @2',
        'B_1 = @3',
        'Segment(A_1, B_1)',
        'надпись у @2 справа: |A_1B_1| = {Distance(A_1, B_1):1} мм',
        'надпись в R1: Ответ: {Distance(A_1, B_1):0}',
        'надпись (150, 40): x = {x(A_1)}',
      ].join('\n'),
    );
    const { blocks, tasks, problems } = answerBlocks(text, B, marks, areas, sheet, blankDark);
    expect(problems).toEqual([]);
    expect(tasks).toEqual(['3']);
    const [drawing, ...notes] = blocks;
    expect(drawing.kind).toBe('sketch');
    expect(drawing.title).toBe('Задание 3');
    const o = at(1);
    const lines = drawing.code.split('\n');
    expect(lines[0]).toBe(`НаБланке(${Math.round(o.x * 10) / 10}, ${Math.round(o.y * 10) / 10})`);
    // @2 is right of @1 on the same height; @3 above @2 (y up in the drawing).
    const d = (n: number) => ({ x: at(n).x - o.x, y: o.y - at(n).y });
    expect(lines[1]).toBe(`A_1 = (${Math.round(d(2).x * 10) / 10}, ${Math.round(d(2).y * 10) / 10})`);
    expect(lines).toContain('Скрыть(A_1)');
    expect(lines).toContain('Скрыть(B_1)');
    expect(lines).toContain('Segment(A_1, B_1)');
    expect(drawing.ai).toEqual({ task: '3', raw: text, names: { A_1: 2, B_1: 3 } });
    expect(compileSketch(drawing.code).errors).toEqual([]);

    expect(notes.map((n) => n.kind)).toEqual(['note', 'note', 'note']);
    const len = Math.hypot(at(3).x - at(2).x, at(3).y - at(2).y);
    expect(notes[0].code).toBe(`|A_1B_1| = ${len.toFixed(1).replace('.', ',')} мм`);
    expect(notes[1].code).toBe(`Ответ: ${len.toFixed(0)}`);
    // Beside @2 on its right, 2 mm off.
    expect(notes[0].x / MM).toBeCloseTo(at(2).x + 2, 3);
    // In R1, 2 mm in from its corner.
    expect(notes[1].x / MM).toBeCloseTo(areas[0].x + 2, 3);
    expect(notes[1].y / MM).toBeCloseTo(areas[0].y + 2, 3);
    expect(notes[1].w / MM).toBeLessThanOrEqual(areas[0].w - 4 + 1e-9);
    // At a place of the sheet in mm.
    expect(notes[2].x / MM).toBeCloseTo(150, 3);
    expect(notes[2].y / MM).toBeCloseTo(40, 3);
    expect(notes[2].code).toMatch(/^x = -?\d+(,\d)?$/);
  });

  it('no origin given: the first mark used is the origin', () => {
    const { blocks } = answerBlocks('задание 1\nA = @3\nB = (10, 0)\nSegment(A, B)', B, marks, areas, sheet, blankDark);
    const o = at(3);
    expect(blocks[0].code.split('\n')[0]).toBe(`НаБланке(${Math.round(o.x * 10) / 10}, ${Math.round(o.y * 10) / 10})`);
    expect(blocks[0].code).toContain('A = (0, 0)');
  });

  it('the example of the prompt on a blank with too few marks: every problem said, nothing thrown', () => {
    const { blocks, problems } = answerBlocks(ANSWER_EXAMPLE, B, marks, areas, sheet, blankDark);
    const said = problems.map((p) => `${p.task}: ${p.text}`);
    // Lines with marks the blank has not are kept as comments, not dropped silently.
    expect(said).toContain('3: строка «A = FromProjections(@7, @6)»: метки @7, @6 нет на бланке');
    expect(said).toContain('3: надпись у @9: такой метки нет');
    expect(said).toContain('2: начало @12: такой метки нет');
    expect(said).toContain('2: надпись в R2: такой рамки нет');
    expect(blocks.find((b) => b.title === 'Задание 3')!.code).toContain('# A = FromProjections(@7, @6)');
  });

  it('broken answers: unknown marks, unknown commands, numbers that cannot be counted, empty tasks', () => {
    const text = [
      'задание 1',
      'начало @1',
      'A = @2',
      'B = @9',
      'Foo(A, B)',
      'Segment(A, B',
      'надпись у @99 снизу: нет такой',
      'надпись в R7: нет рамки',
      'надпись у @2 справа: {Nonsense(A):2} и {Distance(A, (0, 0)):0}',
      'задание 2',
      'задание 3',
      'надпись (10, 10): только надпись',
    ].join('\n');
    let out!: ReturnType<typeof answerBlocks>;
    expect(() => (out = answerBlocks(text, B, marks, areas, sheet, blankDark))).not.toThrow();
    const said = out.problems.map((p) => `${p.task}: ${p.text}`);
    expect(said).toContain('1: строка «B = @9»: метки @9 нет на бланке');
    expect(said).toContain('1: надпись у @99: такой метки нет');
    expect(said).toContain('1: надпись в R7: такой рамки нет');
    expect(said).toContain('1: в надписи не посчиталось {Nonsense(A):2}');
    expect(said).toContain('2: пустое задание');
    expect(said.some((s) => s.startsWith('1: строка чертежа «Foo(A, B)»'))).toBe(true);
    expect(said.some((s) => s.startsWith('1: строка чертежа «Segment(A, B»'))).toBe(true);
    expect(said.some((s) => s.startsWith('3:'))).toBe(false);
    // What could be counted is, what could not is «?».
    const note = out.blocks.find((b) => b.kind === 'note' && b.code.includes('и'))!;
    const dist = Math.hypot(at(2).x - at(1).x, at(2).y - at(1).y);
    expect(note.code).toBe(`? и ${dist.toFixed(0)}`);
    expect(out.tasks).toEqual(['1', '2', '3']);
    expect(out.blocks.filter((b) => b.kind === 'sketch').map((b) => b.title)).toEqual(['Задание 1']);
  });

  // BUG: fillNumbers (app/src/bridge/answer.ts:176) formats with toFixed, so a
  // small negative value rounds to «-0» (e.g. a trace's coordinate of -0.3 mm
  // with :0, or -0.04 with :1) — a student would write «0».
  it('a number that rounds to zero is written «0», not «-0»', () => {
    const { blocks } = answerBlocks('задание 1\nA = (0, -0.3)\nнадпись (10, 10): y = {y(A):0}; {-0.04:1}', B, [], [], sheet, blankDark);
    expect(blocks.find((b) => b.kind === 'note')!.code).toBe('y = 0; 0'); // actual: 'y = -0; -0'
  });

  it('a note on printing is moved off it, within the sheet', () => {
    // Printing everywhere in the left half of the picture.
    const on = new Uint8Array(100 * 141);
    for (let y = 0; y < 141; y++) for (let x = 0; x < 50; x++) on[y * 100 + x] = 1;
    const { blocks } = answerBlocks('задание 1\nнадпись у @2 слева: AB', B, marks, areas, sheet, { w: 100, h: 141, on });
    const n = blocks[0];
    expect(n.x + n.w).toBeLessThanOrEqual(sheet.w);
    // It started left of @2 (over the printing) and was moved right, toward the free half.
    expect(n.x / MM).toBeGreaterThan(at(2).x - 2 - n.w / MM);
  });

  it('never throws on garbage', () => {
    for (const t of ['', '```', 'задание', 'задание 1\nначало @', 'задание 1\nначало (1,)\n@@@', 'задание 1\nнадпись у @0 справа: x', 'задание 1\n{:}']) {
      expect(() => answerBlocks(t, B, marks, [], sheet, blankDark)).not.toThrow();
    }
  });
});
