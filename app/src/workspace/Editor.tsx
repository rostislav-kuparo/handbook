// The sheet's text: ProseMirror for typing (input, IME, paste, undo), the
// core for the ink laid over it.
import { useEffect, useRef } from 'react';
import { baseKeymap, chainCommands, createParagraphNear, liftEmptyBlock, newlineInCode, splitBlockAs } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { Schema, type Node as PMNode } from 'prosemirror-model';
import { EditorState, Plugin, Selection, type Command } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import { inkPlugin } from './ink';
import { pagingPlugin, type BlankSheet } from './paging';
import { blankSpec, BlankView } from './blank';
import { mathPlugin, mathTextOfHtml, scriptSpec } from './math';
import { caretPlugin } from './caret';
import type { PageGeo } from './pages';
import { fenceEnter, pasteSketches, pickedEnter, sketchSpec, SketchView, withSketches } from './sketch';
import { decide } from '../ui/overlay';

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'text*',
      // breakBefore: the paragraph starts a sheet of its own (Ctrl+Enter).
      attrs: { breakBefore: { default: false } },
      parseDOM: [{ tag: 'p', getAttrs: (el) => ({ breakBefore: (el as HTMLElement).hasAttribute('data-break') }) }],
      toDOM: (n) => ['p', n.attrs.breakBefore ? { 'data-break': '' } : {}, 0],
    },
    sketch: sketchSpec,
    blank: blankSpec,
    text: {},
  },
  marks: { script: scriptSpec },
});

const placeholder = (text: string) =>
  new Plugin({
    props: {
      decorations(state) {
        const d = state.doc;
        if (d.childCount !== 1 || d.firstChild!.content.size > 0) return null;
        return DecorationSet.create(d, [Decoration.node(0, d.firstChild!.nodeSize, { class: 'placeholder', 'data-placeholder': text })]);
      },
    },
  });

/** Enter: a new paragraph never starts a sheet of its own, even split from one that does. */
const enter = chainCommands(newlineInCode, createParagraphNear, liftEmptyBlock, splitBlockAs((n) => ({ type: n.type, attrs: { ...n.attrs, breakBefore: false } })));

/** Ctrl+Enter: what follows the caret starts a new sheet. */
const pageBreak: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== 'paragraph') return false;
  if (dispatch) {
    // At a line's start the line itself goes to the next sheet; inside it, what follows the caret.
    const tr =
      $from.parentOffset === 0
        ? state.tr.setNodeMarkup($from.before(), null, { ...$from.parent.attrs, breakBefore: true })
        : state.tr.split($from.pos, 1, [{ type: $from.parent.type, attrs: { breakBefore: true } }]);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Backspace at the start of a paragraph that starts a sheet: the break goes first. */
const unbreak: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || !$from.parent.attrs.breakBefore) return false;
  dispatch?.(state.tr.setNodeMarkup($from.before(), null, { ...$from.parent.attrs, breakBefore: false }));
  return true;
};

function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

interface Props {
  /** Identity of the document: a new one makes a new editor. */
  docKey: string;
  /** Seed of the letters: the same document always writes the same. */
  seedOf: string;
  content: unknown;
  onChange: (json: unknown) => void;
  onBusy: (n: number) => void;
  viewRef?: (v: EditorView | null) => void;
  /** The sheet's format now (read whenever the sheets are counted). */
  geo: () => PageGeo;
  onLayout: (p: { pages: number; blanks: BlankSheet[]; wides: number[] }) => void;
  /** A pasted text: taken as a neural net's answer for a task (true), or pasted as usual. */
  onAnswer?: (text: string) => boolean;
}

export function Editor({ docKey, seedOf, content, onChange, onBusy, viewRef, geo, onLayout, onAnswer }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const cb = useRef({ onChange, onBusy, geo, onLayout, onAnswer });
  cb.current = { onChange, onBusy, geo, onLayout, onAnswer };

  useEffect(() => {
    let doc: PMNode;
    try {
      doc = schema.nodeFromJSON(content);
    } catch {
      doc = schema.node('doc', null, [schema.node('paragraph')]);
    }
    doc = withSketches(doc, EditorState.create({ schema }));
    // The caret in the first line of text, not on a task or drawing that opens the document.
    const first = Selection.findFrom(doc.resolve(0), 1, true) ?? undefined;
    const view = new EditorView(host.current!, {
      state: EditorState.create({
        doc,
        selection: first,
        plugins: [
          history(),
          keymap({
            'Mod-z': undo,
            'Mod-y': redo,
            'Mod-Shift-z': redo,
            Enter: (st, d, v) => fenceEnter(st, d, v) || pickedEnter(st, d, v) || enter(st, d, v),
            'Mod-Enter': pageBreak,
            Backspace: unbreak,
          }),
          keymap(baseKeymap),
          placeholder('Начните печатать'),
          caretPlugin(),
          mathPlugin(() => decide('Таблица в формуле — отдельным чертежом')),
          inkPlugin({ seed: hash(seedOf), onBusy: (n) => cb.current.onBusy(n) }),
          pagingPlugin(
            () => cb.current.geo(),
            (p) => cb.current.onLayout(p),
          ),
        ],
      }),
      attributes: { class: 'editor', spellcheck: 'false' },
      nodeViews: { sketch: (node, v, getPos) => new SketchView(node, v, getPos), blank: (node, v, getPos) => new BlankView(node, v, getPos) },
      handlePaste(v, e) {
        if (e.clipboardData?.types.includes('application/x-prosemirror')) return false;
        // Formulas rendered on a site (KaTeX, MathJax, Wikipedia) come back as their LaTeX.
        const html = e.clipboardData?.getData('text/html');
        const text = (html && mathTextOfHtml(html)) || e.clipboardData?.getData('text/plain');
        if (!text) return false;
        // A neural net's answer for the task above: laid onto the task.
        if (cb.current.onAnswer?.(text)) return true;
        const { drawings, formulas } = pasteSketches(v, text);
        const said = [drawings && (drawings === 1 ? 'чертёж — по командам' : `чертежей по командам: ${drawings}`), formulas && `формул от руки: ${formulas}`]
          .filter(Boolean)
          .join(' · ');
        if (said) decide(said[0].toUpperCase() + said.slice(1));
        return drawings + formulas > 0;
      },
      dispatchTransaction(tr) {
        const next = view.state.apply(tr);
        view.updateState(next);
        if (tr.docChanged) cb.current.onChange(next.doc.toJSON());
        // Where the caret is matters on the desk too (writing on the photo).
        if (tr.docChanged || tr.selectionSet) window.dispatchEvent(new Event('hb-sel'));
      },
    });
    view.focus();
    viewRef?.(view);
    return () => {
      viewRef?.(null);
      view.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  return <div ref={host} style={{ position: 'relative' }} />;
}
