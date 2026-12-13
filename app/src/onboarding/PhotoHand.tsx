// «Почерк по фото страницы»: a page written by hand, photographed; the program
// finds its lines and traces the ink into pen strokes, the person types what
// each line says, and those lines teach the handwriting like lines written here.
import { useEffect, useRef, useState } from 'react';
import { look, straighten } from '../desk/desk';
import type { PhotoLine, PhotoPage } from '../hand/fromPhoto';
import { readPhotoPage } from '../hand/fromPhotoClient';
import { addLines, getHand } from '../hand/store';
import type { WrittenLine } from '../hand/types';
import { platform } from '../platform';
import { IconClose, IconHelp } from '../ui/icons';
import { decide, showHelp, showModal } from '../ui/overlay';

const STAGES: Record<string, string> = {
  gray: 'Смотрю на страницу…',
  probe: 'Меряю почерк…',
  ink: 'Ищу чернила…',
  ruling: 'Убираю линовку и клетку…',
  lines: 'Делю на строки…',
  strokes: 'Обвожу буквы…',
};

/** The language a line is written in, by its letters. */
export function langOf(text: string): string {
  if (/[іїєґІЇЄҐ]/.test(text)) return 'uk';
  if (/[а-яё]/i.test(text)) return 'ru';
  return 'en';
}

/** A line found that is likely no writing at all: few strokes, or barely any ink across. */
function junk(l: PhotoLine): boolean {
  if (l.strokes.length < 3) return true;
  const xs = l.strokes.flat().map((p) => p.x);
  return Math.max(...xs) - Math.min(...xs) < 900;
}

