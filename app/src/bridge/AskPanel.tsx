// «Заполнить с нейронкой»: the task marked up for a chat (its points @1, @2…,
// free places R1, R2…, a millimetre grid) and the request to go with it. The
// answer pasted into the document (Ctrl+V) lies on the task by itself.
import { IconClose, IconHelp } from '../ui/icons';
import { useEffect, useRef, useState } from 'react';
import type { EditorView } from 'prosemirror-view';
import { platform } from '../platform';
import { setSettings, useSettings } from '../settings';
import { showHelp } from '../ui/overlay';
import type { BlankAttrs } from '../workspace/blank';
import { blankSheet, bridgeBlank, type BlankMark } from './blank';
import { findMarks, freeAreas, markAt, markedPicture, markMm, sortMarks, type Area } from './marks';
import { MM } from './page';
import { blankPrompt, DEFAULT_ASK } from './prompt';
import { snapper } from './snap';

/** The search for points as it is now: marks found by an older one are looked for again. */
const FINDER = 2;

/** The task's marks, kept in the document with it: put right by hand, they stay so. */
export async function marksFor(view: EditorView, pos: number): Promise<BlankMark[]> {
  const node = view.state.doc.nodeAt(pos);
  if (!node) return [];
  const a = node.attrs as BlankAttrs;
  if (Array.isArray(a.marks) && (a.marksBy === 'hand' || a.marksBy === FINDER)) return a.marks;
  const marks = await findMarks(bridgeBlank(a));
  saveMarks(view, pos, marks, FINDER);
  return marks;
}

function saveMarks(view: EditorView, pos: number, marks: BlankMark[], by: number | 'hand') {
  const node = view.state.doc.nodeAt(pos);
  if (node?.type.name !== 'blank') return;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, marks, marksBy: by }).setMeta('addToHistory', false));
}

