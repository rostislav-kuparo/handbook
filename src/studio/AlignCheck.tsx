import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHandwriting } from '../engine/handwriting';
import { InkPoint, Stroke } from '../model/types';
import { getSetting, setSetting } from '../storage/db';
import { ask, Help } from '../ui/kit';
import { saveFile, safeFilename } from '../util/download';
import { CELL, drawGuides, drawStroke, prepareCanvas, themeColors } from './inkDraw';

/**
 * Checking the automatic cutting of phrases into letters on real writing.
 * The writer copies pangrams (every phrase twice, a few words at a time);
 * the engine cuts all written lines at once — each letter is also compared
 * with the same letter in the other lines — and shows the letters in
 * colours. A click on a letter marks it as cut wrongly. The lines (and the
 * marks) can be saved to a file for the engine's test bench.
 */

const PHRASES = [
  'Съешь же ещё этих мягких французских булок, да выпей же чаю.',
  'Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства.',
  'Чуєш їх, доцю, га? Кумедна ж ти, прощайся без ґольфів!',
  "Жебракують філософи при ґанку церкви в Гадячі, ще й шатро їхнє п'яне знаємо.",
  'The quick brown fox jumps over the lazy dog.',
  'Pack my box with five dozen liquor jugs.',
  'Sphinx of black quartz, judge my vow.',
];
const ROUNDS = 2;
/** Characters per written line, so it fits the sheet. */
const CHUNK = 26;
/** Engine passes: the first knows letters in general, the next ones also the writer's own. */
const PASSES = 5;
const COLORS = ['#2f6fd6', '#d65a3a', '#2f9a5b', '#9a4fd0', '#c58a12', '#1f9aa8'];
const UNSURE = 0.3;
const HEIGHT = 300;
const MIN_HEIGHT = 180;
const LINES_KEY = 'aligncheck.lines';
const STEP_KEY = 'aligncheck.step';

function chunks(phrase: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of phrase.split(/\s+/u).filter(Boolean)) {
    if (cur && [...cur].length + 1 + [...w].length > CHUNK) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

const STEPS = Array.from({ length: ROUNDS }, (_, round) =>
  PHRASES.flatMap((p, phrase) => chunks(p).map((text, k, all) => ({ text, round, phrase, k, of: all.length }))),
).flat();

interface Judged {
  /** The cut that was judged: per stroke, per point, the character index. */
  labels: number[][];
  /** Characters (indices in the text) the writer marked as cut wrongly. */
  wrong: number[];
}

interface SavedLine {
  text: string;
  strokes: Stroke[];
  pointerType: string;
  judged?: Judged;
}

interface AlignedLetter {
  char: string;
  index: number;
  confidence: number;
}

interface AlignedLine {
  letters: AlignedLetter[];
  labels: number[][];
  ok: boolean;
}

// One worker for the cutting, started when first needed.
let alignWorker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: AlignedLine[]) => void; reject: (e: Error) => void }>();

function alignAll(lines: { text: string; strokes: Stroke[] }[]): Promise<AlignedLine[]> {
  if (!alignWorker) {
    alignWorker = new Worker(new URL('./alignWorker.ts', import.meta.url), { type: 'module' });
    alignWorker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: AlignedLine[]; error?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (!w) return;
      if (e.data.ok) w.resolve(e.data.result ?? []);
      else w.reject(new Error(e.data.error));
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    alignWorker!.postMessage({ id, lines, passes: PASSES });
  });
}

/** The letter i is cut the same way in both labelings. */
function sameCut(a: number[][], b: number[][], i: number): boolean {
  if (a.length !== b.length) return false;
  for (let s = 0; s < a.length; s++) {
    if (a[s].length !== b[s].length) return false;
    for (let k = 0; k < a[s].length; k++) if ((a[s][k] === i) !== (b[s][k] === i)) return false;
  }
  return true;
}

