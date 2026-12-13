// Calls into the core workers. A worker that crashed (a Rust panic) is
// replaced by a fresh one; the caller sees the error once.
import type { EngineOp } from './worker';
import type { AlignedLine, Sample, Style, WrittenLine } from '../hand/types';

export interface ParagraphRender {
  width: number;
  height: number;
  lines: number;
  d: string;
  /** The same ink per line (and colour). */
  lineD: { color: number; d: string }[][];
  missing: string[];
  fallback: { ch: string; x: number; y: number; line: number; scale: number; color: number }[];
}
export interface EngineInfo {
  derived: { key: string; from: string }[];
  joinLow: number | null;
  joinHigh: number | null;
}

class Core {
  private worker: Worker | null = null;
  private next = 1;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  /** Things to tell a new worker before anything else (style, samples). */
  replay: EngineOp[] = [];

  private spawn(): Worker {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string; crashed?: boolean }>) => {
      const job = this.waiting.get(e.data.id);
      this.waiting.delete(e.data.id);
      if (e.data.crashed) {
        w.terminate();
        if (this.worker === w) this.worker = null;
      }
      if (!job) return;
      if (e.data.ok) job.resolve(e.data.result);
      else job.reject(new Error(e.data.error));
    };
    for (const req of this.replay) w.postMessage({ id: 0, req });
    return w;
  }

  call<T>(req: EngineOp): Promise<T> {
    this.worker ??= this.spawn();
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ id, req });
    });
  }
}

const writer = new Core();
const cutter = new Core();

export const engine = {
  async load(style: Style, samples: Sample[]) {
    writer.replay = [
      { op: 'setStyle', style },
      { op: 'setSamples', samples },
    ];
    await writer.call({ op: 'setStyle', style });
    await writer.call({ op: 'setSamples', samples });
  },
  buildFont: () => writer.call<Uint8Array>({ op: 'buildFont' }),
  info: () => writer.call<EngineInfo>({ op: 'info' }),
  renderParagraph: (text: string, width: number, lineHeight: number, seed: number, fallbackWidths: Record<string, number>, charStyles: Record<string, unknown>) =>
    writer.call<ParagraphRender>({ op: 'renderParagraph', text, width, lineHeight, seed, fallbackWidths, charStyles }),
  align: (lines: WrittenLine[], passes: number) => cutter.call<AlignedLine[]>({ op: 'align', lines: lines.map(({ text, strokes }) => ({ text, strokes })), passes }),
};
