/// <reference lib="webworker" />
// The Rust handwriting core, off the main thread. One instance writes text,
// another cuts written lines into letters (that takes seconds).
import init, { Engine, alignLines } from '../../../crates/glyph-core/pkg/glyph_core.js';

export type EngineOp =
  | { op: 'setStyle'; style: unknown }
  | { op: 'setSamples'; samples: unknown[] }
  | { op: 'buildFont' }
  | { op: 'info' }
  | { op: 'align'; lines: unknown[]; passes: number }
  | {
      op: 'renderParagraph';
      text: string;
      width: number;
      lineHeight: number;
      seed: number;
      fallbackWidths: Record<string, number>;
      charStyles: Record<string, unknown>;
    };

let engine: Engine;
const ready: Promise<string | null> = init().then(
  () => {
    engine = new Engine();
    engine.setFamily('HandbookHand');
    return null;
  },
  (err) => `Движок почерка не загрузился: ${String(err)}`,
);

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, t);

self.onmessage = async (e: MessageEvent<{ id: number; req: EngineOp }>) => {
  const failed = await ready;
  const { id, req } = e.data;
  if (failed) return post({ id, ok: false, error: failed });
  try {
    let result: unknown;
    const transfer: Transferable[] = [];
    switch (req.op) {
      case 'setStyle':
        engine.setStyle(JSON.stringify(req.style));
        break;
      case 'setSamples':
        engine.setSamples(JSON.stringify(req.samples));
        break;
      case 'buildFont': {
        const bytes = engine.buildFont();
        result = bytes;
        transfer.push(bytes.buffer);
        break;
      }
      case 'info':
        result = JSON.parse(engine.info());
        break;
      case 'align':
        result = JSON.parse(alignLines(JSON.stringify(req.lines), req.passes));
        break;
      case 'renderParagraph':
        result = JSON.parse(
          engine.renderParagraph(req.text, req.width, req.lineHeight, req.seed, JSON.stringify(req.fallbackWidths), JSON.stringify(req.charStyles)),
        );
        break;
    }
    post({ id, ok: true, result }, transfer);
  } catch (err) {
    post({ id, ok: false, error: String(err), crashed: err instanceof WebAssembly.RuntimeError || /unreachable|recursive use/i.test(String(err)) });
  }
};
