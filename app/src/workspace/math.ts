// Formulas in the text: LaTeX ($f_1$, \(\Pi_1\), $$x^2$$, '''…''') — typed,
// pasted from a chat or a site — becomes handwriting: Greek letters and math
// signs are characters, indices are smaller letters off the line (the
// `script` mark). Determinants, matrices and systems do not fit on a line:
// they become drawings of their own ($$…$$ in a drawing is a formula).
import type { MarkSpec, Node as PMNode, Schema } from 'prosemirror-model';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { convertMathInText, convertTex, hasTable, splitTables, TYPED_MATH, type MathRun } from '../sketch/tex';
import { SCRIPT_SCALE, SCRIPT_SHIFT, type ScriptKind } from '../sketch/env';

export const scriptSpec: MarkSpec = {
  attrs: { kind: { default: 'sub' } },
  // Writing on after an index is writing on the line again.
  inclusive: false,
  parseDOM: [
    { tag: 'sub', getAttrs: () => ({ kind: 'sub' }) },
    { tag: 'sup', getAttrs: () => ({ kind: 'sup' }) },
    { tag: 'span.script-sub', getAttrs: () => ({ kind: 'sub' }) },
    { tag: 'span.script-sup', getAttrs: () => ({ kind: 'sup' }) },
  ],
  toDOM: (m) => ['span', { class: `script-${m.attrs.kind}` }, 0],
};

/** Size and raise of every character of a paragraph (code points), as the ink core takes them; null: all plain. */
export function charStylesOf(node: PMNode): { scales: number[]; shifts: number[]; sig: string } | null {
  let any = false;
  const scales: number[] = [];
  const shifts: number[] = [];
  let sig = '';
  node.forEach((child) => {
    const kind = child.marks.find((m) => m.type.name === 'script')?.attrs.kind as ScriptKind | undefined;
    const n = [...(child.text ?? '')].length;
    if (kind) any = true;
    sig += `${kind ? kind[1] : '-'}${n}`;
    for (let i = 0; i < n; i++) {
      scales.push(kind ? SCRIPT_SCALE : 1);
      shifts.push(kind ? SCRIPT_SHIFT[kind] : 0);
    }
  });
  return any ? { scales, shifts, sig } : null;
}

/** Text nodes for converted runs. */
export function runNodes(schema: Schema, runs: MathRun[]): PMNode[] {
  return runs.map((r) => schema.text(r.text, r.script ? [schema.marks.script.create({ kind: r.script })] : []));
}

/** A formula with a table: a drawing holding it. */
const formulaBlock = (schema: Schema, tex: string) => schema.nodes.sketch.create({ code: `$$${tex}$$` });

/**
 * One line of text with formulas: its paragraph(s), with tables cut out into
 * drawings of their own; null when it has no formula.
 */
export function mathLine(schema: Schema, text: string): PMNode[] | null {
  const para = (t: string) => {
    const runs = convertMathInText(t);
    return schema.nodes.paragraph.create(null, runs ? runNodes(schema, runs) : t ? schema.text(t) : null);
  };
  const parts = splitTables(text);
  if (parts) return parts.map((p) => ('tex' in p ? formulaBlock(schema, p.tex) : para(text.slice(p.from, p.to))));
  return convertMathInText(text) ? [para(text)] : null;
}

/**
 * Rendered formulas in copied HTML (KaTeX, MathJax, MathML, Wikipedia) carry
 * their LaTeX source: the text of the HTML with them put back as $…$; null
 * when there are none.
 */