async function copyImage(png: Blob, name: string): Promise<'copied' | 'saved' | null> {
  const bytes = new Uint8Array(await png.arrayBuffer());
  try {
    if (platform.copy) await platform.copy.image(bytes);
    else await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return 'copied';
  } catch {
    return (await platform.dialog.save(`${name} — для нейронки.png`, [{ name: 'PNG', extensions: ['png'] }], bytes)) ? 'saved' : null;
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (platform.copy) await platform.copy.text(text);
    else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AskPanel({ view, pos, onClose }: { view: EditorView; pos: number; onClose: () => void }) {
  const attrs = view.state.doc.nodeAt(pos)!.attrs as BlankAttrs;
  const blank = bridgeBlank(attrs);
  const sheet = blankSheet(blank);
  const { ask: kept } = useSettings();
  const [ask, setAsk] = useState({ ...DEFAULT_ASK, ...kept, tasks: '', wishes: '' });
  const [marks, setMarks] = useState<BlankMark[] | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [picture, setPicture] = useState<{ blob: Blob; url: string } | null>(null);
  const [note, setNote] = useState<string | null>('Ищу точки на задании…');
  const [byHand, setByHand] = useState(attrs.marksBy === 'hand');
  const marksRef = useRef<BlankMark[] | null>(null);
  marksRef.current = marks;

  useEffect(() => {
    void (async () => {
      setAreas(await freeAreas(blank));
      setMarks(await marksFor(view, pos));
      setNote(null);
    })().catch((err) => setNote(`Не удалось разметить задание: ${String(err)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!marks) return;
    let alive = true;
    void markedPicture(blank, marks, areas).then((blob) => {
      if (!alive) return;
      setPicture((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return { blob, url: URL.createObjectURL(blob) };
      });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, areas]);
  useEffect(
    () => () => {
      if (picture) URL.revokeObjectURL(picture.url);
    },
    [picture],
  );

  const keep = (next: BlankMark[]) => {
    const sorted = sortMarks(blank, next);
    setMarks(sorted);
    setByHand(true);
    saveMarks(view, pos, sorted, 'hand');
  };
  const change = (patch: Partial<typeof ask>) => {
    const next = { ...ask, ...patch };
    setAsk(next);
    setSettings({ ask: { variant: next.variant, name: next.name } });
  };
  /** A click on the picture: the mark there goes, or a new one is put where the printing has a point (Alt: exactly there). */
  const clickPicture = async (e: React.MouseEvent<HTMLImageElement>) => {
    const list = marksRef.current;
    if (!list) return;
    const r = e.currentTarget.getBoundingClientRect();
    const at = { x: ((e.clientX - r.left) / r.width) * (sheet.w / MM), y: ((e.clientY - r.top) / r.height) * (sheet.h / MM) };
    const near = list.findIndex((m) => {
      const p = markMm(blank, m, sheet);
      return Math.hypot(p.x - at.x, p.y - at.y) < 2.5;
    });
    if (near >= 0) {
      keep(list.filter((_, i) => i !== near));
      return setNote(`Метка @${near + 1} убрана, номера после неё сдвинулись`);
    }
    const p = e.altKey ? { x: at.x * MM, y: at.y * MM, kind: 'free' as const } : (await snapper(blank))(at.x * MM, at.y * MM, sheet);
    keep([...list, markAt(blank, { x: p.x / MM, y: p.y / MM }, p.kind, sheet)]);
    setNote('Метка добавлена; номера идут по строкам сверху вниз');
  };

  return (
    <div className="ask-ai glass" role="dialog" aria-modal="true" aria-label="Заполнить с нейронкой">
      <header>
        <h3>Заполнить с нейронкой</h3>
        <span>
          <button className="icon-btn" onClick={() => showHelp('Заполнить с нейронкой', <AskHelp />)} aria-label="Что здесь">
            <IconHelp />
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <IconClose />
          </button>
        </span>
      </header>
      <div className="ask-ai-body">
        <div className="ask-ai-picture">{picture ? <img src={picture.url} alt="Задание с разметкой" onClick={(e) => void clickPicture(e)} /> : <p>{note}</p>}</div>
        <div className="ask-ai-side">
          <button
            className="btn primary big"
            disabled={!picture}
            onClick={async () => {
              const r = await copyImage(picture!.blob, attrs.name);
              setNote(r === 'copied' ? 'Картинка скопирована — вставьте её в чат' : r === 'saved' ? 'Картинка сохранена файлом — перетащите его в чат' : null);
            }}
          >
            1 · Копировать картинку
          </button>
          <button
            className="btn primary big"
            disabled={!marks}
            onClick={async () => setNote((await copyText(blankPrompt(blank, marks!, areas, ask))) ? 'Запрос скопирован — вставьте его в чат после картинки' : 'Не удалось скопировать запрос')}
          >
            2 · Копировать запрос
          </button>
          <p className="ask-ai-step">3 · Ответ из чата — Ctrl+V в документе, под заданием</p>
          {byHand && (
            <button
              className="btn ghost"
              onClick={async () => {
                const found = await findMarks(blank);
                setMarks(found);
                setByHand(false);
                saveMarks(view, pos, found, FINDER);
                setNote('Метки — как их нашла программа');
              }}
            >
              Вернуть метки программы
            </button>
          )}
          <label>
            <span>Вариант</span>
            <input value={ask.variant} onChange={(e) => change({ variant: e.target.value })} placeholder="как на бланке" />
          </label>
          <label>
            <span>Подпись</span>
            <input value={ask.name} onChange={(e) => change({ name: e.target.value })} placeholder="Прізвище І. П." />
          </label>
          <label>
            <span>Задания</span>
            <input value={ask.tasks} onChange={(e) => change({ tasks: e.target.value })} placeholder="все" />
          </label>
          <label>
            <span>Ещё</span>
            <input value={ask.wishes} onChange={(e) => change({ wishes: e.target.value })} placeholder="пожелания" />
          </label>
          {note && picture && <p className="ask-ai-note">{note}</p>}
        </div>
      </div>
    </div>
  );
}

function AskHelp() {
  return (
    <>
      <p>
        Программа находит на задании точки (@1, @2…) и свободные места (R1, R2…) и рисует их поверх картинки вместе с сеткой в миллиметрах. Нейронка видит
        картинку и называет точки по номерам; где они точно — знает программа, поэтому построения ложатся ровно на печать.
      </p>
      <p>
        Скопируйте картинку и запрос в чат, ответ скопируйте кнопкой у блока кода и вставьте в документ под заданием (<kbd>Ctrl+V</kbd>): чертежи и надписи
        лягут на задание вашим почерком. Если в ответе ошибки, программа скажет, где, и даст скопировать просьбу исправить.
      </p>
      <p>Щелчок по метке на картинке убирает её, по точке задания — добавляет; с Alt — ставит точно, где щёлкнули.</p>
    </>
  );
}
