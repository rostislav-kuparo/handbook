// The commands of the drawing being edited: a glass panel beside the sheet.
// The drawing redraws as you type; mistakes are listed under the text.
import { IconHelp } from '../ui/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { COMMANDS, GROUPS } from '../sketch/commands';
import { sketchErrors } from '../sketch/render';
import { showHelp } from '../ui/overlay';
import { closeSketch, penOf, setSketchCode, setSketchPen, useSketchEditing } from './sketch';
import { DEFAULT_DRAW_PEN, type DrawPen } from '../sketch/env';

const EXAMPLE = 'A = (0, 0)\nB = (6, 0)\nC = (2, 4)\nPolygon(A, B, C)\nM = Midpoint(A, B)\nSegment(C, M)';

export function SketchPanel() {
  const editing = useSketchEditing();
  const start = (editing && (editing.view.state.doc.nodeAt(editing.pos)?.attrs.code as string)) ?? '';
  const [code, setCode] = useState(start);
  const area = useRef<HTMLTextAreaElement>(null);
  const [errors, setErrors] = useState<{ line: number; message: string }[]>([]);

  useEffect(() => {
    area.current?.focus();
    area.current?.setSelectionRange(code.length, code.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The drawing follows at once; mistakes after a pause (no red while a word is half-typed).
  useEffect(() => {
    setSketchCode(code);
    const t = setTimeout(() => setErrors(code.trim() ? sketchErrors(code) : []), 600);
    return () => clearTimeout(t);
  }, [code]);

  // A click on the task while the commands are open: that point, in the drawing's units.
  useEffect(() => {
    const onPick = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      const el = area.current;
      if (!el) return;
      const r = (v: number) => String(Math.round(v * 10) / 10);
      const o = /(?:OnBlank|НаБланке)\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)(?:\s*,\s*([\d.]+))?/.exec(el.value);
      let text: string;
      let next: string;
      if (!o) {
        // No place on the task yet: the click sets it.
        text = `OnBlank(${r(x)}, ${r(y)})\n`;
        next = text + el.value;
        setCode(next);
      } else {
        const unit = Number(o[3] ?? 1) || 1;
        text = `(${r((x - Number(o[1])) / unit)}, ${r((Number(o[2]) - y) / unit)})`;
        const a = el.selectionStart;
        next = el.value.slice(0, a) + text + el.value.slice(el.selectionEnd);
        setCode(next);
        requestAnimationFrame(() => el.setSelectionRange(a + text.length, a + text.length));
      }
      el.focus();
    };
    window.addEventListener('hb-pick', onPick);
    return () => window.removeEventListener('hb-pick', onPick);
  }, []);

  const lines = useMemo(() => code.split('\n').length, [code]);

  return (
    <aside className="sketch-panel glass" aria-label="Команды чертежа">
      <header>
        <h2>Чертёж</h2>
        <button className="icon-btn" onClick={() => showHelp('Команды чертежа', <Commands />)} aria-label="Какие бывают команды">
          <IconHelp />
        </button>
      </header>
      <textarea
        ref={area}
        value={code}
        spellCheck={false}
        placeholder={EXAMPLE}
        rows={Math.min(18, Math.max(6, lines + 1))}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            e.stopPropagation();
            closeSketch();
          }
        }}
      />
      {errors.length > 0 && (
        <ul className="sketch-errors">
          {errors.slice(0, 4).map((er, i) => (
            <li key={i}>
              <b>строка {er.line + 1}</b> {er.message}
            </li>
          ))}
        </ul>
      )}
      <PenFold />
      <footer>
        {!code.trim() && (
          <button className="btn" onClick={() => setCode(EXAMPLE)}>
            Пример
          </button>
        )}
        <button className="btn primary" onClick={closeSketch}>
          Готово <kbd>Esc</kbd>
        </button>
      </footer>
    </aside>
  );
}

/** The drawing's pen, folded away: the program draws well by itself. */
function PenFold() {
  const editing = useSketchEditing();
  const node = editing ? editing.view.state.doc.nodeAt(editing.pos) : null;
  const own = (node?.attrs.pen as Partial<DrawPen> | null) ?? null;
  const pen = penOf({ pen: own });
  const [open, setOpen] = useState(!!own);
  const [, redraw] = useState(0);
  const set = (p: Partial<DrawPen>) => {
    const next: Partial<DrawPen> = { ...(own ?? {}), ...p };
    // Back to the defaults: no pen of its own.
    const same = (Object.keys(next) as (keyof DrawPen)[]).every((k) => next[k] === DEFAULT_DRAW_PEN[k]);
    setSketchPen(same ? null : next);
    redraw((n) => n + 1);
  };
  const chips = <K extends keyof DrawPen>(key: K, opts: [DrawPen[K], string][]) => (
    <div className="choice" role="group">
      {opts.map(([v, name]) => (
        <button key={String(v)} className="chip" aria-pressed={pen[key] === v} onClick={() => set({ [key]: v } as Partial<DrawPen>)}>
          {name}
        </button>
      ))}
    </div>
  );
  return (
    <section className="pen-fold">
      <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        Перо{own ? ' · своё' : ''}
      </button>
      {open && (
        <div className="manual">
          {chips('tool', [
            ['pen', 'Ручка'],
            ['pencil', 'Карандаш'],
          ])}
          {chips('weight', [
            [0.7, 'Тоньше'],
            [1, 'Обычно'],
            [1.4, 'Жирнее'],
          ])}
          {chips('wobble', [
            [0.5, 'Ровнее'],
            [1, 'Обычно'],
            [1.6, 'Небрежнее'],
          ])}
          <div className="choice" role="group">
            {pen.tool === 'pencil' && (
              <button className="chip" aria-pressed={pen.labelsInPen} onClick={() => set({ labelsInPen: !pen.labelsInPen })}>
                Подписи ручкой
              </button>
            )}
            <button className="chip" aria-pressed={pen.compass} onClick={() => set({ compass: !pen.compass })}>
              Окружности циркулем
            </button>
            {own && (
              <button className="link" onClick={() => (setSketchPen(null), redraw((n) => n + 1))}>
                как решит программа
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function Commands() {
  return (
    <div className="sketch-help">
      <p>
        По одной команде на строку, как в GeoGebra; русские и английские названия равноправны. Как это выглядит — рука, нажим, где встанут подписи — решает
        программа.
      </p>
      <p>
        «Перо» под командами — если хочется иначе: ручка или карандаш (карандашом подписи можно оставить ручкой), тоньше или жирнее, ровнее или небрежнее,
        окружности циркулем (с точкой иглы) или от руки. «Как решит программа» — вернуть.
      </p>
      {GROUPS.map((g) => (
        <section key={g.id}>
          <h3>{g.name}</h3>
          <dl>
            {COMMANDS.filter((c) => c.group === g.id).map((c) => (
              <div key={c.names[1]}>
                <dt>
                  {c.forms.map((f) => f.replace('@', c.names[0])).join(' · ')}
                  <span>{c.names[1]}</span>
                </dt>
                <dd>{c.doc}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
