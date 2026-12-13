/// <reference lib="webworker" />
// Reads the handwriting off a page photo away from the main thread.
import { linesFromPage, type PageImage } from './fromPhoto';

const post = (m: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = (e: MessageEvent<{ id: number; img: PageImage }>) => {
  const { id, img } = e.data;
  try {
    const result = linesFromPage(img, { onProgress: (stage) => post({ id, progress: stage }) });
    post({ id, ok: true, result });
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
