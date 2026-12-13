import { DEFAULT_DRAW_PEN, DRAW_PEN_RANGES, type DrawPen } from '../editor/page';
import { GRAPHITE } from './render';
import { Choice, Range, Toggle } from '../ui/kit';

/** Colours for drawings; null is «auto»: the text's ink for a pen, graphite for a pencil. */
const COLORS: { name: string; color: string }[] = [
  { name: 'Графит', color: GRAPHITE },
  { name: 'Тёмно-синий', color: '#1f2a6b' },
  { name: 'Чёрный', color: '#1b1c20' },
  { name: 'Красный', color: '#b3261e' },
  { name: 'Зелёный', color: '#2e6b3a' },
];

/** The line sliders: what each does, at its two ends. */
const SLIDERS: { key: keyof typeof DRAW_PEN_RANGES; label: string; hint: string; unit?: string }[] = [
  { key: 'wobble', label: 'Кривизна линий', hint: '0 — как по линейке, 1 — твёрдая рука, больше — совсем от руки' },
  { key: 'weight', label: 'Толщина', hint: 'относительно пера почерка', unit: '×' },
  { key: 'pressure', label: 'Нажим', hint: 'насколько толщина «дышит» вдоль линии: 0 — ровная' },
  { key: 'overshoot', label: 'Заход за концы', hint: '0 — линия ровно до точки, больше — дальше за неё' },
  { key: 'points', label: 'Небрежность точек', hint: '0 — все точки одинаковые и ровные; больше — разный размер, чуть овальные, кружок не всегда замкнут и чуть мимо места. Свои варианты точек рисуются в «Почерке», кнопка ○ под алфавитом' },
  { key: 'joins', label: 'Стыки с точками', hint: '0 — линии ровно до кружка точки; больше — то не доходят, то касаются, то заходят внутрь, у каждого конца по-своему' },
];

interface Props {
  value: DrawPen;
  onChange: (next: DrawPen) => void;
  /** The document's ink: what «auto» means for a pen. */
  textInk: string;
}

/** Pen or pencil, its colour, whether labels stay in the text's pen, and how the lines are drawn. */
export function DrawPenPicker({ value, onChange, textInk }: Props) {
  const pencil = value.tool === 'pencil';
  const known = value.color === null || COLORS.some((c) => c.color === value.color);
  return (
    <div className="draw-pen">
      <Choice
        value={value.tool}
        options={[
          { value: 'pen', label: '✒ Ручка', help: 'ровная линия чернилами' },
          { value: 'pencil', label: '✎ Карандаш', help: 'тонкая серая линия с зерном бумаги' },
        ]}
        onChange={(tool) => onChange({ ...value, tool })}
      />
      <div className="swatches" role="group" aria-label="Цвет линий">
        <button
          className={`swatch auto ${value.color === null ? 'on' : ''}`}
          style={{ ['--sw' as string]: pencil ? GRAPHITE : textInk }}
          title={pencil ? 'Как обычный карандаш (графит)' : 'Как текст'}
          aria-label={pencil ? 'Графит' : 'Как текст'}
          onClick={() => onChange({ ...value, color: null })}
        />
        {COLORS.filter((c) => !(pencil && c.color === GRAPHITE)).map((c) => (
          <button
            key={c.color}
            className={`swatch ${value.color === c.color ? 'on' : ''}`}
            style={{ ['--sw' as string]: c.color }}
            title={c.name}
            aria-label={c.name}
            onClick={() => onChange({ ...value, color: c.color })}
          />
        ))}
        <label className={`swatch custom ${known ? '' : 'on'}`} title="Свой цвет">
          <input type="color" value={value.color ?? (pencil ? GRAPHITE : textInk)} onChange={(e) => onChange({ ...value, color: e.target.value })} />
        </label>
      </div>
      {pencil && (
        <Toggle label="Подписи ручкой, как текст" checked={value.labelsInPen} onChange={(labelsInPen) => onChange({ ...value, labelsInPen })} />
      )}
      {pencil && (
        <Toggle
          label="Дуги циркулем"
          help="Окружности и дуги от 6 мм — ровный радиус и нажим, прокол иглы в центре. На бланке — всегда."
          checked={value.compass}
          onChange={(compass) => onChange({ ...value, compass })}
        />
      )}
      <div className="draw-pen-sliders">
        {SLIDERS.map((s) => {
          const [min, max] = DRAW_PEN_RANGES[s.key];
          return (
            <Range
              key={s.key}
              label={s.label}
              help={s.hint}
              value={value[s.key]}
              min={min}
              max={max}
              step={0.05}
              format={(v) => `${s.unit ?? ''}${v.toFixed(2).replace(/\.?0+$/, '')}`}
              onChange={(v) => onChange({ ...value, [s.key]: v })}
            />
          );
        })}
        {SLIDERS.some((s) => value[s.key] !== DEFAULT_DRAW_PEN[s.key]) && (
          <button
            className="link-btn small"
            onClick={() => onChange({ ...value, wobble: 1, weight: 1, pressure: 1, overshoot: 1, points: 1, joins: 1 })}
            title="Кривизна, толщина, нажим, заход, точки и стыки — как обычно"
          >
            Сбросить линии и точки
          </button>
        )}
      </div>
    </div>
  );
}