export function AlignCheck() {
  const { style } = useHandwriting();
  const [lines, setLines] = useState<(SavedLine | null)[] | null>(null);
  const [step, setStep] = useState(0);
  const [strokeCount, setStrokeCount] = useState(0);
  const [width, setWidth] = useState(800);
  const [results, setResults] = useState<(AlignedLine | null)[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const currentRef = useRef<Stroke | null>(null);
  const startRef = useRef<number | null>(null);
  const pointerTypeRef = useRef('mouse');

  useEffect(() => {
    void Promise.all([getSetting<(SavedLine | null)[]>(LINES_KEY, []), getSetting(STEP_KEY, 0)]).then(([saved, n]) => {
      setLines(saved);
      setStep(Math.min(Math.max(0, n), STEPS.length));
    });
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [lines === null]);

  const done = step >= STEPS.length;
  const cur = STEPS[Math.min(step, STEPS.length - 1)];
  const letters = [...cur.text].filter((c) => !/\s/u.test(c)).length;
  const spaces = cur.text.split(/\s+/u).length - 1;
  const height = Math.round(
    Math.min(HEIGHT, Math.max(MIN_HEIGHT, (width * (CELL.top - CELL.bottom)) / (letters * 400 + spaces * 250 + 300))),
  );
  const scale = height / (CELL.top - CELL.bottom);
  const toPx = useCallback((x: number, y: number) => [x * scale, (CELL.top - y) * scale] as const, [scale]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = prepareCanvas(canvas, width, height);
    const colors = themeColors(canvas);
    drawGuides(ctx, width, height, toPx, colors);
    ctx.fillStyle = colors.ink;
    const simulate = pointerTypeRef.current !== 'pen';
    const all = currentRef.current ? [...strokesRef.current, currentRef.current] : strokesRef.current;
    for (const s of all) drawStroke(ctx, s, toPx, style.weight * scale, simulate, s !== currentRef.current);
  }, [width, height, toPx, style.weight, scale]);
  useEffect(draw, [draw]);

  // A step shows what was written there before, if anything.
  useEffect(() => {
    if (!lines) return;
    const saved = lines[step];
    strokesRef.current = saved ? saved.strokes : [];
    pointerTypeRef.current = saved?.pointerType ?? pointerTypeRef.current;
    currentRef.current = null;
    startRef.current = null;
    setStrokeCount(strokesRef.current.length);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, lines === null]);

  const persist = (next: (SavedLine | null)[]) => {
    setLines(next);
    void setSetting(LINES_KEY, next);
  };
  const go = (n: number) => {
    const next = Math.min(Math.max(0, n), STEPS.length);
    setStep(next);
    void setSetting(STEP_KEY, next);
  };

  // Cutting: all written lines at once; a newer request replaces one still waiting.
  const runningRef = useRef(false);
  const againRef = useRef<(SavedLine | null)[] | null>(null);
  const cut = useCallback(async (all: (SavedLine | null)[]) => {
    if (runningRef.current) {
      againRef.current = all;
      return;
    }
    runningRef.current = true;
    setBusy(true);
    try {
      let todo: (SavedLine | null)[] | null = all;
      while (todo) {
        const present = todo.map((l, i) => ({ l, i })).filter((x): x is { l: SavedLine; i: number } => !!x.l);
        const started = performance.now();
        const got = present.length ? await alignAll(present.map(({ l }) => ({ text: l.text, strokes: l.strokes }))) : [];
        const out: (AlignedLine | null)[] = todo.map(() => null);
        present.forEach(({ i }, k) => (out[i] = got[k] ?? null));
        setResults(out);
        const total = got.reduce((a, r) => a + r.letters.length, 0);
        const unsure = got.reduce((a, r) => a + r.letters.filter((l) => l.confidence < UNSURE).length, 0);
        const failed = got.filter((r) => !r.ok).length;
        setStatus(
          `Разрезано строк: ${present.length}, букв: ${total} за ${((performance.now() - started) / 1000).toFixed(1)} с · неуверенных: ${unsure}` +
            (failed ? ` · не удалось разрезать строк: ${failed}` : ''),
        );
        todo = againRef.current;
        againRef.current = null;
      }
    } catch (err) {
      setStatus(`Ошибка разрезки: ${String(err)}`);
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (lines && lines.some(Boolean) && results.length === 0) void cut(lines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines === null]);

  const next = () => {
    if (!lines) return;
    const all = [...lines];
    while (all.length <= step) all.push(null);
    if (strokesRef.current.length) {
      const old = all[step];
      const same = old && old.strokes === strokesRef.current;
      all[step] = same ? old : { text: cur.text, strokes: strokesRef.current, pointerType: pointerTypeRef.current };
    }
    persist(all);
    go(step + 1);
    void cut(all);
  };

  const undo = () => {
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokeCount(strokesRef.current.length);
    draw();
  };
  const clear = () => {
    strokesRef.current = [];
    currentRef.current = null;
    startRef.current = null;
    setStrokeCount(0);
    draw();
  };

  // Enter — next, Ctrl+Z — undo a stroke.
  const keys = useRef({ next, undo });
  keys.current = { next, undo };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Enter' && !done) {
        e.preventDefault();
        keys.current.next();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        keys.current.undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [done]);

  const point = (e: PointerEvent | React.PointerEvent): InkPoint => {
    const rect = canvasRef.current!.getBoundingClientRect();
    if (startRef.current === null) startRef.current = e.timeStamp;
    return {
      x: (e.clientX - rect.left) / scale,
      y: CELL.top - (e.clientY - rect.top) / scale,
      t: Math.round(e.timeStamp - startRef.current),
      p: e.pointerType === 'pen' ? e.pressure : 0.5,
    };
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      // synthetic or already released pointer
    }
    pointerTypeRef.current = e.pointerType;
    currentRef.current = [point(e)];
    draw();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!currentRef.current) return;
    const native = e.nativeEvent;
    const events = native.getCoalescedEvents ? native.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [native]) currentRef.current.push(point(ev));
    draw();
  };
  const onPointerUp = () => {
    if (!currentRef.current) return;
    strokesRef.current = [...strokesRef.current, currentRef.current];
    currentRef.current = null;
    setStrokeCount(strokesRef.current.length);
    draw();
  };

  /** A click on a letter of a cut line: marks it wrong, or right again. */
  const toggleWrong = (i: number, ci: number) => {
    if (!lines) return;
    const line = lines[i];
    const res = results[i];
    if (!line || !res) return;
    // Marks made on another cut no longer hold.
    const kept = line.judged ? line.judged.wrong.filter((w) => sameCut(line.judged!.labels, res.labels, w)) : [];
    const wrong = kept.includes(ci) ? kept.filter((w) => w !== ci) : [...kept, ci];
    const all = [...lines];
    all[i] = { ...line, judged: { labels: res.labels, wrong } };
    persist(all);
  };

  const exportLines = async () => {
    if (!lines) return;
    const payload = {
      format: 'handbook-written-lines',
      version: 1,
      createdAt: new Date().toISOString(),
      // The cut each line had when saved: the marks of the writer refer to it.
      lines: lines
        .map((l, i) => (l ? { ...l, judged: l.judged ?? (results[i] ? { labels: results[i]!.labels, wrong: [] } : undefined) } : null))
        .filter(Boolean),
    };
    const d = new Date();
    const name = safeFilename(`Строки для разрезки ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`);
    await saveFile(new Blob([JSON.stringify(payload)], { type: 'application/json' }), name);
    setStatus(`Сохранено в файл «${name}»`);
  };

  const restart = async () => {
    if (!(await ask('Начать проверку заново?', 'Написанные строки сотрутся. Если они нужны, сначала сохраните их в файл.', 'Начать заново', { danger: true }))) return;
    persist([]);
    setResults([]);
    setStatus(null);
    go(0);
  };

  const written = useMemo(() => (lines ?? []).filter(Boolean).length, [lines]);
  if (lines === null) return null;

  return (
    <div className="quick-start align-check">
      <header className="quick-head">
        <div className="quick-progress" role="progressbar" aria-valuemin={0} aria-valuemax={STEPS.length} aria-valuenow={step}>
          <div className="progress-fill" style={{ width: `${(step / STEPS.length) * 100}%` }} />
        </div>
        <p className="muted small">
          {done
            ? `Все строки пройдены (написано ${written} из ${STEPS.length}).`
            : `Круг ${cur.round + 1} из ${ROUNDS} · фраза ${cur.phrase + 1} из ${PHRASES.length}, часть ${cur.k + 1} из ${cur.of} · шаг ${step + 1} из ${STEPS.length}`}{' '}
          <Help>
            Пишите как обычно, одной строкой, пером. Каждую фразу нужно написать дважды: программа режет все строки сразу и сравнивает каждую букву с
            той же буквой в других строках. Ниже — результат: соседние буквы разными цветами, оранжевая точка — программа не уверена. Нажмите на
            букву, если она разрезана неправильно (забрала кусок соседки или отдала свой), — нажмите ещё раз, чтобы снять отметку. Почерк при этом
            не меняется: это только проверка.
          </Help>
        </p>
      </header>

      {!done && (
        <>
          <div className="phrase-given" aria-label="Что написать">
            {cur.text}
          </div>
          <div className="phrase-canvas" ref={wrapRef}>
            <canvas
              ref={canvasRef}
              className="capture-canvas"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              aria-label="Лист для строки"
            />
            {strokeCount === 0 && <span className="canvas-hint">Напишите это одной строкой, как обычно пишете</span>}
          </div>
        </>
      )}
      <div className="capture-actions">
        {!done && (
          <>
            <button className="btn primary" onClick={next} disabled={strokeCount === 0}>
              Дальше →
            </button>
            <button className="btn" onClick={undo} disabled={strokeCount === 0}>
              Отменить штрих
            </button>
            <button className="btn ghost" onClick={clear} disabled={strokeCount === 0}>
              Очистить
            </button>
          </>
        )}
        <button className="btn ghost" onClick={() => go(step - 1)} disabled={step === 0}>
          ← Назад
        </button>
        {!done && (
          <button className="btn ghost" onClick={() => go(step + 1)}>
            Пропустить
          </button>
        )}
      </div>

      <section className="align-results">
        <div className="capture-actions">
          <button className="btn" onClick={() => void cut(lines)} disabled={busy || written === 0}>
            {busy ? 'Режу…' : 'Разрезать заново'}
          </button>
          <button className="btn" onClick={() => void exportLines()} disabled={written === 0}>
            Сохранить строки в файл
          </button>
          <button className="btn ghost" onClick={() => void restart()} disabled={written === 0}>
            Начать заново
          </button>
          {status && <span className="muted small">{status}</span>}
        </div>
        {lines
          .map((l, i) => ({ l, i }))
          .filter((x): x is { l: SavedLine; i: number } => !!x.l)
          .reverse()
          .map(({ l, i }) => (
            <CutLine
              key={i}
              line={l}
              result={results[i] ?? null}
              weight={style.weight}
              onToggle={(ci) => toggleWrong(i, ci)}
              onOpen={() => go(i)}
              current={i === step}
            />
          ))}
      </section>
    </div>
  );
}