export function mathTextOfHtml(html: string): string | null {
  if (!/katex|<math|mjx|data-math|math\/tex/i.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let found = 0;
  const replace = (el: Element, tex: string | null | undefined) => {
    if (!tex) return;
    found++;
    el.replaceWith(doc.createTextNode(`$${tex.replace(/\\displaystyle\s*/g, '').trim()}$`));
  };
  doc.querySelectorAll('[data-math]').forEach((el) => replace(el, el.getAttribute('data-math')));
  doc.querySelectorAll('annotation[encoding="application/x-tex"]').forEach((a) => {
    // The outermost wrapper: KaTeX keeps a second, visual copy of the formula next to the MathML.
    const host = ['.katex-display', '.katex', 'mjx-container', '.MathJax', 'math'].map((sel) => a.closest(sel)).find(Boolean);
    if (host) replace(host, a.textContent);
  });
  doc.querySelectorAll('math[alttext]').forEach((el) => replace(el.closest('.mwe-math-element') ?? el, el.getAttribute('alttext')));
  doc.querySelectorAll('img.mwe-math-fallback-image-inline[alt], img.mwe-math-fallback-image-display[alt]').forEach((el) => replace(el, el.getAttribute('alt')));
  doc.querySelectorAll('script[type^="math/tex"]').forEach((el) => replace(el, el.textContent));
  doc.querySelectorAll('.MathJax_Preview, .MathJax_SVG, .MathJax_CHTML').forEach((el) => el.remove());
  if (!found) return null;
  // Block elements end lines.
  doc.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, tr, br, .katex-display').forEach((el) => el.after(doc.createTextNode('\n')));
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

/** The last formula typed: where it is and what it was (Backspace right after gives the source back). */
const lastKey = new PluginKey<{ from: number; to: number; source: string } | null>('math-last');

/**
 * Typing: a $…$ (or '''…''') closed by its last character turns into
 * handwriting at once; a table cuts its line around itself into a drawing.
 */
export function mathPlugin(onTable: () => void): Plugin {
  return new Plugin({
    key: lastKey,
    state: {
      init: () => null,
      apply(tr, cur) {
        const meta = tr.getMeta(lastKey);
        if (meta !== undefined) return meta;
        return tr.docChanged || tr.selectionSet ? null : cur;
      },
    },
    props: {
      handleTextInput(view, from, to, typed) {
        const { state } = view;
        const $from = state.doc.resolve(from);
        if ($from.parent.type.name !== 'paragraph') return false;
        // Several characters at once (autocorrect, a dictation, a tool): their formulas in one go.
        const whole = typed.length > 1 ? convertMathInText(typed) : null;
        if (whole) {
          const nodes = runNodes(state.schema, whole);
          const tr = state.tr.replaceWith(from, to, nodes);
          tr.setSelection(TextSelection.create(tr.doc, from + nodes.reduce((n, node) => n + node.nodeSize, 0)));
          tr.setStoredMarks([]);
          view.dispatch(tr);
          return true;
        }
        const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼') + typed;
        const m = TYPED_MATH.exec(before);
        if (!m) return false;
        const source = m[1] ?? m[2];
        const tex = source.startsWith('$') ? source.slice(1, -1) : source.slice(3, -3);
        const start = from - (source.length - typed.length);
        const schema = state.schema;
        if (hasTable(tex)) {
          // The line with its table: paragraphs and the drawing.
          const line = $from.parent.textContent;
          const text = line.slice(0, $from.parentOffset) + typed + line.slice($from.parentOffset + (to - from));
          const nodes = mathLine(schema, text);
          if (!nodes) return false;
          if (nodes[nodes.length - 1].type.name !== 'paragraph') nodes.push(schema.nodes.paragraph.create());
          const at = $from.before();
          const tr = state.tr.replaceWith(at, $from.after(), nodes);
          const end = at + nodes.reduce((n, node) => n + node.nodeSize, 0);
          tr.setSelection(TextSelection.create(tr.doc, end - 1));
          view.dispatch(tr.scrollIntoView());
          onTable();
          return true;
        }
        const runs = convertTex(tex);
        if (!runs.length) return false;
        const nodes = runNodes(schema, runs);
        const tr = state.tr.replaceWith(start, to, nodes);
        const end = start + nodes.reduce((n, node) => n + node.nodeSize, 0);
        tr.setSelection(TextSelection.create(tr.doc, end));
        tr.setStoredMarks([]);
        tr.setMeta(lastKey, { from: start, to: end, source });
        view.dispatch(tr);
        return true;
      },
      handleKeyDown(view, e) {
        if (e.key !== 'Backspace') return false;
        const last = lastKey.getState(view.state);
        const sel = view.state.selection;
        if (!last || !sel.empty || sel.from !== last.to) return false;
        // Right after a formula was written: its source again, as typed.
        const tr = view.state.tr.replaceWith(last.from, last.to, view.state.schema.text(last.source));
        tr.setMeta(lastKey, null);
        view.dispatch(tr);
        e.preventDefault();
        return true;
      },
    },
  });
}

/** How many formulas a text has (for the note after a paste). */
export const formulasIn = (text: string) => (text.match(/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)[^$\n]*?[^$\s\\]\$(?!\d)|['’]{3}[\s\S]+?['’]{3}/g) ?? []).length;
