// Where a sheet lies in the photo, for the compositor: the page as a mesh
// over the (possibly bowed) sheet. Same model as Handbook 1 (desk/inkLayer.ts).
import type { Bow } from './bow';
import type { Placement } from './compose';
import { homography, invert, type Mat3, type Pt } from './homography';
import { warpMap } from './warp';

const MESH = 48;
const side = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Inverse of `m`, scaled so that w > 0 inside the photographed paper. */
function towardsSheet(m: Mat3, corners: Pt[]): Mat3 {
  const inv = invert(m);
  const cx = corners.reduce((s, c) => s + c[0], 0) / 4;
  const cy = corners.reduce((s, c) => s + c[1], 0) / 4;
  const sign = Math.sign(inv[6] * cx + inv[7] * cy + inv[8]) || 1;
  return inv.map((v) => v * sign);
}

/** Photo px per mm of a sheet `wMm` × `hMm` with these corners. */
export function pixelsPerMm(corners: Pt[], wMm: number, hMm: number): number {
  let area = 0;
  for (let k = 0; k < 4; k++) {
    const [a, b] = [corners[k], corners[(k + 1) % 4]];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.sqrt(Math.abs(area) / 2 / (wMm * hMm));
}

export function placementFor(corners: Pt[], bows: Bow[] | null, page: { w: number; h: number }, sheetMm: [number, number]): Placement {
  const map = warpMap({ corners, bows });
  const h = map.h;
  const n = MESH + 1;
  const mesh = new Float32Array(n * n * 5);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const [u, v] = [i / MESH, j / MESH];
      const p = map(u, v);
      const w = Math.max(1e-6, h[6] * u + h[7] * v + h[8]);
      mesh.set([p[0], p[1], w, u, v], (j * n + i) * 5);
    }
  const indices = new Uint16Array(MESH * MESH * 6);
  let k = 0;
  for (let j = 0; j < MESH; j++)
    for (let i = 0; i < MESH; i++) {
      const a = j * n + i;
      indices.set([a, a + 1, a + n, a + 1, a + n + 1, a + n], k);
      k += 6;
    }
  const r = 0.4 * pixelsPerMm(corners, ...sheetMm);
  return {
    mesh,
    indices,
    toPaper: towardsSheet(homography([[0, 0], [1, 0], [1, 1], [0, 1]], corners), corners),
    inkSize: [page.w, page.h],
    fibreLod: Math.min(4, Math.max(0.5, Math.log2(Math.max(1, 2 * r)))),
  };
}

/** Raster px per page px: 1.5× how big the page comes out in the photo, within a texture. */
export function rasterScale(corners: Pt[], page: { w: number; h: number }, maxTexture: number): number {
  const across = (side(corners[0], corners[1]) + side(corners[3], corners[2])) / 2;
  const need = (across / page.w) * 1.5;
  return Math.max(0.5, Math.min(need, Math.min(maxTexture, 6000) / Math.max(page.w, page.h)));
}

export async function rasterize(svg: string, w: number, h: number, scale: number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}
