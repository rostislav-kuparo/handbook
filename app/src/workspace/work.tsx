// The work as a whole: its header (who, what, which variant), what the teacher
// wants written (arrows over vectors, × in the cross product, «Відповідь:»,
// a decimal comma), a check of the document by those rules.
import type { Node as PMNode } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { useState } from 'react';
import { DEFAULT_HEADER, getSettings, setSettings, useSettings, type TeacherRules, type WorkHeader } from '../settings';
import { IconClose, IconHelp } from '../ui/icons';
import { ask, decide, showHelp, showModal } from '../ui/overlay';

// ------------------------------------------------------------------ rules

/** The rules as told to a chat that solves the tasks. */
export function rulesLines(r: TeacherRules = getSettings().rules, lang: 'uk' | 'ru' = getSettings().header.lang): string[] {
  const answer = lang === 'uk' ? 'Відповідь' : 'Ответ';
  return [
    ...(r.vectors ? ['Векторы — всегда со стрелкой: $\\vec{a}$, $\\vec{AB}$ (не жирным и не без стрелки).'] : []),
    ...(r.cross ? ['Векторное произведение — знак ×: $\\vec{a} \\times \\vec{b}$ (не точка и не квадратные скобки).'] : []),
    ...(r.answer ? [`В конце каждого задания — отдельная строка «${answer}: …».`] : []),
    ...(r.comma ? ['Десятичные дроби — с запятой: 2,5 (не 2.5); координаты тогда через точку с запятой: (1,5; 2).'] : []),
  ];
}

const VEC = String.raw`(?:\p{L}[̅⃗])+`;
const TASK = /^\s*(?:задание|завдання|задача|вправа|упражнение|№)\s*\d+/i;
const ANSWER = /^\s*(?:ответ|відповідь|отв\.|відп\.)\s*[:.]/i;

export interface RuleProblem {
  /** Document position of the place. */
  pos: number;
  text: string;
  /** What «Исправить» puts there, when it can be mended. */
  fix?: { from: number; to: number; text: string };
}

/** Where the document breaks the teacher's rules. */
export function checkRules(doc: PMNode, r: TeacherRules = getSettings().rules, lang: 'uk' | 'ru' = getSettings().header.lang): RuleProblem[] {
  const out: RuleProblem[] = [];
  const cross = new RegExp(String.raw`\|\s*${VEC}\s*(·)\s*${VEC}\s*\|`, 'gu');
  let task: { pos: number; title: string; answered: boolean } | null = null;
  const endTask = () => {
    if (r.answer && task && !task.answered) out.push({ pos: task.pos, text: `«${task.title}» — нет строки «${lang === 'uk' ? 'Відповідь' : 'Ответ'}:»` });
  };
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph') return node.type.name === 'doc';
    const text = node.textContent;
    if (TASK.test(text)) {
      endTask();
      task = { pos, title: text.trim().slice(0, 30), answered: false };
    } else if (task && ANSWER.test(text)) task.answered = true;
    if (r.cross)
      for (const m of text.matchAll(cross)) {
        // The «·» of the match, in the paragraph: its offset in UTF-16 is what ProseMirror counts.
        const at = m.index! + m[0].indexOf('·', 1);
        out.push({ pos: pos + 1 + at, text: `«${m[0].trim()}» — векторное произведение пишется через ×`, fix: { from: pos + 1 + at, to: pos + 2 + at, text: '×' } });
      }
    if (r.comma)
      for (const m of text.matchAll(/\d\.\d/g)) out.push({ pos: pos + 1 + m.index!, text: `«${text.slice(Math.max(0, m.index! - 6), m.index! + 8).trim()}» — десятичная запятая`, fix: { from: pos + 2 + m.index!, to: pos + 3 + m.index!, text: ',' } });
    return false;
  });
  endTask();
  return out;
}

/** «Проверить по правилам»: what is wrong, and mending what can be mended. */
export function checkDoc(view: EditorView) {
  const problems = checkRules(view.state.doc);
  if (!problems.length) return decide('По правилам преподавателя всё верно');
  showModal((close) => <Problems view={view} problems={problems} onClose={close} />);
}

