// LaTeX from chats as handwriting text: indices, arrows, fractions, signs.
import { describe, expect, it } from 'vitest';
import { convertMathInText, convertTex, type MathRun } from '../src/sketch/tex';

const flat = (runs: MathRun[] | null) => (runs ?? []).map((r) => (r.script === 'sub' ? `_[${r.text}]` : r.script === 'sup' ? `^[${r.text}]` : r.text)).join('');
const OVER = '\u0305';
const ARROW = '\u20d7';

describe('convertTex', () => {
  it('subscripts and superscripts', () => {
    expect(convertTex('x_1')).toEqual([{ text: 'x' }, { text: '1', script: 'sub' }]);
    expect(convertTex('A_{12}B_2')).toEqual([{ text: 'A' }, { text: '12', script: 'sub' }, { text: 'B' }, { text: '2', script: 'sub' }]);
    expect(flat(convertTex('x^2 + y^{n+1}'))).toBe('x^[2] + y^[n+1]');
    expect(flat(convertTex('\\Pi_1'))).toBe('Π_[1]');
  });

  it('degrees and primes are signs, not indices', () => {
    expect(flat(convertTex('30^\\circ'))).toBe('30°');
    expect(flat(convertTex("A'B''"))).toBe('A′B′′');
    expect(flat(convertTex('A^\\prime'))).toBe('A′');
  });

  it('\\vec{AB}: a bar over A, the arrow head over B; one letter: just the arrow', () => {
    expect(flat(convertTex('\\vec{AB}'))).toBe(`A${OVER}B${ARROW}`);
    expect(flat(convertTex('\\vec{a}'))).toBe(`a${ARROW}`);
    expect(flat(convertTex('\\overline{AB}'))).toBe(`A${OVER}B${OVER}`);
    // An arrow over a vector with an index: the index keeps its kind.
    expect(convertTex('\\vec{a_1}')).toEqual([{ text: `a${OVER}` }, { text: `1${ARROW}`, script: 'sub' }]);
  });

  it('\\frac on one line, brackets only where needed', () => {
    expect(flat(convertTex('\\frac{a+b}{2}'))).toBe('(a+b)/2');
    expect(flat(convertTex('\\frac{1}{2}'))).toBe('1/2');
    expect(flat(convertTex('\\dfrac{x}{y+1}'))).toBe('x/(y+1)');
    expect(flat(convertTex('\\frac{(x-1)(x+1)}{2}'))).toBe('((x-1)(x+1))/2');
    expect(flat(convertTex('\\sqrt{x+1}'))).toBe('√(x+1)');
    expect(flat(convertTex('\\sqrt[3]{8}'))).toBe('^[3]√8');
  });

  it('\\cdot is a dot, \\times a cross', () => {
    expect(flat(convertTex('a \\cdot b'))).toBe('a · b');
    expect(flat(convertTex('\\vec{a} \\times \\vec{b}'))).toBe(`a${ARROW} × b${ARROW}`);
  });

  it('Greek letters, relations, functions', () => {
    expect(flat(convertTex('\\alpha + \\beta = \\gamma'))).toBe('α + β = γ');
    expect(flat(convertTex('\\Delta ABC \\sim \\Delta A_1B_1C_1'))).toBe('Δ ABC ∼ Δ A_[1]B_[1]C_[1]');
    expect(flat(convertTex('\\varphi \\le \\pi'))).toBe('φ ≤ π');
    expect(flat(convertTex('AB \\perp CD, a \\parallel b'))).toBe('AB ⊥ CD, a ∥ b');
    expect(flat(convertTex('ab\\sin\\gamma'))).toBe('ab sin γ');
    expect(flat(convertTex('\\sin(x)'))).toBe('sin(x)');
    expect(flat(convertTex('x \\in \\mathbb{R}'))).toBe('x ∈ ℝ');
    expect(flat(convertTex('a \\not= b'))).toBe('a ≠ b');
  });

  it('text and spacing commands', () => {
    expect(flat(convertTex('S = 5\\,\\text{см}^2'))).toBe('S = 5 см^[2]');
    expect(flat(convertTex('\\left( x \\right)'))).toBe('( x )');
  });
});

describe('convertMathInText', () => {
  it('formulas in a line, the words round them kept', () => {
    expect(convertMathInText('Пусть $x_1$ = 5')).toEqual([{ text: 'Пусть ' }, { text: 'x' }, { text: '1', script: 'sub' }, { text: ' = 5' }]);
    expect(flat(convertMathInText('Угол $\\alpha$ и \\(\\Pi_1\\), а также $$\\vec{AB}$$.'))).toBe(`Угол α и Π_[1], а также A${OVER}B${ARROW}.`);
    expect(flat(convertMathInText("Отрезок '''A_0B_0''' — натуральная величина"))).toBe('Отрезок A_[0]B_[0] — натуральная величина');
  });

  it('no formula: null; money is no formula', () => {
    expect(convertMathInText('просто текст')).toBeNull();
    expect(convertMathInText('стоит $5 и $10')).toBeNull();
    expect(convertMathInText('$ x $')).toBeNull();
  });

  it('a table (determinant) stays as it is', () => {
    expect(convertMathInText('$\\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix}$')).toBeNull();
    // Beside an ordinary formula: the ordinary one converts, the table's source stays.
    const out = flat(convertMathInText('$x_1$ и $\\begin{pmatrix} a \\end{pmatrix}$'));
    expect(out.startsWith('x_[1] и ')).toBe(true);
  });

  // The teacher's notation: arrows over vectors and × in a vector product.
  it('a vector product as the teacher wants it', () => {
    expect(flat(convertMathInText('$[\\vec{a} \\times \\vec{b}] = \\vec{c}$'))).toBe(`[a${ARROW} × b${ARROW}] = c${ARROW}`);
  });
});

describe('teacher rules', () => {
  it('bold vectors get arrows, a dot between vectors in |…| becomes a cross', async () => {
    const { texByRules } = await import('../src/sketch/tex');
    const on = { vectors: true, cross: true, comma: false };
    expect(texByRules('\\mathbf{a} + \\bm b', on)).toBe('\\vec{a} + \\vec{b}');
    expect(texByRules('S = |\\vec{AB} \\cdot \\vec{AC}|', on)).toBe('S = |\\vec{AB} \\times \\vec{AC}|');
    expect(texByRules('\\left| \\vec a \\cdot \\vec b \\right|', on)).toBe('\\left| \\vec a \\times \\vec b \\right|');
    // A dot product outside |…| stays a dot.
    expect(texByRules('\\vec a \\cdot \\vec b = 0', on)).toBe('\\vec a \\cdot \\vec b = 0');
    expect(texByRules('\\mathbf{a}', { vectors: false, cross: false, comma: false })).toBe('\\mathbf{a}');
  });
  it('a decimal comma', async () => {
    const { convertTex, setTexRules } = await import('../src/sketch/tex');
    setTexRules({ vectors: false, cross: false, comma: true });
    expect(convertTex('x = 2.5').map((r) => r.text).join('')).toBe('x = 2,5');
    setTexRules({ vectors: false, cross: false, comma: false });
  });
});
