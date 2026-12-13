import { useState } from 'react';
import { updateStyle, useHandwriting } from '../engine/handwriting';
import { Choice, Range, Toggle, Toggles } from '../ui/kit';
import { Check, Slider, type SliderDef } from '../ui/StyleControls';
import { saveWear, useWear } from '../wear/settings';
import type { LayerShow, PrinterKind, WearSettings } from '../wear/wear';

/** The stages of a rendered sheet that can be left out (and are left out of the files too). */
const SHOWN: { key: keyof LayerShow; label: string; help: string }[] = [
  { key: 'print', label: 'Печать бланка', help: 'напечатанный бланк под текстом' },
  { key: 'drawings', label: 'Чертежи', help: 'линии чертежей и графиков' },
  { key: 'text', label: 'Текст', help: 'буквы, надписи, подписи' },
  { key: 'wear', label: 'Следы', help: 'потёртости, ластик, проколы циркуля' },
  { key: 'folds', label: 'Складки', help: 'складки бумаги' },
];

const LINES: SliderDef[] = [
  { key: 'lineJitter', label: 'Неровность строк', min: 0, max: 1, step: 0.05, hint: 'случайное расстояние между строками: 0 — ровно по линейке' },
  { key: 'sag', label: 'Просадка', min: 0, max: 1, step: 0.05, hint: 'строка уходит вниз, слова и буквы проседают ниже линии' },
];

const SPACING: SliderDef[] = [
  { key: 'letterSpacing', label: 'Между буквами', min: 0, max: 160, step: 1, hint: 'для несоединённых букв' },
  { key: 'wordSpacing', label: 'Между словами', min: 120, max: 700, step: 10, hint: 'ширина пробела' },
];

type Part = 'lines' | 'text' | 'wear';

/** The traces' sliders: what each does. */
const WEAR_SLIDERS: { key: 'smudge' | 'size' | 'erasers' | 'depth' | 'folds'; label: string; min: number; max: number; step: number; hint: string }[] = [
  { key: 'smudge', label: 'Потёртости', min: 0, max: 2, step: 0.1, hint: 'графит, размазанный рукой у линий и букв, и крошки грифеля: 0 — нет, 1 — обычно, 2 — грязная работа' },
  { key: 'size', label: 'Размер пятен', min: 0.5, max: 2, step: 0.1, hint: 'насколько велики пятна от руки' },
  { key: 'erasers', label: 'Следы ластика', min: 0, max: 3, step: 1, hint: 'сколько стёртых линий на листе: бледный след линии и серое пятно ластика вокруг' },
  { key: 'depth', label: 'Глубина проколов', min: 0.5, max: 2, step: 0.1, hint: 'насколько глубоко вдавлена бумага у прокола иглы циркуля' },
  { key: 'folds', label: 'Складки', min: 0, max: 2, step: 0.1, hint: 'мягкие складки там, где лист тянули рукой: 0 — ровный лист, 2 — мятый' },
];

