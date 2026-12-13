// An imported old document as this version's document: paragraphsToContent →
// the editor's schema → withSketches (what the editor does when it opens it).
import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { paragraphsToContent } from '../src/workspace/docs';
import { schema } from '../src/workspace/Editor';
import { textToNodes, withSketches } from '../src/workspace/sketch';
import { readIncoming, type Para } from '../src/workspace/importing';
import { AI, backup, PEN, PNG, SKETCH_CODE } from './fixtures/old';

const state = EditorState.create({ schema });
const open = (content: unknown) => withSketches(schema.nodeFromJSON(content), state);
const kids = (doc: PMNode) => {
  const out: PMNode[] = [];
  doc.forEach((n) => void out.push(n));
  return out;
};
const scripts = (n: PMNode) => {
  const out: { text: string; kind: string }[] = [];
  n.forEach((c) => {
    const m = c.marks.find((k) => k.type.name === 'script');
    if (m) out.push({ text: c.text ?? '', kind: m.attrs.kind });
  });
  return out;
};

describe('paragraphsToContent', () => {
  it('strings become paragraphs (empty ones without text), objects become sketch nodes with all their attrs', () => {
    const sk = { sketch: { code: SKETCH_CODE, pen: PEN, title: 'T', ai: AI } };
    expect(paragraphsToContent(['а', '', sk, 'б'])).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'а' }] },
        { type: 'paragraph' },
        { type: 'sketch', attrs: { code: SKETCH_CODE, pen: PEN, title: 'T', ai: AI } },
        { type: 'paragraph', content: [{ type: 'text', text: 'б' }] },
      ],
    });
  });

  it('a blank opens the document', () => {
    const blank = { src: PNG, name: 'B', w: 10, h: 20, white: 250 };
    expect(paragraphsToContent(['x'], blank).content[0]).toEqual({ type: 'blank', attrs: blank });
  });

  it('nothing at all is one empty line', () => {
    expect(paragraphsToContent([])).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });

  it('is valid for the editor schema', () => {
    const doc = schema.nodeFromJSON(paragraphsToContent(['a', { sketch: { code: 'A = (0, 0)', pen: null, title: '', ai: null } }], { src: PNG, name: 'B', w: 1, h: 1, white: 255 }));
    doc.check();
    expect(kids(doc).map((n) => n.type.name)).toEqual(['blank', 'paragraph', 'sketch']);
  });
});

describe('textToNodes', () => {
  it('a ``` fence of commands becomes a drawing; the text round it stays', () => {
    const { nodes, drawings } = textToNodes(state, 'Построим:\n```\nA = (0, 0)\nB = (10, 5)\nSegment(A, B)\n```\nГотово.');
    expect(drawings).toBe(1);
    expect(nodes.map((n) => n.type.name)).toEqual(['paragraph', 'sketch', 'paragraph']);
    expect(nodes[1].attrs.code).toBe('A = (0, 0)\nB = (10, 5)\nSegment(A, B)');
    expect(nodes[0].textContent).toBe('Построим:');
    expect(nodes[2].textContent).toBe('Готово.');
  });

  it('someone else’s code (```python) stays text', () => {
    const { nodes, drawings } = textToNodes(state, '```python\nprint(1)\n```');
    expect(drawings).toBe(0);
    expect(nodes.map((n) => n.textContent)).toEqual(['```python', 'print(1)', '```']);
  });

  it('a formula becomes letters with index marks', () => {
    const { nodes, formulas } = textToNodes(state, 'Пусть $x_1$ = 5');
    expect(formulas).toBe(1);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].textContent).toBe('Пусть x1 = 5');
    expect(scripts(nodes[0])).toEqual([{ text: '1', kind: 'sub' }]);
  });
});

