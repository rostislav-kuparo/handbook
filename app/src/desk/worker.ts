/// <reference lib="webworker" />
// Looks at the desk photo off the main thread (crates/desk-core).
import init, { Desk } from '../../../crates/desk-core/pkg/desk_core.js';

type Pt = [number, number];

export type AnalysisOp =
  | { op: 'setPhoto'; rgba: Uint8Array; width: number; height: number }
  | { op: 'findSheet' }
  | { op: 'measure'; corners: Pt[]; sides: boolean[] }
  | { op: 'specular'; corners: Pt[]; scale: number }
  | { op: 'curvedSides'; corners: Pt[] };

const ready: Promise<string | null> = init().then(
  () => null,
  (err) => `Разбор фото не загрузился: ${String(err)}`,
);
let desk: Desk | null = null;
const post = (m: unknown, t: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, t);

self.onmessage = async (e: MessageEvent<{ id: number; req: AnalysisOp }>) => {
  const failed = await ready;
  const { id, req } = e.data;
  if (failed) return post({ id, ok: false, error: failed });
  try {
    let result: unknown = null;
    const transfer: Transferable[] = [];
    if (req.op === 'setPhoto') {
      desk?.free();
      desk = new Desk(req.rgba, req.width, req.height);
    } else {
      if (!desk) throw new Error('фото ещё не загружено');
      switch (req.op) {
        case 'findSheet':
          result = JSON.parse(desk.findSheet());
          break;
        case 'measure':
          result = JSON.parse(desk.measure(JSON.stringify(req.corners), JSON.stringify(req.sides)));
          break;
        case 'curvedSides':
          result = JSON.parse(desk.curvedSides(JSON.stringify(req.corners)));
          break;
        case 'specular': {
          const bytes = desk.specularMap(JSON.stringify(req.corners), req.scale);
          if (bytes.length > 8) {
            const head = new DataView(bytes.buffer, bytes.byteOffset, 8);
            const rgba = bytes.slice(8);
            result = { width: head.getUint32(0, true), height: head.getUint32(4, true), rgba };
            transfer.push(rgba.buffer);
          }
          break;
        }
      }
    }
    post({ id, ok: true, result }, transfer);
  } catch (err) {
    post({ id, ok: false, error: String(err) });
  }
};
