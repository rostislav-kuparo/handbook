/// <reference lib="webworker" />
// Cutting written phrases into letters (glyph-core `align`) in its own worker:
// several passes over all lines take seconds and must not hold up the
// handwriting engine.
import init, { alignLines } from '../../crates/glyph-core/pkg/glyph_core.js';

const ready = init();

self.onmessage = async (e: MessageEvent<{ id: number; lines: unknown[]; passes: number }>) => {
  const { id, lines, passes } = e.data;
  const post = (msg: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg);
  try {
    await ready;
    post({ id, ok: true, result: JSON.parse(alignLines(JSON.stringify(lines), passes)) });
  } catch (err) {
    post({ id, ok: false, error: String(err) });
  }
};
