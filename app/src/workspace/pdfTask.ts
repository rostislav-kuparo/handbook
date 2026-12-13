// A task sent as PDF: every page becomes a picture, and each picture a task
// on a sheet of its own — the same as a screenshot dropped in.
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** More pages than this is a book, not a task: the first ones are taken. */
const MAX_PAGES = 30;
/** The long side of a page's picture, px (about 250 dpi on A4: lines and small print stay sharp). */
const LONG_SIDE = 2900;

export const isPdf = (name: string, bytes?: Uint8Array) =>
  /\.pdf$/i.test(name) || (!!bytes && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);

/** The pages as PNG pictures, in order; `onPage` tells how far it got. */
export async function pdfPages(bytes: Uint8Array, onPage?: (done: number, all: number) => void): Promise<{ png: Uint8Array; page: number; pages: number }[]> {
  // pdf.js takes the buffer over: give it a copy.
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true });
  const doc = await task.promise;
  const all = Math.min(doc.numPages, MAX_PAGES);
  const out: { png: Uint8Array; page: number; pages: number }[] = [];
  try {
    for (let i = 1; i <= all; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(base.width, base.height) });
      const canvas = new OffscreenCanvas(Math.round(viewport.width), Math.round(viewport.height));
      const ctx = canvas.getContext('2d')!;
      // Paper is white where the PDF draws nothing.
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
      page.cleanup();
      out.push({ png: new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()), page: i, pages: doc.numPages });
      onPage?.(i, all);
    }
  } finally {
    await task.destroy();
  }
  return out;
}