/** Traces of work on the rendered sheets: shown here, printed and in every export while on. */
function WearPart() {
  const wear = useWear();
  const set = (patch: Partial<WearSettings>) => void saveWear({ ...wear, ...patch });
  return (
    <section>
      <Toggles
        label="Показывать на листе"
        help="Что видно на отрендеренном листе — и что попадёт в печать и файлы."
        items={SHOWN}
        value={wear.show}
        onChange={(key, on) => set({ show: { ...wear.show, [key]: on } })}
      />
      <Choice
        label="Принтер бланка"
        help="Каким принтером напечатан бланк: на экране, в файлах и на снимке «На столе»."
        value={wear.printer}
        options={[
          { value: 'new', label: 'Новый' },
          { value: 'usual', label: 'Обычный' },
          { value: 'tired', label: 'Уставший' },
        ]}
        onChange={(printer: PrinterKind) => set({ printer })}
      />
      <Toggle
        label="Следы работы"
        help="Потёртости карандаша, ластик, проколы циркуля. Видно после «Отрендерить»; пока включено — и при печати, в PDF, PNG, SVG и «На столе»."
        checked={wear.on}
        onChange={(on) => set({ on })}
      />
      {wear.on && (
        <>
          {WEAR_SLIDERS.map((s) => (
            <Range key={s.key} label={s.label} help={s.hint} value={wear[s.key]} min={s.min} max={s.max} step={s.step} onChange={(v) => set({ [s.key]: v })} />
          ))}
          <Choice
            label="Рука"
            help="Куда рука смазывает графит: у правши — вправо и вниз от линий."
            value={wear.hand}
            options={[
              { value: 'right', label: 'Правая' },
              { value: 'left', label: 'Левая' },
            ]}
            onChange={(hand) => set({ hand })}
          />
          <Toggle label="Острые заломы" help="Кроме мягких складок изредка — острый залом." checked={wear.sharp} onChange={(sharp) => set({ sharp })} />
          <Toggle label="Проколы иглы циркуля" help="В центрах окружностей и дуг, начерченных циркулем." checked={wear.holes} onChange={(holes) => set({ holes })} />
          <div className="button-pair">
            <button className="btn big" onClick={() => set({ seed: wear.seed + 1 })}>
              ↺ Другие следы
            </button>
            <button className="btn big" onClick={() => set({ printerSeed: wear.printerSeed + 1 })}>
              ↺ Другой принтер
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * How the letters are put into text: lines, spacing, joins, pairs. Changes
 * both the editor and the rendered view; the shape of the letters themselves
 * is set in the handwriting studio.
 */
export function RenderSettings() {
  const { style } = useHandwriting();
  const [part, setPart] = useState<Part>('lines');
  return (
    <>
      <div className="pill" role="tablist" aria-label="Настройки рендера">
        <button role="tab" aria-selected={part === 'lines'} className={part === 'lines' ? 'on' : ''} onClick={() => setPart('lines')}>
          Строки
        </button>
        <button role="tab" aria-selected={part === 'text'} className={part === 'text' ? 'on' : ''} onClick={() => setPart('text')}>
          Текст
        </button>
        <button role="tab" aria-selected={part === 'wear'} className={part === 'wear' ? 'on' : ''} onClick={() => setPart('wear')}>
          Следы
        </button>
      </div>
      <div key={part} className="fade-in">
      {part === 'wear' ? (
        <WearPart />
      ) : part === 'lines' ? (
        <section>
          {LINES.map((s) => (
            <Slider key={s.key} s={s} style={style} />
          ))}
        </section>
      ) : (
        <section>
          {SPACING.map((s) => (
            <Slider key={s.key} s={s} style={style} />
          ))}
          <Choice
            label="Вариантов каждой буквы"
            help="Сколько разных вариантов каждой буквы чередуется в тексте."
            small
            value={style.variants}
            options={[1, 3, 5, 7, 11, 13].map((n) => ({ value: n, label: n }))}
            onChange={(variants) => updateStyle({ variants })}
          />
          <Check k="connect" label="Слитное письмо" help="Соединять буквы по точкам входа и выхода." style={style} />
          <Check
            k="bridge"
            label="Связки живым штрихом"
            help="В рендере буквы не гнутся: связка идёт от выхода буквы к началу следующей, даже если та написана без входа."
            style={style}
          />
          <Check k="kerning" label="Оптический кернинг" help="Г, Т, У, точки и запятые встают ближе к соседям." style={style} />
          <Check k="pairs" label="Записанные пары букв" help="Где есть записанная пара (ст, но…), она пишется целиком." style={style} />
          <button className="btn big wide" onClick={() => updateStyle({ seed: style.seed + 1 })}>
            ↺ Перемешать варианты букв
          </button>
        </section>
      )}
      </div>
    </>
  );
}
