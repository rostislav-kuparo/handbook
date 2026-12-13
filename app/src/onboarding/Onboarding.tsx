// First start: a few lines in your hand, and the program writes like you.
// Also «Почерк → дописать»: a few more lines for the weakest letters.
import { useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../engine/client';
import { fallbackWidths } from '../hand/fallback';
import { inkSvg, LINE_UNITS } from '../hand/inkSvg';
import { detectLangs, LANG_NAMES, linesWord, PREVIEW, stepsFor, type Lang, type Step } from '../hand/phrases';
import { addLines, getHand, importSamples, useHand } from '../hand/store';
import type { WrittenLine } from '../hand/types';
import { platform } from '../platform';
import { decide, showHelp } from '../ui/overlay';
import { readHandFile } from '../workspace/importing';
import { WriteStrip, type StripHandle } from './WriteStrip';
import { photoHand } from './PhotoHand';

type Phase = 'intro' | 'write' | 'learn' | 'result';
const PROGRESS = 'onboarding.json';

interface Props {
  /** Steps to write instead of the full set (adding to an existing hand). */
  more?: Step[];
  onDone: () => void;
  onCancel?: () => void;
}

export function Onboarding({ more, onDone, onCancel }: Props) {
  const [phase, setPhase] = useState<Phase>(more ? 'write' : 'intro');
  const [langs, setLangs] = useState<Lang[]>(detectLangs);
  const steps = useMemo(() => more ?? stepsFor(langs), [more, langs]);
  const [step, setStep] = useState(0);
  const [lines, setLines] = useState<WrittenLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const hand = useHand();

  // A first start left half-way goes on where it stopped.
  useEffect(() => {
    if (more) return;
    void platform.store.read(PROGRESS).then((t) => {
      if (!t) return;
      try {
        const p = JSON.parse(t) as { langs: Lang[]; lines: WrittenLine[] };
        if (!p.lines?.length) return;
        setLangs(p.langs);
        setLines(p.lines);
        setStep(p.lines.length);
        // Everything was written, the learning was cut short (the program closed): learn now.
        if (p.lines.length >= stepsFor(p.langs).length) void learn(p.lines);
        else setPhase('write');
      } catch {
        /* a broken progress file: start afresh */
      }
    });
  }, [more]);

  const learn = async (all: WrittenLine[]) => {
    setPhase('learn');
    setError(null);
    try {
      await addLines(all);
      if (!more) await platform.store.write(PROGRESS, '{}');
      if (getHand().error) throw new Error(getHand().error!);
      setPhase('result');
    } catch (err) {
      setError(String(err));
      setPhase('write');
    }
  };

  const written = (line: WrittenLine) => {
    const all = [...lines, line];
    setLines(all);
    if (!more) void platform.store.write(PROGRESS, JSON.stringify({ langs, lines: all }));
    if (step + 1 >= steps.length) void learn(all);
    else setStep(step + 1);
  };

  const back = () => {
    if (step === 0) return more ? onCancel?.() : setPhase('intro');
    setLines(lines.slice(0, -1));
    setStep(step - 1);
  };

  const skipRest = () => {
    // From the capitals on, the rest is optional.
    if (lines.length > 0) void learn(lines);
  };

  const fromCopy = async () => {
    const f = await platform.dialog.open([{ name: 'Почерк Handbook', extensions: ['json'] }]);
    if (!f) return;
    try {
      const samples = readHandFile(f.text);
      await importSamples(samples);
      decide(`Почерк из копии: ${samples.length} букв`);
      setPhase('result');
    } catch (err) {
      decide(String(err instanceof Error ? err.message : err), { error: true });
    }
  };

  if (phase === 'intro')
    return (
      <div className="onb">
        <div className="onb-col fade">
          <h1 className="wordmark">
            Handbook<span className="dot" />
          </h1>
          <p className="lead">Напишите от руки несколько строк — дальше программа пишет вашим почерком.</p>
          <div className="row" role="group" aria-label="Языки">
            {(Object.keys(LANG_NAMES) as Lang[]).map((l) => (
              <button
                key={l}
                className="chip"
                aria-pressed={langs.includes(l)}
                onClick={() => setLangs((cur) => (cur.includes(l) ? (cur.length > 1 ? cur.filter((x) => x !== l) : cur) : [...cur, l]))}
              >
                {LANG_NAMES[l]}
              </button>
            ))}
          </div>
          <div className="spread">
            <button className="btn primary" style={{ minWidth: 220 }} onClick={() => setPhase('write')} autoFocus>
              Начать · {linesWord(stepsFor(langs).length)}
            </button>
            <div className="row">
              <button className="link" onClick={fromCopy}>
                есть копия почерка
              </button>
              <button className="link" onClick={() => void photoHand(() => setPhase('result'))}>
                есть фото исписанной страницы
              </button>
              <button className="link" onClick={() => showHelp('Как это работает', <IntroHelp />)}>
                ?
              </button>
            </div>
          </div>
        </div>
      </div>
    );

  if (phase === 'learn')
    return (
      <div className="onb">
        <div className="onb-col fade">
          <p className="phrase thinking">Учу ваш почерк…</p>
          <p className="hint">
            {hand.cutting ? 'режу строки на буквы' : hand.building ? 'собираю буквы' : 'почти готово'} · {linesWord(lines.length)}
          </p>
        </div>
      </div>
    );

  if (phase === 'result') return <Result langs={langs} onDone={onDone} />;

  const s = steps[Math.min(step, steps.length - 1)];
  return (
    <div className="onb">
      <div className="onb-col">
        <div className="progress" aria-label={`Строка ${step + 1} из ${steps.length}`}>
          <i style={{ width: `${(step / steps.length) * 100}%` }} />
        </div>
        <Writer key={step} step={s} index={step} total={steps.length} onWritten={written} onBack={back} onSkip={!more && s.kind !== 'pangram' ? skipRest : undefined} />
        {error && <p className="hint" style={{ color: 'var(--danger)' }}>{error}</p>}
      </div>
    </div>
  );
}

function Writer({
  step,
  index,
  total,
  onWritten,
  onBack,
  onSkip,
}: {
  step: Step;
  index: number;
  total: number;
  onWritten: (l: WrittenLine) => void;
  onBack: () => void;
  onSkip?: () => void;
}) {
  const strip = useRef<StripHandle>(null);
  const [count, setCount] = useState(0);
  const [mouseHint, setMouseHint] = useState(false);

  const next = () => {
    const { strokes, pointerType } = strip.current!.take();
    if (strokes.length === 0) return;
    onWritten({ text: step.text, strokes, pointerType, lang: step.lang, at: Date.now() });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        next();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        strip.current?.undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="fade" style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div className="spread">
        <span className="mono">
          {index + 1} / {total}
          {step.kind === 'capitals' ? ' · заглавные' : step.kind === 'numbers' ? ' · цифры' : ''}
        </span>
        {onSkip && (
          <button className="link" onClick={onSkip}>
            хватит, дальше
          </button>
        )}
      </div>
      <p className="phrase">{step.text}</p>
      <WriteStrip
        ref={strip}
        text={step.text}
        onCount={setCount}
        onPointerType={(t) => t === 'mouse' && index === 0 && setMouseHint(true)}
      />
      <div className="spread">
        <div className="row">
          <button className="btn ghost" onClick={onBack}>
            ←
          </button>
          <button className="btn ghost" style={{ opacity: count ? 1 : 0 }} onClick={() => strip.current?.clear()}>
            Стереть
          </button>
        </div>
        <span className="hint" style={{ opacity: mouseHint ? 1 : 0, transition: 'opacity var(--t3)' }}>
          пером или пальцем почерк выйдет точнее
        </span>
        <button className="btn primary round" disabled={count === 0} onClick={next} aria-label="Дальше (Enter)">
          →
        </button>
      </div>
    </div>
  );
}

function Result({ langs, onDone }: { langs: Lang[]; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const hand = useHand();

  useEffect(() => {
    const el = box.current;
    if (!el || hand.fontVersion === 0) return;
    const fs = 26;
    const units = (el.clientWidth / fs) * 1000;
    const text = PREVIEW[langs[0] ?? 'ru'];
    void engine
      .renderParagraph(text, units, LINE_UNITS, 7, fallbackWidths(text, (c) => hand.written.has(c)), {})
      .then((r) => setSvg(inkSvg(r, units)))
      .catch((err) => decide(String(err), { error: true }));
  }, [hand.fontVersion, hand.written, langs]);

  return (
    <div className="onb">
      <div className="onb-col fade">
        <p className="phrase">Вот как вы пишете</p>
        <div className="sample-sheet" style={{ fontSize: 26 }}>
          <div ref={box} style={{ minHeight: 3 * 1.6 * 26 }}>
            {svg ? <div className="fade" dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="hint thinking">пишу…</p>}
          </div>
        </div>
        <div className="spread">
          <span className="mono">
            {hand.written.size} знаков · {hand.cut.length + hand.imported.length} букв
          </span>
          <button className="btn primary" onClick={onDone} autoFocus>
            Готово →
          </button>
        </div>
      </div>
    </div>
  );
}

function IntroHelp() {
  return (
    <>
      <p>
        Вы пишете короткие фразы, в которых есть все буквы, — каждую дважды, потом строку с заглавными и строку с цифрами.
        Программа сама разрежет строки на буквы и найдёт, как вы их соединяете.
      </p>
      <p>
        Пишите как обычно, в одну строку, не стараясь. Пером или пальцем выходит точнее, чем мышью. <kbd>Enter</kbd> — дальше,{' '}
        <kbd>Ctrl</kbd>+<kbd>Z</kbd> — убрать штрих.
      </p>
      <p>«Есть копия почерка» — файл из прежней версии Handbook («Сохранить почерк» или «Резервная копия всего»): буквы из него переносятся сразу.</p>
      <p>Языки выбраны по Windows; нажмите, чтобы добавить или убрать.</p>
    </>
  );
}
