import { updateStyle } from '../engine/handwriting';
import { Style } from '../model/types';
import { Range, Toggle } from './kit';

export interface SliderDef {
  key: keyof Style;
  label: string;
  min: number;
  max: number;
  step: number;
  hint: string;
}

/** A style slider: its name, «?» with what it does, the value and the range; saves on every move. */
export function Slider({ s, style }: { s: SliderDef; style: Style }) {
  return (
    <Range
      label={s.label}
      help={s.hint}
      value={Number(style[s.key])}
      min={s.min}
      max={s.max}
      step={s.step}
      onChange={(v) => updateStyle({ [s.key]: v } as Partial<Style>)}
    />
  );
}

/** A style switch: one big button, lit while on. */
export function Check({ k, label, help, style }: { k: keyof Style; label: string; help?: string; style: Style }) {
  return <Toggle label={label} help={help} checked={Boolean(style[k])} onChange={(on) => updateStyle({ [k]: on } as Partial<Style>)} />;
}
