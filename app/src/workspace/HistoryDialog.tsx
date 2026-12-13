// «История версий»: the copies kept while the document was written, and going back to one.
import { undo } from 'prosemirror-history';
import { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { useEffect, useState } from 'react';
import { IconClose, IconHelp } from '../ui/icons';
import { decide, showHelp, showModal } from '../ui/overlay';
import { getDocs, type DocFile } from './docs';
import { keepVersion, linesOf, versionContent, versionsOf, type Version } from './history';

export function historyDialog(view: EditorView | null) {
  const doc = getDocs().doc;
  if (!view || !doc) return;
  showModal((close) => <History view={view} doc={doc} onClose={close} />);
}

const when = (t: number) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `сегодня ${d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}` : d.toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
};

function History({ view, doc, onClose }: { view: EditorView; doc: DocFile; onClose: () => void }) {
  const [list, setList] = useState<Version[] | null>(null);
  const [pick, setPick] = useState<Version | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{ slot: number; content: unknown } | null>(null);
  // The picked version's content, once it has come (not the one picked before).
  const content = loaded && loaded.slot === pick?.slot ? loaded.content : null;

  useEffect(() => {
    void versionsOf(doc).then((v) => {
      setList(v);
      setPick(v[0] ?? null);
    });
  }, [doc]);
  useEffect(() => {
    if (!pick) return;
    void versionContent(doc, pick)
      .then((c) => {
        setLoaded({ slot: pick.slot, content: c });
        setLines(linesOf(c));
      })
      .catch((err) => decide(String(err instanceof Error ? err.message : err), { error: true }));
  }, [doc, pick]);

  const restore = async () => {
    if (!content) return;
    // What is there now is kept first: going back can be undone too (Ctrl+Z, or this list).
    await keepVersion({ ...doc, content: view.state.doc.toJSON(), updatedAt: Date.now() }, true);
    const next = PMNode.fromJSON(view.state.schema, content);
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.content));
    onClose();
    decide(`Документ — как был ${when(pick!.at)}`, { action: { label: 'Отменить', run: () => void undo(view.state, view.dispatch) } });
  };

  return (
    <div className="ask-ai history-dialog glass" role="dialog" aria-modal="true" aria-label="История версий">
      <header>
        <h3>История версий</h3>
        <span>
          <button className="icon-btn" onClick={() => showHelp('История версий', <Help />)} aria-label="Как это работает">
            <IconHelp />
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <IconClose />
          </button>
        </span>
      </header>
      {list && !list.length && <p className="ask-ai-step">Версий пока нет: первая сохранится, пока вы пишете (не чаще раза в 10 минут).</p>}
      {list && list.length > 0 && (
        <div className="history-body">
          <ol className="history-list">
            {list.map((v) => (
              <li key={v.slot}>
                <button className="chip" aria-pressed={pick?.slot === v.slot} onClick={() => setPick(v)}>
                  <b>{when(v.at)}</b>
                  <span>{v.words || 'пусто'}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="history-preview">
            {lines.slice(0, 200).map((l, i) => (
              <p key={i}>{l || ' '}</p>
            ))}
          </div>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>
          Закрыть
        </button>
        <button className="btn primary" disabled={!content} onClick={restore}>
          Вернуть эту версию
        </button>
      </div>
    </div>
  );
}

function Help() {
  return (
    <p>
      Пока вы пишете, программа сама откладывает копию документа — не чаще раза в 10 минут, последние 60. «Вернуть эту версию» заменяет текст на выбранный;
      то, что было, тоже откладывается, так что вернуться можно и обратно — сразу кнопкой «Отменить» или Ctrl+Z, или позже из этого списка.
    </p>
  );
}
