// The main thread's side of the desk's compositor (composeWorker.ts): the
// canvas on screen is handed over to the worker, which draws into it.
import type { Specular } from './analysis';
import type { ComposeOp, DrawJob } from './composeWorker';
import type { Photo } from './photo';

export class DeskCompositor {
  private worker = new Worker(new URL('./composeWorker.ts', import.meta.url), { type: 'module' });
  private next = 1;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private sent = new Map<string, Photo>();
  readonly ready: Promise<{ maxTexture: number }>;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const job = this.waiting.get(e.data.id);
      this.waiting.delete(e.data.id);
      if (!job) return;
      if (e.data.ok) job.resolve(e.data.result);
      else job.reject(new Error(e.data.error));
    };
    this.worker.onerror = (e) => {
      for (const j of this.waiting.values()) j.reject(new Error(e.message || 'Ошибка сборки фото'));
      this.waiting.clear();
    };
    const off = canvas.transferControlToOffscreen();
    this.ready = this.call<{ maxTexture: number }>({ op: 'init', canvas: off }, [off]);
  }

  private call<T>(req: ComposeOp, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, req }, transfer);
    });
  }

  /** The desk's photo (once per photo: the worker keeps a few). */
  async photo(id: string, photo: Photo, glare: Specular | null) {
    if (this.sent.get(id) === photo) return;
    const bitmap = await createImageBitmap(photo.bitmap);
    this.sent.set(id, photo);
    await this.call({ op: 'photo', id, bitmap, width: photo.width, height: photo.height, glare: glare && { ...glare, rgba: glare.rgba.slice() } }, [bitmap]);
  }

  draw(job: DrawJob): Promise<void> {
    const transfer: Transferable[] = [job.ink, job.placement.mesh.buffer as ArrayBuffer, job.placement.indices.buffer as ArrayBuffer];
    if (job.toner) transfer.push(job.toner);
    return this.call({ op: 'draw', job }, transfer);
  }

  jpeg(quality = 0.93): Promise<Blob> {
    return this.call({ op: 'jpeg', quality });
  }

  dispose() {
    this.worker.terminate();
    for (const j of this.waiting.values()) j.reject(new Error('закрыто'));
    this.waiting.clear();
  }
}