/** Opens the dialog: picks the photo first (nothing opens when none is picked). */
export async function photoHand(onDone?: () => void) {
  const f = await platform.dialog.openBin([{ name: 'Фото страницы', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]);
  if (!f) return;
  showModal((close) => (
    <PhotoHand
      bytes={f.bytes}
      name={f.name}
      onClose={close}
      onDone={() => {
        close();
        onDone?.();
      }}
    />
  ));
}

interface Row {
  line: PhotoLine;
  text: string;
  use: boolean;
}

function PhotoHand({ bytes, name, onClose, onDone }: { bytes: Uint8Array; name: string; onClose: () => void; onDone: () => void }) {
  const [stage, setStage] = useState('Смотрю на фото…');
  const [page, setPage] = useState<{ png: Uint8Array; read: PhotoPage; image: ImageBitmap } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [learning, setLearning] = useState(false);

  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        // A sheet lying on a desk: straightened first, as a scanner would.
        const looked = await look(bytes, name);
        const png = looked.a.found && !looked.a.found.scan ? await straighten(looked) : bytes;
        if (gone) return;
        const read = await readPhotoPage(png, (s) => !gone && setStage(STAGES[s] ?? 'Читаю…'));
        const image = await createImageBitmap(new Blob([new Uint8Array(png)]));
        if (gone) return;
        if (!read.lines.length) throw new Error('На фото не нашлось строк, написанных от руки');
        setPage({ png, read, image });
        setRows(read.lines.map((line) => ({ line, text: '', use: !junk(line) })));
      } catch (err) {
        if (!gone) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      gone = true;
    };
  }, [bytes, name]);

  const ready = rows.filter((r) => r.use && r.text.trim());

  const learn = async () => {
    if (!ready.length) return;
    setLearning(true);
    try {
      const now = Date.now();
      const lines: WrittenLine[] = ready.map((r, i) => ({ text: r.text.trim(), strokes: r.line.strokes, pointerType: 'photo', lang: langOf(r.text), at: now + i }));
      await addLines(lines);
      if (getHand().error) throw new Error(getHand().error!);
      decide(`Почерк с фото: ${ready.length} ${ready.length === 1 ? 'строка' : ready.length < 5 ? 'строки' : 'строк'} выучено`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLearning(false);
    }
  };

  const set = (i: number, r: Partial<Row>) => setRows((all) => all.map((x, j) => (j === i ? { ...x, ...r } : x)));

  return (
    <div className="ask-ai photo-hand glass" role="dialog" aria-modal="true" aria-label="Почерк по фото страницы">
      <header>
        <h3>Почерк по фото страницы</h3>
        <span>
          <button className="icon-btn" onClick={() => showHelp('Почерк по фото страницы', <Help />)} aria-label="Как это работает">
            <IconHelp />
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <IconClose />
          </button>
        </span>
      </header>
      {error && <p className="desk-error">{error}</p>}
      {!page && !error && <p className="phrase thinking">{stage}</p>}
      {page && (
        <>
          <p className="ask-ai-step">Впишите, что написано в каждой строке — буква в букву, как на фото. Лишние строки снимите галочкой.</p>
          <ol className="photo-lines">
            {rows.map((r, i) => (
              <li key={i} className={r.use ? '' : 'off'}>
                <label className="photo-use">
                  <input type="checkbox" checked={r.use} onChange={(e) => set(i, { use: e.target.checked })} aria-label={`Строка ${i + 1}`} />
                </label>
                <div className="photo-line">
                  <Crop image={page.image} line={r.line} />
                  <Traced line={r.line} />
                  <input
                    value={r.text}
                    placeholder={r.use ? 'что здесь написано' : 'не строка'}
                    disabled={!r.use}
                    spellCheck={false}
                    autoFocus={i === rows.findIndex((x) => x.use)}
                    onChange={(e) => set(i, { text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      const inputs = [...(e.currentTarget.closest('ol')?.querySelectorAll<HTMLInputElement>('input:not([type]):not(:disabled)') ?? [])];
                      const next = inputs[inputs.indexOf(e.currentTarget) + 1];
                      if (next) next.focus();
                      else void learn();
                    }}
                  />
                </div>
              </li>
            ))}
          </ol>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={onClose}>
              Отмена
            </button>
            <button className="btn primary" disabled={!ready.length || learning} onClick={learn}>
              {learning ? 'Учу почерк…' : `Выучить · ${ready.length}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The line as it is on the photo. */
function Crop({ image, line }: { image: ImageBitmap; line: PhotoLine }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const { x, y, w, h } = line.box;
    const k = Math.min(1, 900 / w);
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d')!.drawImage(image, x, y, w, h, 0, 0, c.width, c.height);
  }, [image, line]);
  return <canvas ref={ref} className="photo-crop" />;
}

/** The strokes the program traced: what it will learn from. */
function Traced({ line }: { line: PhotoLine }) {
  const pts = line.strokes.flat();
  if (!pts.length) return null;
  const x0 = Math.min(...pts.map((p) => p.x)) - 60;
  const x1 = Math.max(...pts.map((p) => p.x)) + 60;
  return (
    <svg className="photo-traced" viewBox={`${x0} -1000 ${x1 - x0} 1450`} preserveAspectRatio="xMinYMid meet" aria-hidden>
      <line x1={x0} x2={x1} y1={0} y2={0} className="base" />
      <line x1={x0} x2={x1} y1={-450} y2={-450} className="xh" />
      {line.strokes.map((s, i) => (
        <polyline key={i} points={s.map((p) => `${p.x},${-p.y}`).join(' ')} />
      ))}
    </svg>
  );
}

function Help() {
  return (
    <>
      <p>
        Сфотографируйте страницу, исписанную своей рукой: конспект, черновик. Подойдёт тетрадь в линейку или клетку — линовку программа убирает сама.
        Лист, лежащий на столе, выпрямляется.
      </p>
      <p>
        Программа находит строки и обводит буквы (серым — что получилось). Впишите под каждой строкой, что там написано, буква в букву, — эти строки
        учат почерк так же, как строки, написанные в программе. Строки, которые не текст (поля, рисунки, пятна), снимите галочкой.
      </p>
      <p>Лучше всего — ровный свет, страница целиком в кадре, обычная ручка. Чем больше строк, тем вернее буквы.</p>
    </>
  );
}