const ROW_HEIGHT = 130;

/** One written line, cut: letters in alternating colours, unsure ones with a dot, wrong ones crossed. */
function CutLine({
  line,
  result,
  weight,
  onToggle,
  onOpen,
  current,
}: {
  line: SavedLine;
  result: AlignedLine | null;
  weight: number;
  onToggle: (ci: number) => void;
  onOpen: () => void;
  current: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(700);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = line.strokes.flat();
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const top = 1000;
  const bottom = -450;
  const labelRoom = 22;
  const scale = Math.min((ROW_HEIGHT - labelRoom) / (top - bottom), (width - 20) / Math.max(1, maxX - minX));
  const toPx = useCallback(
    (x: number, y: number) => [10 + (x - minX) * scale, labelRoom + (top - y) * scale] as const,
    [minX, scale],
  );

  const wrong = useMemo(() => {
    if (!line.judged || !result) return new Set<number>();
    return new Set(line.judged.wrong.filter((w) => sameCut(line.judged!.labels, result.labels, w)));
  }, [line.judged, result]);

  /** Where each letter's ink lies, in pixels. */
  const boxes = useMemo(() => {
    const out = new Map<number, { x0: number; x1: number; color: string }>();
    if (!result) return out;
    const order = result.letters.map((l) => l.index);
    line.strokes.forEach((s, si) =>
      s.forEach((p, k) => {
        const ci = result.labels[si]?.[k] ?? -1;
        if (ci < 0) return;
        const [x] = toPx(p.x, p.y);
        const b = out.get(ci) ?? { x0: Infinity, x1: -Infinity, color: COLORS[Math.max(0, order.indexOf(ci)) % COLORS.length] };
        b.x0 = Math.min(b.x0, x);
        b.x1 = Math.max(b.x1, x);
        out.set(ci, b);
      }),
    );
    return out;
  }, [result, line.strokes, toPx]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = prepareCanvas(canvas, width, ROW_HEIGHT);
    const colors = themeColors(canvas);
    // Baseline.
    ctx.strokeStyle = colors.guide;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, toPx(0, 0)[1] + 0.5);
    ctx.lineTo(width, toPx(0, 0)[1] + 0.5);
    ctx.stroke();
    const simulate = line.pointerType !== 'pen';
    const size = Math.max(1.2, weight * scale);
    line.strokes.forEach((s, si) => {
      // Runs of points of one letter, drawn in its colour (overlapping by a point so they meet).
      const labels = result?.labels[si];
      let start = 0;
      for (let k = 1; k <= s.length; k++) {
        if (k < s.length && (labels?.[k] ?? -1) === (labels?.[start] ?? -1)) continue;
        const ci = labels?.[start] ?? -1;
        ctx.fillStyle = ci < 0 ? colors.guide : wrong.has(ci) ? '#d0302a' : (boxes.get(ci)?.color ?? colors.ink);
        drawStroke(ctx, s.slice(Math.max(0, start - 1), k + (k < s.length ? 1 : 0)), toPx, size, simulate, true);
        start = k;
      }
    });
    if (!result) return;
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const l of result.letters) {
      const b = boxes.get(l.index);
      if (!b) continue;
      const x = (b.x0 + b.x1) / 2;
      ctx.fillStyle = wrong.has(l.index) ? '#d0302a' : b.color;
      ctx.fillText(l.char, x, 14);
      if (wrong.has(l.index)) {
        ctx.fillRect(x - 6, 17, 12, 2);
      } else if (l.confidence < UNSURE) {
        ctx.fillStyle = '#e08a00';
        ctx.beginPath();
        ctx.arc(x + 8, 6, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.textAlign = 'start';
  }, [width, line, result, boxes, wrong, toPx, scale, weight]);

  const onClick = (e: React.MouseEvent) => {
    if (!result) return;
    const x = e.clientX - canvasRef.current!.getBoundingClientRect().left;
    let best: number | null = null;
    let bestD = Infinity;
    for (const [ci, b] of boxes) {
      const d = x >= b.x0 && x <= b.x1 ? Math.abs(x - (b.x0 + b.x1) / 2) / 1000 : Math.min(Math.abs(x - b.x0), Math.abs(x - b.x1));
      if (d < bestD) {
        bestD = d;
        best = ci;
      }
    }
    if (best !== null && bestD < 20) onToggle(best);
  };

  return (
    <div className={`cut-line ${current ? 'current' : ''}`} ref={wrapRef}>
      <div className="cut-line-head">
        <span className="small">{line.text}</span>
        {!result?.ok && result && <span className="small cut-failed">не разрезана</span>}
        {wrong.size > 0 && <span className="small cut-failed">ошибок: {wrong.size}</span>}
        <button className="btn ghost small" onClick={onOpen} title="Открыть эту строку, чтобы переписать">
          Переписать
        </button>
      </div>
      <canvas ref={canvasRef} onClick={onClick} aria-label={`Разрезка: ${line.text}`} />
    </div>
  );
}
