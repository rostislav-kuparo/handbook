// Things that float over everything: decision chips, the confirm dialog, help,
// and the live highlight on glass edges.
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

function store<T>(initial: T) {
  let v = initial;
  const ls = new Set<() => void>();
  return {
    get: () => v,
    set: (nv: T) => {
      v = nv;
      ls.forEach((l) => l());
    },
    use: () =>
      useSyncExternalStore(
        (l) => (ls.add(l), () => ls.delete(l)),
        () => v,
      ),
  };
}

// --------------------------------------------------------------- decisions

interface Decision {
  id: number;
  text: string;
  error?: boolean;
  gone?: boolean;
  /** The other way: «это стол, а не задание»; a click undoes the decision. */
  action?: { label: string; run: () => void };
}
const decisions = store<Decision[]>([]);
let nextId = 1;

/** A chip that says what the program decided or did; fades by itself. */
export function decide(text: string, opts: { error?: boolean; ms?: number; action?: Decision['action'] } = {}) {
  const id = nextId++;
  decisions.set([...decisions.get(), { id, text, error: opts.error, action: opts.action }]);
  const ms = opts.ms ?? (opts.error ? 6000 : opts.action ? 7000 : 3200);
  setTimeout(() => decisions.set(decisions.get().map((d) => (d.id === id ? { ...d, gone: true } : d))), ms);
  setTimeout(() => decisions.set(decisions.get().filter((d) => d.id !== id)), ms + 400);
}

export function Chips() {
  const list = decisions.use();
  return (
    <div className="chips" aria-live="polite">
      {list.map((d) => (
        <div key={d.id} className={`decision glass fade-fast${d.gone ? ' gone' : ''}${d.error ? ' error' : ''}`}>
          <b>{d.error ? '!' : '✓'}</b>
          {d.text}
          {d.action && (
            <button
              className="decision-undo"
              onClick={() => {
                decisions.set(decisions.get().filter((x) => x.id !== d.id));
                d.action!.run();
              }}
            >
              {d.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// -------------------------------------------------------------------- modal

type Modal = { node: ReactNode; close: () => void } | null;
const modal = store<Modal>(null);

export function showModal(render: (close: () => void) => ReactNode) {
  const close = () => modal.set(null);
  modal.set({ node: render(close), close });
}
export const closeModal = () => modal.get()?.close();

export function ModalHost() {
  const m = modal.use();
  useEffect(() => {
    if (!m) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && m.close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [m]);
  if (!m) return null;
  return (
    <div className="scrim fade-fast" onPointerDown={(e) => e.target === e.currentTarget && m.close()}>
      {m.node}
    </div>
  );
}

export function ask(title: string, text: string, yes: string, opts: { danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    showModal((close) => (
      <div className="ask glass" role="dialog" aria-modal="true">
        <h3>{title}</h3>
        <p>{text}</p>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
          <button
            className="btn ghost"
            onClick={() => {
              close();
              resolve(false);
            }}
          >
            Отмена
          </button>
          <button
            className={`btn ${opts.danger ? 'danger' : 'primary'}`}
            autoFocus
            onClick={() => {
              close();
              resolve(true);
            }}
          >
            {yes}
          </button>
        </div>
      </div>
    ));
  });
}

export function showHelp(title: string, body: ReactNode) {
  showModal((close) => (
    <div className="help glass" role="dialog" aria-modal="true">
      <h3>{title}</h3>
      {body}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" autoFocus onClick={close}>
          Понятно
        </button>
      </div>
    </div>
  ));
}

// ------------------------------------------------------------- highlight

/** Feeds the cursor position to the glass highlight (CSS --mx/--my), once per frame. */
export function useSpecular() {
  useEffect(() => {
    let raf = 0;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        document.documentElement.style.setProperty('--mx', `${x}px`);
        document.documentElement.style.setProperty('--my', `${y}px`);
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);
}

/** A value that is true for `ms` after it was turned on (one-time hints). */
export function useFlash(ms: number): [boolean, () => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return [on, () => setOn(true)];
}
