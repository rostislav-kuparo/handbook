// A neural net's answer pasted under a task: each task becomes a drawing on
// it (its @-points put where the program knows them), each note a line of
// handwriting at its place (its {…} numbers counted from the drawing).
import type { EditorView } from 'prosemirror-view';
import { blankBefore, type BlankAttrs } from '../workspace/blank';
import { answerBlocks, isAnswer, type AnswerBlock } from './answer';
import { blankSheet, bridgeBlank } from './blank';
import { marksFor } from './AskPanel';
import { freeAreas } from './marks';
import { NOTE_SIZE } from './note';
import { noteBaseline, noteLine } from '../workspace/importing';
import { MM } from './page';
import { mmText } from './pickCode';
import { fixPrompt } from './prompt';
import { darkOf } from './snap';

export { isAnswer };


/** A note as a drawing on the task: its lines of handwriting from its top left corner (mm of the sheet). */
function noteSketch(b: AnswerBlock): string {
  const lines = b.code.split('\n');
  const size = b.size ?? NOTE_SIZE;
  return [`НаБланке(${mmText(b.x / MM)}, ${mmText(b.y / MM)})`, ...lines.map((l, i) => `Текст("${noteLine(l)}", (0, ${mmText(-noteBaseline(size, i))}))`)].join('\n');
}

export interface AnswerResult {
  tasks: string[];
  drawings: number;
  notes: number;
  problems: { task: string; text: string }[];
  /** What to send back to the chat to mend the mistakes. */
  fix: string | null;
}

/**
 * Lays the answer onto the task before the caret; null when there is no task
 * before it (the text is then pasted as usual).
 */
export function answerTarget(view: EditorView): number | null {
  return blankBefore(view.state.doc, view.state.selection.from);
}

export async function pasteAnswer(view: EditorView, text: string, pos: number): Promise<AnswerResult> {
  const a = view.state.doc.nodeAt(pos)!.attrs as BlankAttrs;
  const b = bridgeBlank(a);
  const [marks, areas, dark] = await Promise.all([marksFor(view, pos), freeAreas(b), darkOf(b)]);
  const { blocks, tasks, problems } = answerBlocks(text, b, marks, areas, blankSheet(b), dark);
  const s = view.state.schema;
  const nodes = blocks.map((k) => s.nodes.sketch.create({ code: k.kind === 'sketch' ? k.code : noteSketch(k), title: k.title, ai: k.ai }));
  if (nodes.length) {
    // Under the task, where the caret is: an empty line is taken by them, else they go after its block.
    const { $from } = view.state.selection;
    const tr = view.state.tr;
    if ($from.depth === 0) tr.insert(view.state.selection.to, nodes);
    else if ($from.node(1).type.name === 'paragraph' && $from.node(1).content.size === 0) tr.replaceWith($from.before(1), $from.after(1), nodes);
    else tr.insert($from.after(1), nodes);
    view.dispatch(tr.scrollIntoView());
  }
  return {
    tasks,
    drawings: blocks.filter((k) => k.kind === 'sketch').length,
    notes: blocks.filter((k) => k.kind === 'note').length,
    problems,
    fix: problems.length ? fixPrompt(problems) : null,
  };
}
