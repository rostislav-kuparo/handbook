// Decodes a page photo and reads its handwriting in a worker of its own
// (it holds a lot of memory for a few seconds, then goes away).
import type { PhotoPage } from './fromPhoto';

export async function readPhotoPage(png: Uint8Array, onProgress?: (stage: string) => void): Promise<PhotoPage> {
  const bmp = await createImageBitmap(new Blob([new Uint8Array(png)]));
  const width = bmp.width;
  const height = bmp.height;
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d')!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const { data } = g.getImageData(0, 0, width, height);

  const worker = new Worker(new URL('./fromPhotoWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<PhotoPage>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ id: number; ok?: boolean; result?: PhotoPage; error?: string; progress?: string }>) => {
        if (e.data.progress !== undefined) return onProgress?.(e.data.progress);
        if (e.data.ok) resolve(e.data.result!);
        else reject(new Error(e.data.error));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'Не удалось прочитать фото'));
      worker.postMessage({ id: 1, img: { data, width, height } }, [data.buffer]);
    });
  } finally {
    worker.terminate();
  }
}
