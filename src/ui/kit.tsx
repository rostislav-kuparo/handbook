import type React from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/*
 * The app's own parts for settings and windows, one look everywhere:
 *  - Help: a «?» that opens the explanation (descriptions are never printed in the windows);
 *  - Choice / Toggle / Toggles: big buttons instead of lists, radio buttons and ticks;
 *  - Field: a setting's name, its «?» and its value over the control (sliders);
 *  - Modal: a centered window with a title row, a body and buttons of equal width;
 *  - tell / ask / choose: the app's messages and questions instead of the browser's grey boxes.
 */

/* ---------- «?» ---------- */

/** How long things take to fade out (the CSS fades them in at the same pace). */
const FADE_MS = 140;

/** A small «?»: a click shows the explanation next to it; a click elsewhere or Esc hides it. */
export function Help({ children, label = 'Подробнее' }: { children: ReactNode; label?: string }) {
  const [open, setShown] = useState(false);
  // Closing fades the card out first.
  const [leaving, setLeaving] = useState(false);
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    const v = typeof next === 'function' ? next(open) : next;
    if (v) {
      setLeaving(false);
      setShown(true);
    } else if (open) {
      setLeaving(true);
      window.setTimeout(() => {
        setLeaving(false);
        setShown(false);
      }, FADE_MS);
    }
  };
  const btn = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => {
      const r = btn.current!.getBoundingClientRect();
      const w = card.current?.offsetWidth ?? 280;
      const h = card.current?.offsetHeight ?? 80;
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
      const up = r.bottom + 8 + h > window.innerHeight - 8 && r.top - 8 - h > 8;
      setAt({ left, top: up ? r.top - 8 - h : r.bottom + 8, up });
    };
    place();
    // Once more after the card has its size.
    const raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (btn.current?.contains(t) || card.current?.contains(t)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const scrolled = (e: Event) => {
      if (card.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', scrolled);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', scrolled);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`help-q${open ? ' on' : ''}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          // A «?» inside a <label> or a button must not also switch the setting.
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        ?
      </button>
      {open &&
        createPortal(
          <div
            ref={card}
            id={id}
            role="tooltip"
            className={`help-card${at?.up ? ' up' : ''}${leaving ? ' leaving' : ''}`}
            style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

/** A heading for a group of settings, with its «?». */
export function GroupTitle({ children, help }: { children: ReactNode; help?: ReactNode }) {
  return (
    <div className="group-title">
      <span>{children}</span>
      {help && <Help>{help}</Help>}
    </div>
  );
}

/* ---------- big buttons ---------- */

export interface ChoiceOption<T extends string | number> {
  value: T;
  label: ReactNode;
  /** Said by the group's «?», under this option's name. */
  help?: ReactNode;
  disabled?: boolean;
}

/**
 * One of several, as a row of big buttons of equal width (instead of a list or
 * radio buttons). The options' explanations go together into the label's «?».
 */
export function Choice<T extends string | number>({
  label,
  help,
  value,
  options,
  onChange,
  small,
}: {
  label?: ReactNode;
  help?: ReactNode;
  value: T;
  options: ChoiceOption<T>[];
  onChange: (value: T) => void;
  small?: boolean;
}) {
  const explained = options.filter((o) => o.help);
  const helpText =
    help || explained.length ? (
      <>
        {help && <p>{help}</p>}
        {explained.length > 0 && (
          <dl>
            {explained.map((o) => (
              <div key={String(o.value)}>
                <dt>{o.label}</dt>
                <dd>{o.help}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    ) : null;
  return (
    <div className="field">
      {label && (
        <div className="field-head">
          <span className="field-name">{label}</span>
          {helpText && <Help>{helpText}</Help>}
        </div>
      )}
      <div className={`choice${small ? ' small' : ''}`} role="radiogroup" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={o.value === value ? 'on' : ''}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {!label && helpText && <div className="field-foot"><Help>{helpText}</Help></div>}
    </div>
  );
}

/** On / off as one big button: lit while on (instead of a tick). */
export function Toggle({
  label,
  help,
  checked,
  onChange,
  disabled,
}: {
  label: ReactNode;
  help?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const flip = () => !disabled && onChange(!checked);
  // The whole box switches; its «?» sits by the name, as on the sliders.
  return (
    <div className="toggle-row">
      <div
        role="switch"
        tabIndex={disabled ? -1 : 0}
        aria-checked={checked}
        aria-disabled={disabled}
        className={`toggle${checked ? ' on' : ''}${disabled ? ' disabled' : ''}`}
        onClick={flip}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            flip();
          }
        }}
      >
        <span className="toggle-label">
          {label}
          {help && <Help>{help}</Help>}
        </span>
        <span className="toggle-knob" aria-hidden />
      </div>
    </div>
  );
}

/** Several things on or off at once (what a sheet shows): a row of big buttons, each lit while on. */
export function Toggles<K extends string>({
  label,
  help,
  items,
  value,
  onChange,
}: {
  label?: ReactNode;
  help?: ReactNode;
  items: { key: K; label: ReactNode; help?: ReactNode }[];
  value: Record<K, boolean>;
  onChange: (key: K, on: boolean) => void;
}) {
  const explained = items.filter((x) => x.help);
  const helpText =
    help || explained.length ? (
      <>
        {help && <p>{help}</p>}
        {explained.length > 0 && (
          <dl>
            {explained.map((x) => (
              <div key={x.key}>
                <dt>{x.label}</dt>
                <dd>{x.help}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    ) : null;
  return (
    <div className="field">
      {label && (
        <div className="field-head">
          <span className="field-name">{label}</span>
          {helpText && <Help>{helpText}</Help>}
        </div>
      )}
      <div className="choice multi">
        {items.map((x) => (
          <button key={x.key} type="button" role="switch" aria-checked={value[x.key]} className={value[x.key] ? 'on' : ''} onClick={() => onChange(x.key, !value[x.key])}>
            {x.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A setting's name, its «?» and its current value over the control itself (a slider). */
export function Field({ label, help, value, children }: { label: ReactNode; help?: ReactNode; value?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <div className="field-head">
        <span className="field-name">{label}</span>
        {help && <Help>{help}</Help>}
        {value !== undefined && <output className="field-value">{value}</output>}
      </div>
      {children}
    </div>
  );
}

/** A slider with its name, «?» and value. */
export function Range({
  label,
  help,
  value,
  min,
  max,
  step,
  onChange,
  format = String,
}: {
  label: ReactNode;
  help?: ReactNode;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  format?: (value: number) => ReactNode;
}) {
  return (
    <Field label={label} help={help} value={format(value)}>
      <input className="range" type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </Field>
  );
}

/* ---------- windows ---------- */

/** Open windows, the last on top: only it answers Esc. */
const stack: object[] = [];

/**
 * A window over the app: the title on the left and «?» and ✕ on the right, the
 * body, and a row of buttons of equal width at the bottom right. Esc and a
 * click on the shade close it (unless `sticky`).
 */
export function Modal({
  title,
  help,
  onClose,
  children,
  footer,
  width = 520,
  className = '',
  sticky,
  leaving: leavingOutside,
}: {
  title: ReactNode;
  help?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
  sticky?: boolean;
  /** Fading out: the window's owner is about to remove it. */
  leaving?: boolean;
}) {
  // ✕, Esc and the shade fade the window out first, then close it.
  const [leavingSelf, setLeavingSelf] = useState(false);
  const leaving = leavingOutside || leavingSelf;
  const close = () => {
    if (leavingSelf) return;
    setLeavingSelf(true);
    window.setTimeout(() => onCloseRef.current(), FADE_MS);
  };
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const me = {};
    stack.push(me);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && stack[stack.length - 1] === me && !e.defaultPrevented) {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      stack.splice(stack.indexOf(me), 1);
    };
  }, []);
  return createPortal(
    <div className={`modal-shade no-print${leaving ? ' leaving' : ''}`} onPointerDown={(e) => !sticky && e.target === e.currentTarget && close()}>
      <div className={`modal ${className}`} role="dialog" aria-modal="true" style={{ width: `min(${width}px, 100%)` }}>
        <header className="modal-head">
          <h2>{title}</h2>
          {help && <Help>{help}</Help>}
          <button type="button" className="modal-x" onClick={close} aria-label="Закрыть">
            <svg viewBox="0 0 10 10" width="11" height="11" aria-hidden>
              <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/* ---------- messages and questions ---------- */

interface Button {
  id: string;
  label: string;
  /** The main answer: coloured, and Enter picks it. */
  primary?: boolean;
  /** Deleting and the like: red. */
  danger?: boolean;
}

interface Asked {
  key: number;
  title: string;
  text?: ReactNode;
  buttons: Button[];
  /** The answer for Esc, ✕ and a click on the shade. */
  dismiss: string | null;
  resolve: (id: string | null) => void;
}

let queue: Asked[] = [];
let nextKey = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

function open(a: Omit<Asked, 'key' | 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => {
    queue = [...queue, { ...a, key: nextKey++, resolve }];
    changed();
  });
}

function answer(a: Asked, id: string | null) {
  queue = queue.filter((q) => q !== a);
  changed();
  a.resolve(id);
}

/** A message with one «Понятно» (instead of alert). */
export async function tell(text: ReactNode, title = 'Handbook'): Promise<void> {
  await open({ title, text, buttons: [{ id: 'ok', label: 'Понятно', primary: true }], dismiss: 'ok' });
}

/** An error, said plainly. */
export const tellError = (title: string, err: unknown) => tell(String(err instanceof Error ? err.message : err).replace(/^Error:\s*/, ''), title);

/**
 * A yes-or-no question (instead of confirm); the buttons say what they do:
 * `ask('Удалить «Конспект»?', 'Это нельзя отменить.', 'Удалить', { danger: true })`.
 */
export async function ask(title: string, text: ReactNode, yes: string, opts: { no?: string; danger?: boolean } = {}): Promise<boolean> {
  const id = await open({
    title,
    text,
    buttons: [
      { id: 'no', label: opts.no ?? 'Отмена' },
      { id: 'yes', label: yes, primary: !opts.danger, danger: opts.danger },
    ],
    dismiss: 'no',
  });
  return id === 'yes';
}

/** One of several answers (and «Отмена», which gives null). */
export async function choose<T extends string>(title: string, text: ReactNode, options: { id: T; label: string; primary?: boolean }[], cancel = 'Отмена'): Promise<T | null> {
  const id = await open({ title, text, buttons: [{ id: '', label: cancel }, ...options], dismiss: '' });
  return (id || null) as T | null;
}

/** Shows the app's messages and questions, one at a time. Mounted once, in the app. */
export function DialogHost() {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => queue[0],
  );
  const firstRef = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);
  const reply = (a: Asked, id: string | null) => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(() => {
      setLeaving(false);
      answer(a, id);
    }, FADE_MS);
  };
  useEffect(() => {
    if (!current) return;
    firstRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        const main = current.buttons.find((b) => b.primary);
        if (main) {
          e.preventDefault();
          reply(current, main.id);
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [current]);
  if (!current) return null;
  const main = current.buttons.findIndex((b) => b.primary || b.danger);
  return (
    <Modal key={current.key} title={current.title} onClose={() => answer(current, current.dismiss)} leaving={leaving} width={440} className="ask-modal">
      {typeof current.text === 'string' ? <p className="ask-text">{current.text}</p> : current.text}
      <div className="modal-foot inline" style={{ gridTemplateColumns: `repeat(${current.buttons.length}, minmax(0, 1fr))` }}>
        {current.buttons.map((b, i) => (
          <button
            key={b.id}
            ref={i === (main >= 0 ? main : 0) ? firstRef : undefined}
            type="button"
            className={`btn big${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`}
            onClick={() => reply(current, b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** A menu command with its explanation behind «?» on the right (not printed under the name). */
export function MenuItem({ label, help, disabled, onClick }: { label: ReactNode; help?: ReactNode; disabled?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <div className="menu-row">
      <button type="button" disabled={disabled} onClick={onClick}>
        <strong>{label}</strong>
      </button>
      {help && <Help>{help}</Help>}
    </div>
  );
}

/** Fades `el` in once more (its content was just put in place of other content). */
export function fadeAgain(el: Element | null | undefined) {
  if (!el) return;
  el.classList.remove('fade-in');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('fade-in');
}