function Problems({ view, problems, onClose }: { view: EditorView; problems: RuleProblem[]; onClose: () => void }) {
  const fixable = problems.filter((p) => p.fix);
  const go = (p: RuleProblem) => {
    onClose();
    const tr = view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(Math.min(p.pos + 1, view.state.doc.content.size))));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  };
  const mend = () => {
    let tr = view.state.tr;
    // From the end, so the places before stay where they are.
    for (const p of [...fixable].sort((a, b) => b.fix!.from - a.fix!.from)) {
      tr = tr.insertText(p.fix!.text, p.fix!.from, p.fix!.to);
    }
    view.dispatch(tr);
    onClose();
    decide(`Исправлено: ${fixable.length}`);
  };
  return (
    <div className="help glass" role="dialog" aria-modal="true">
      <h3>Не по правилам: {problems.length}</h3>
      <ul className="rule-problems">
        {problems.slice(0, 40).map((p, i) => (
          <li key={i}>
            <button className="link" onClick={() => go(p)}>
              {p.text}
            </button>
          </li>
        ))}
      </ul>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>
          Закрыть
        </button>
        {fixable.length > 0 && (
          <button className="btn primary" autoFocus onClick={mend}>
            Исправить · {fixable.length}
          </button>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- header

const surname = (name: string) => name.trim().split(/\s+/)[0] ?? '';

/** The header's lines, in the work's language. */
export function headerLines(h: WorkHeader): string[] {
  const uk = h.lang === 'uk';
  const lines: string[] = [];
  if (h.subject.trim()) lines.push(h.subject.trim());
  const work = [h.work.trim(), h.variant.trim() ? `${uk ? 'Варіант' : 'Вариант'} ${h.variant.trim()}` : ''].filter(Boolean).join(' · ');
  if (work) lines.push(work);
  if (h.name.trim()) lines.push(`${uk ? 'Виконав: студент' : 'Выполнил: студент'}${h.group.trim() ? ` ${uk ? 'групи' : 'группы'} ${h.group.trim()}` : ''} ${h.name.trim()}`);
  if (h.teacher.trim()) lines.push(`${uk ? 'Перевірив' : 'Проверил'}: ${h.teacher.trim()}`);
  return lines;
}

/** The header at the document's start: written anew over an old one. */
export function insertHeader(view: EditorView, h: WorkHeader) {
  const lines = headerLines(h);
  if (!lines.length) return;
  const { state } = view;
  const s = state.schema;
  // An earlier header: the first lines up to «Перевірив/Проверил» or «Виконав/Выполнил» (within the first six).
  let end = 0;
  let i = 0;
  state.doc.forEach((n, pos) => {
    if (i++ >= 6 || n.type.name !== 'paragraph') return;
    if (/^(виконав|выполнил|перевірив|проверил)/i.test(n.textContent.trim())) end = pos + n.nodeSize;
  });
  const nodes = [...lines.map((l) => s.nodes.paragraph.create(null, s.text(l))), s.nodes.paragraph.create()];
  // Only the lines of the header itself go: a first sheet that is a task keeps it, the header after.
  const first = state.doc.firstChild;
  const from = end ? 0 : first?.type.name === 'blank' ? first.nodeSize : 0;
  const tr = state.tr.replaceWith(from, end || from, nodes);
  view.dispatch(tr.scrollIntoView());
  decide(end ? 'Шапка работы обновлена' : 'Шапка работы в начале документа');
}

/** The name of the files given in, by the template. */
export function fileStem(h: WorkHeader = getSettings().header, docTitle = ''): string {
  const sub = (k: string) =>
    ({ фамилия: surname(h.name), имя: h.name.trim(), работа: h.work.trim() || docTitle, предмет: h.subject.trim(), вариант: h.variant.trim(), группа: h.group.trim() })[k] ?? '';
  let tpl = h.files || DEFAULT_HEADER.files;
  // No variant: «в{вариант}» goes whole.
  if (!h.variant.trim()) tpl = tpl.replace(/в?\{вариант\}/gi, '');
  const stem = tpl
    .replace(/\{([^{}]+)\}/g, (_, k: string) => sub(k.toLowerCase()).replace(/\s+/g, '_'))
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return stem || docTitle || 'Работа';
}

/** «Работа…»: the header, the teacher's rules. */
export function workDialog(view: EditorView | null) {
  showModal((close) => <WorkDialog view={view} onClose={close} />);
}

function WorkDialog({ view, onClose }: { view: EditorView | null; onClose: () => void }) {
  const settings = useSettings();
  const [h, setH] = useState<WorkHeader>(settings.header);
  const r = settings.rules;
  const field = (key: Exclude<keyof WorkHeader, 'lang'>, label: string, hint = '') => (
    <label>
      {label}
      <input value={h[key]} placeholder={hint} spellCheck={false} onChange={(e) => setH({ ...h, [key]: e.target.value })} />
    </label>
  );
  const save = () => setSettings({ header: h });
  const rule = (key: keyof TeacherRules, name: string) => (
    <button className="chip" aria-pressed={r[key]} onClick={() => setSettings({ rules: { ...r, [key]: !r[key] } })}>
      {name}
    </button>
  );
  return (
    <div className="ask-ai work-dialog glass" role="dialog" aria-modal="true" aria-label="Работа">
      <header>
        <h3>Работа</h3>
        <span>
          <button className="icon-btn" onClick={() => showHelp('Работа', <WorkHelp />)} aria-label="Как это работает">
            <IconHelp />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              save();
              onClose();
            }}
            aria-label="Закрыть"
          >
            <IconClose />
          </button>
        </span>
      </header>
      <div className="work-cols">
        <section className="ask-ai-side">
          <h4>Шапка</h4>
          <div className="choice" role="group" aria-label="Язык работы">
            <button className="chip" aria-pressed={h.lang === 'uk'} onClick={() => setH({ ...h, lang: 'uk' })}>
              Українська
            </button>
            <button className="chip" aria-pressed={h.lang === 'ru'} onClick={() => setH({ ...h, lang: 'ru' })}>
              Русский
            </button>
          </div>
          {field('subject', 'Предмет', 'Аналітична геометрія')}
          {field('work', 'Работа', 'ІДЗ №1')}
          {field('variant', 'Вариант', '19')}
          {field('name', 'Фамилия и имя', 'Іваненко Іван')}
          {field('group', 'Группа', 'КН-11')}
          {field('teacher', 'Преподаватель', 'доц. Петренко П. П.')}
          {field('files', 'Имена файлов при сдаче', '{фамилия}_{работа}_{предмет}_в{вариант}')}
          <p className="ask-ai-note">Файлы назовутся: {fileStem(h)}.pdf</p>
        </section>
        <section className="ask-ai-side">
          <h4>Правила преподавателя</h4>
          <div className="choice col" role="group">
            {rule('vectors', 'Стрелки над векторами')}
            {rule('cross', '× в векторном произведении')}
            {rule('answer', '«Відповідь:» в каждом задании')}
            {rule('comma', 'Десятичная запятая')}
          </div>
          <p className="ask-ai-note">Формулы пишутся по этим правилам; запрос для чата их называет.</p>
          {view && (
            <button
              className="btn"
              onClick={() => {
                onClose();
                checkDoc(view);
              }}
            >
              Проверить документ
            </button>
          )}
        </section>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button
          className="btn ghost"
          onClick={() => {
            save();
            onClose();
          }}
        >
          Готово
        </button>
        {view && (
          <button
            className="btn primary"
            disabled={!headerLines(h).length}
            onClick={() => {
              save();
              onClose();
              insertHeader(view, h);
            }}
          >
            Вставить шапку
          </button>
        )}
      </div>
    </div>
  );
}

function WorkHelp() {
  return (
    <>
      <p>
        Шапка — кто и что сдаёт. Программа запоминает её и вставляет в начало документа («Вставить шапку»); старая шапка заменяется новой. По ней же
        называются файлы при сдаче: в шаблоне {'{фамилия}'}, {'{имя}'}, {'{работа}'}, {'{предмет}'}, {'{вариант}'}, {'{группа}'}.
      </p>
      <p>
        Правила преподавателя — как он хочет видеть записи. «Стрелки над векторами»: жирные векторы из чата ($\mathbf{'{a}'}$) пишутся со стрелкой.
        «× в векторном произведении»: точка между двумя векторами в модуле |…| становится крестом. «Десятичная запятая»: 2.5 → 2,5. Правила действуют на
        формулы, которые вы вставляете или набираете, и попадают в запрос для чата.
      </p>
      <p>«Проверить документ» — найти то, что уже написано не по правилам: что можно — исправить разом, к остальному — перейти щелчком.</p>
    </>
  );
}

/** A note asking to fill the header, before giving the work in. */
export async function headerMissing(): Promise<boolean> {
  const h = getSettings().header;
  if (h.name.trim()) return false;
  return !(await ask('Шапка не заполнена', 'Имена файлов строятся по фамилии и названию работы из шапки. Сдать с именем документа?', 'Сдать так'));
}

// ----------------------------------------------------------------- giving in

export interface GiveInChoice {
  pdf: boolean;
  photos: boolean;
  zip: boolean;
}

/** «Сдать работу»: what goes, under which names. */
export function GiveIn({ stem, hasDesk, pdfOk, onGo, onClose }: { stem: string; hasDesk: boolean; pdfOk: boolean; onGo: (c: GiveInChoice) => Promise<void>; onClose: () => void }) {
  const [c, setC] = useState<GiveInChoice>({ pdf: pdfOk, photos: hasDesk, zip: false });
  const [busy, setBusy] = useState(false);
  const names = [...(c.pdf ? [`${stem}.pdf`] : []), ...(c.photos ? [`${stem}_1.jpg, ${stem}_2.jpg…`] : [])];
  const chip = (key: keyof GiveInChoice, name: string, ok = true) => (
    <button className="chip" disabled={!ok} aria-pressed={c[key] && ok} onClick={() => setC({ ...c, [key]: !c[key] })}>
      {name}
    </button>
  );
  return (
    <div className="ask glass" role="dialog" aria-modal="true" aria-label="Сдать работу">
      <h3>Сдать работу</h3>
      <div className="choice col" role="group">
        {chip('pdf', 'PDF', pdfOk)}
        {chip('photos', 'Фото листов на столе', hasDesk)}
        {chip('zip', 'Одним архивом .zip')}
      </div>
      <p className="ask-ai-note">{c.zip ? `${stem}.zip: ${names.join(', ') || '—'}` : names.join(', ') || 'Ничего не выбрано'}</p>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        <button className="btn ghost" onClick={onClose}>
          Отмена
        </button>
        <button
          className="btn primary"
          autoFocus
          disabled={busy || !names.length}
          onClick={async () => {
            setBusy(true);
            try {
              await onGo(c);
            } finally {
              onClose();
            }
          }}
        >
          {busy ? 'Готовлю…' : 'Выбрать папку…'}
        </button>
      </div>
    </div>
  );
}

/** A request for a chat that solves the tasks: how to write the answer so it comes in as handwriting, the teacher's rules. */
export function docPrompt(): string {
  const h = getSettings().header;
  const uk = h.lang === 'uk';
  return [
    'Реши задания (они ниже или на картинке) и оформи решение так, как студент пишет его в тетради. Приложение Handbook перепишет ответ от руки почерком студента, поэтому:',
    `- язык решения — ${uk ? 'украинский' : 'русский'};`,
    `- каждое задание начинай отдельной строкой «${uk ? 'Завдання' : 'Задание'} N»;`,
    '- пиши по строкам, коротко, без markdown: без **, #, списков и таблиц;',
    '- формулы — LaTeX внутри $…$ прямо в строке: $x_1 = \\frac{3}{4}$; определители, матрицы и системы — отдельной строкой $$\\begin{vmatrix} … \\end{vmatrix}$$;',
    '- рисунок или график, если нужен, — блоком ```чертёж с командами в стиле GeoGebra (A = (0, 0), Segment(A, B), Circle(O, 3), f(x) = x^2);',
    ...(h.variant.trim() ? [`- вариант: ${h.variant.trim()};`] : []),
    ...rulesLines().map((l) => `- ${l}`),
    '- никаких пояснений от себя до и после решения.',
  ].join('\n');
}
