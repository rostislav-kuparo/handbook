import { useEffect, useMemo, useState } from 'react';
import { useHandwriting } from '../engine/handwriting';
import { CHAR_GROUPS } from '../model/alphabet';
import { getSetting, setSetting } from '../storage/db';
import { PhraseStudio } from './PhraseStudio';

/**
 * The quick start: a few short lines that together hold every letter, cut
 * into pieces that fit on the sheet. The Russian, Ukrainian and Latin lines
 * are pangrams, so the disputed look-alikes (т/m, и/u, п/n, д/g, ь/b) are
 * each written in both alphabets and never merged by guess. Capitals are
 * written apart: their form can't be guessed from the small letters.
 */
const LINES: { title: string; pieces: string[] }[] = [
  { title: 'Русские строчные', pieces: ['съешь же', 'ещё этих', 'мягких', 'французских', 'булок да', 'выпей чаю'] },
  { title: 'Українські', pieces: ['чуєш їх', 'доцю га', 'кумедна ж', 'ти прощайся', 'без ґольфів'] },
  { title: 'Latin', pieces: ['the quick', 'brown fox', 'jumps over', 'the lazy dog'] },
  // Й Ё are built from И Е; Ъ Ы Ь start no word.
  {
    title: 'Заглавные',
    pieces: ['А Б В Г Д Е Ж', 'З И К Л М Н О', 'П Р С Т У Ф Х', 'Ц Ч Ш Щ Э Ю Я', 'Ґ Є І Ї', 'D F G J L N Q', 'R S U V W Y Z'],
  },
  { title: 'Цифры', pieces: ['0 1 2 3 4', '5 6 7 8 9'] },
];

const STEPS = LINES.flatMap((line, l) => line.pieces.map((text, k) => ({ text, line: l, k })));

/** Letters and digits the summary checks: the alphabets' shelves plus whatever the test asks for. */
const CHECKED = [
  ...new Set([
    ...CHAR_GROUPS.filter((g) => ['cyr-lower', 'ukr-lower', 'cyr-upper', 'ukr-upper', 'lat-lower', 'lat-upper', 'digits'].includes(g.id)).flatMap((g) => g.chars),
    ...STEPS.flatMap((s) => [...s.text].filter((c) => c.trim() !== '')),
  ]),
];

export function QuickStart({ onOpen }: { onOpen: (ch: string) => void }) {
  const { byChar, derived } = useHandwriting();
  /** Current step; STEPS.length = the summary. */
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    void getSetting('quickstart.step', 0).then((n) => setStep(Math.min(Math.max(0, n), STEPS.length)));
  }, []);
  const go = (n: number) => {
    const next = Math.min(Math.max(0, n), STEPS.length);
    setStep(next);
    void setSetting('quickstart.step', next);
  };

  const summary = useMemo(() => {
    const written = CHECKED.filter((c) => byChar.has(c));
    const auto = CHECKED.filter((c) => !byChar.has(c) && derived.has(c));
    const missing = CHECKED.filter((c) => !byChar.has(c) && !derived.has(c));
    return { written, auto, missing };
  }, [byChar, derived]);

  if (step === null) return null;
  const done = step >= STEPS.length;
  const cur = STEPS[Math.min(step, STEPS.length - 1)];

  return (
    <div className="quick-start">
      <header className="quick-head">
        <div className="quick-lines" role="list" aria-label="Строки теста">
          {LINES.map((line, l) => {
            const first = STEPS.findIndex((s) => s.line === l);
            // Ticked once every sign of the line is written, however it got there.
            const written = line.pieces.every((t) => [...t].every((c) => c.trim() === '' || byChar.has(c)));
            const state = !done && l === cur.line ? 'on' : written ? 'done' : '';
            return (
              <button
                key={line.title}
                role="listitem"
                className={`quick-line ${state}`}
                onClick={() => go(first)}
                title={`${line.pieces.join(' ')}${written ? ' — всё написано' : ''}`}
              >
                {line.title}
              </button>
            );
          })}
          <button className={`quick-line ${done ? 'on' : ''}`} onClick={() => go(STEPS.length)}>
            Итог
          </button>
        </div>
        <div className="quick-progress" role="progressbar" aria-valuemin={0} aria-valuemax={STEPS.length} aria-valuenow={step}>
          <div className="progress-fill" style={{ width: `${(step / STEPS.length) * 100}%` }} />
        </div>
        {!done && (
          <p className="muted small">
            {LINES[cur.line].title}, часть {cur.k + 1} из {LINES[cur.line].pieces.length} · шаг {step + 1} из {STEPS.length}. Пишите как обычно — программа
            сама поставит границы между буквами, вам остаётся проверить их.
          </p>
        )}
      </header>

      {done ? (
        <section className="quick-summary">
          <p>
            Написано своей рукой: <b>{summary.written.length}</b> · собрано автоматически: <b>{summary.auto.length}</b> · пока нет:{' '}
            <b>{summary.missing.length}</b>
          </p>
          {summary.auto.length > 0 && (
            <>
              <h3>Собраны автоматически — проверьте</h3>
              <p className="muted small">Нажмите на знак, чтобы посмотреть его и, если вышел непохоже, написать свой.</p>
              <div className="char-grid">
                {summary.auto.map((c) => (
                  <button key={c} className="char-cell auto" onClick={() => onOpen(c)} title={`${c}: из «${derived.get(c)}»`}>
                    <span>{c}</span>
                    <small className="auto-mark">{derived.get(c) === 'перо' ? 'перо' : `из ${derived.get(c)}`}</small>
                  </button>
                ))}
              </div>
            </>
          )}
          {summary.missing.length > 0 && (
            <>
              <h3>Ещё нет</h3>
              <div className="char-grid">
                {summary.missing.map((c) => (
                  <button key={c} className="char-cell none" onClick={() => onOpen(c)}>
                    <span>{c}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="capture-actions">
            <button className="btn" onClick={() => go(0)}>
              Пройти заново
            </button>
          </div>
        </section>
      ) : (
        <PhraseStudio
          fixed={cur.text}
          onDone={() => go(step + 1)}
          actions={
            <>
              <button className="btn ghost" onClick={() => go(step - 1)} disabled={step === 0}>
                ← Назад
              </button>
              <button className="btn ghost" onClick={() => go(step + 1)} title="Эти знаки уже написаны или не нужны">
                Пропустить
              </button>
            </>
          }
        />
      )}
    </div>
  );
}
