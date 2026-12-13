// Ctrl+K: every action and setting by name.
import { useMemo, useState } from 'react';

export interface Command {
  id: string;
  title: string;
  group?: string;
  keys?: string;
  run: () => void;
}

export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter((c) => words.every((w) => `${c.group ?? ''} ${c.title}`.toLowerCase().includes(w)));
  }, [q, commands]);
  const go = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="palette glass" role="dialog" aria-label="Команды">
      <input
        autoFocus
        placeholder="Что сделать?"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setSel((s) => Math.min(list.length - 1, s + 1));
          else if (e.key === 'ArrowUp') setSel((s) => Math.max(0, s - 1));
          else if (e.key === 'Enter') go(list[sel]);
          else return;
          e.preventDefault();
        }}
      />
      <ul role="listbox">
        {list.map((c, i) => (
          <li key={c.id} role="option" aria-selected={i === sel} onPointerEnter={() => setSel(i)} onClick={() => go(c)}>
            <span>
              {c.group && <span className="group">{c.group} · </span>}
              {c.title}
            </span>
            {c.keys && <span className="mono">{c.keys}</span>}
          </li>
        ))}
        {list.length === 0 && <li className="hint">Ничего не нашлось</li>}
      </ul>
    </div>
  );
}