describe('withSketches on an imported old backup', () => {
  const got = readIncoming('b.json', JSON.stringify(backup()));
  if (got.kind !== 'docs') throw new Error();
  const [plain, onBlank] = got.docs;
  const docOf = (d: { paragraphs: Para[]; blank?: unknown }) => open(paragraphsToContent(d.paragraphs, d.blank));

  it('the blank and the carried-over drawings survive with all their attrs', () => {
    const doc = docOf(onBlank);
    const n = kids(doc);
    expect(n[0].type.name).toBe('blank');
    expect(n[0].attrs).toMatchObject(onBlank.blank!);
    const sk = n.filter((x) => x.type.name === 'sketch');
    expect(sk.map((x) => x.attrs)).toEqual(onBlank.paragraphs.filter((p) => typeof p !== 'string').map((p) => (p as { sketch: object }).sketch));
  });

  it('text with formulas: $…$ become index marks, every word stays', () => {
    const doc = docOf(plain);
    const n = kids(doc);
    // The drawing kept whole.
    const sk = n.find((x) => x.type.name === 'sketch')!;
    expect(sk.attrs).toEqual({ code: SKETCH_CODE, pen: PEN, title: 'Треугольник', ai: AI });
    const lines = n.filter((x) => x.type.name === 'paragraph').map((x) => x.textContent);
    expect(lines[0]).toBe('Тема 1');
    expect(lines[1]).toBe('Пусть x и формула x1 + x2 = 5');
    expect(lines[2]).toBe('a2 + b2');
    expect(scripts(n[1])).toEqual([
      { text: 'x', kind: 'sub' },
      { text: '1', kind: 'sub' },
      { text: '2', kind: 'sub' },
    ]);
    expect(scripts(n[2])).toEqual([
      { text: '2', kind: 'sup' },
      { text: '2', kind: 'sup' },
    ]);
    // The html block's code stays as lines of text between ``` (it draws nothing).
    expect(lines).toContain('<script>draw()</script>');
    expect(lines.filter((l) => l === '```')).toHaveLength(2);
    expect(lines.slice(-2)).toEqual(['на полях', 'конец']);
  });

  it('``` drawings typed as text in an old document become drawings', () => {
    const doc = open(paragraphsToContent(['до', '```', 'A = (0, 0)', 'B = (3, 4)', 'Segment(A, B)', '```', 'после']));
    expect(kids(doc).map((n) => n.type.name)).toEqual(['paragraph', 'sketch', 'paragraph']);
    expect(kids(doc)[1].attrs.code).toBe('A = (0, 0)\nB = (3, 4)\nSegment(A, B)');
  });

  it('a document already written here (index marks of its own) is left as it is', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('x'), schema.text('1', [schema.marks.script.create({ kind: 'sub' })])]), schema.node('paragraph', null, [schema.text('$y_2$')])]);
    expect(withSketches(doc, state)).toBe(doc);
  });

  // BUG (inconsistency): withSketches (app/src/workspace/sketch.ts:351-371)
  // decides by ``` fences and $…$ formulas only, but then runs textToNodes
  // (sketch.ts:302), which also turns bare command lines (no ```) into a
  // drawing (findBareRuns). So the same old lines «A = (1, 2)», «B = (3, 4)»
  // stay text in one document and become a drawing in another that merely
  // has a $x_1$ somewhere. The words are not lost (they are the drawing's
  // code), but the document changes shape depending on an unrelated line.
  it('bare command lines are treated the same whether or not the document has a formula', () => {
    const lines = ['A = (1, 2)', 'B = (3, 4)'];
    const shape = (doc: PMNode) => kids(doc).slice(1).map((n) => n.type.name);
    const without = open(paragraphsToContent(['Решение', ...lines]));
    const withFormula = open(paragraphsToContent(['Решение $x_1$', ...lines]));
    expect(shape(without)).toEqual(['paragraph', 'paragraph']);
    expect(shape(withFormula)).toEqual(shape(without)); // actual: ['sketch']
  });

  it('plain text without fences or formulas is left as it is', () => {
    const doc = schema.nodeFromJSON(paragraphsToContent(['раз', 'два']));
    expect(withSketches(doc, state)).toBe(doc);
  });
});
