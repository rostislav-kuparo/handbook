// «Стол»: the current sheet written onto the desk photo, live. The GPU work
// runs in a worker (composeWorker.ts) that draws straight into the canvas.
// The camera eases in and out over the photo; a click on the sheet puts the
// caret there, so one can write on the desk; each sheet may lie on a desk of its own.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { getSettings, penKindOf, useSettings } from '../settings';
import { lightFrom, wearFor } from './look';
import { tonerSvg, type PageGeo, type SheetPic } from '../workspace/pages';
import { homography, invert, type Pt } from './homography';
import { DEFAULT_PHOTO_LOOK, type InkLook, type PhotoLook } from './compose';
import { deskById, setCorners, sheetDeskId, useDesk, type LoadedDesk, type SavedDesk } from './desk';
import { placementFor, rasterize, rasterScale } from './place';
import { DeskCompositor } from './composeClient';
import { shotFor, shotMap } from './shot';

const FALLBACK_BLUR = 0.7;

function photoLook(d: SavedDesk): Omit<PhotoLook, 'specular'> {
  const m = d.measure;
  const sigma = m?.sigma ?? 0;
  const ratio = (s: number | null) => (s !== null && sigma > 0.05 ? Math.min(3, Math.max(0.33, s / sigma)) : 1);
  return {
    sides: m ? [ratio(m.sides[0]), ratio(m.sides[1]), ratio(m.sides[2]), ratio(m.sides[3])] : [1, 1, 1, 1],
    sharpen: m?.sharpen ?? 0,
    noise: m?.noise ?? DEFAULT_PHOTO_LOOK.noise,
    calib: null,
  };
}

const inkLook = (d: SavedDesk, ink: string): InkLook => ({
  pen: penKindOf(ink),
  density: 0.35,
  blur: d.measure?.sigma ?? FALLBACK_BLUR,
  grain: 1,
  texture: 1,
  split: 0,
});

const hashOf = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};

/**
 * The sheet's corners as the page lies on it: a landscape page on a sheet
 * photographed upright (or the other way round) is printed turned, its top
 * along the sheet's left side.
 */
function cornersFor(d: SavedDesk, landscapePage: boolean): { corners: Pt[]; bows: SavedDesk['bows'] } {
  if (landscapePage === (d.orientation === 'landscape')) return { corners: d.corners, bows: d.bows };
  const turn = <T,>(xs: T[]) => [xs[3], xs[0], xs[1], xs[2]];
  return { corners: turn(d.corners), bows: d.bows && turn(d.bows) };
}

const UNIT: Pt[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];
const apply = (h: number[], u: number, v: number): Pt => {
  const q = h[6] * u + h[7] * v + h[8];
  return [(h[0] * u + h[1] * v + h[2]) / q, (h[3] * u + h[4] * v + h[5]) / q];
};

export interface DeskHandle {
  /** Every sheet as a JPEG of the whole photo. */
  photos(pages: SheetPic[]): Promise<Uint8Array[]>;
}

/** A place on a sheet, sheet px. */
export interface SheetPoint {
  page: number;
  x: number;
  y: number;
}

interface Props {
  pages: SheetPic[] | null;
  page: number;
  geo: PageGeo;
  ink: string;
  /** The document (its sheets may have desks of their own). */
  doc: string;
  /** The sheet's corners shown on the photo to be dragged. */
  corners?: boolean;
  /** Where the caret is, when writing on the desk (sheet px, its height too). */
  caret?: (SheetPoint & { h: number }) | null;
  /** A click on the sheet in the photo: write there. */
  onPick?: (p: SheetPoint) => void;
  ref?: Ref<DeskHandle>;
}

export function DeskView({ pages, page, geo, ink, doc, corners: cornersOn = false, caret, onPick, ref }: Props) {
  const { desk: mainDesk, tick } = useDesk();
  const settings = useSettings();
  const comp = useRef<DeskCompositor | null>(null);
  const [maxTexture, setMaxTexture] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fit, setFit] = useState({ w: 0, h: 0 });
  const [drawn, setDrawn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The desk under the shown sheet (its own, or the documents'). */
  const [shown, setShown] = useState<LoadedDesk | null>(null);

  // A canvas and a worker of their own for each mount: the canvas is handed over to the worker.
  useEffect(() => {
    const c = document.createElement('canvas');
    inner.current!.prepend(c);
    canvasRef.current = c;
    try {
      const k = new DeskCompositor(c);
      comp.current = k;
      k.ready.then((r) => setMaxTexture(r.maxTexture)).catch((err) => setError(String(err instanceof Error ? err.message : err)));
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    }
    return () => {
      comp.current?.dispose();
      comp.current = null;
      c.remove();
    };
  }, []);

  // The shown sheet's desk.
  const deskId = sheetDeskId(doc, page);
  useEffect(() => {
    let alive = true;
    if (!deskId) {
      setShown(null);
      return;
    }
    void deskById(deskId).then((d) => alive && setShown(d));
    return () => {
      alive = false;
    };
  }, [deskId, mainDesk, tick]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.className = drawn ? 'shown' : '';
    c.style.width = `${fit.w}px`;
    c.style.height = `${fit.h}px`;
  }, [drawn, fit]);

  /** One sheet (number `p`) onto its desk's photo (the result stays on screen). */
  const draw = async (sheet: SheetPic, l: LoadedDesk, p: number) => {
    const k = comp.current!;
    const d = l.desk;
    const { maxTexture: max } = await k.ready;
    await k.photo(d.id, l.photo, l.glare);
    // The sheet's own size: a wide drawing's sheet lies the other way.
    const sg = { ...geo, w: sheet.w, h: sheet.h };
    const { corners, bows } = cornersFor(d, sg.w > sg.h);
    const scale = rasterScale(corners, sg, max);
    const raster = await rasterize(sheet.ink, sg.w, sg.h, scale);
    const tsvg = tonerSvg(sheet);
    const tonerC = tsvg ? await rasterize(tsvg, sg.w, sg.h, scale) : null;
    const sheetMm: [number, number] = sg.w > sg.h ? [297, 210] : [210, 297];
    // How worn the sheet is: creases, graphite rubbed by the hand, the needle's holes, the printer.
    const { wear } = wearFor(getSettings().deskLook, !!sheet.blank);
    const seed = (hashOf(d.id) ^ Math.imul(p + 1, 0x9e3779b1)) >>> 0;
    const lit = lightFrom(l.photo, corners);
    const light = lit ? { x: lit.x * sg.w, y: lit.y * sg.h } : { x: -0.6, y: -0.8 };
    const ink_ = await createImageBitmap(raster);
    const toner = tonerC ? await createImageBitmap(tonerC) : null;
    raster.width = raster.height = 0;
    if (tonerC) tonerC.width = tonerC.height = 0;
    await k.draw({
      photoId: d.id,
      ink: ink_,
      toner,
      placement: placementFor(corners, bows, sg, sheetMm),
      wear,
      printed: !!sheet.blank,
      seed,
      size: { w: sg.w, h: sg.h },
      work: sheet.work,
      light,
      ink_: inkLook(d, ink),
      photo: photoLook(d),
      docInk: ink,
      // Each sheet its own shot: the document and the sheet's number decide it.
      shot: shotOf(doc, p, d.id),
    });
  };

  useEffect(() => {
    const sheet = pages?.[Math.min(page, pages.length - 1)];
    if (!sheet || !shown || !maxTexture) return;
    let alive = true;
    void draw(sheet, shown, page)
      .then(() => {
        if (!alive) return;
        setDrawn(true);
        setError(null);
      })
      .catch((err) => alive && setError(String(err instanceof Error ? err.message : err)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, page, shown, ink, geo, maxTexture, settings.deskLook, settings.shots]);

  useImperativeHandle(ref, () => ({
    photos: async (all) => {
      const k = comp.current;
      if (!k) throw new Error('Нет фото стола');
      const out: Uint8Array[] = [];
      for (const [i, sheet] of all.entries()) {
        const id = sheetDeskId(doc, i);
        const l = id ? await deskById(id) : null;
        if (!l) throw new Error('Нет фото стола');
        await draw(sheet, l, i);
        out.push(new Uint8Array(await (await k.jpeg(0.93)).arrayBuffer()));
      }
      const cur = pages?.[page];
      if (cur && shown) await draw(cur, shown, page);
      return out;
    },
  }));

  // The photo as big as the window lets it be.
  const d = shown?.desk ?? null;
  useEffect(() => {
    const el = box.current;
    if (!el || !d) return;
    const measure = () => {
      const k = Math.min(el.clientWidth / d.width, el.clientHeight / d.height);
      setFit({ w: Math.round(d.width * k), h: Math.round(d.height * k) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [d?.width, d?.height, d]);

  // ---------------------------------------------------------------- camera
  const cam = useRef({ z: 1, x: 0, y: 0 });
  const want = useRef({ z: 1, x: 0, y: 0 });
  const camEl = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const [zoomed, setZoomed] = useState(false);
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const clampCam = (c: { z: number; x: number; y: number }) => {
    const z = Math.min(8, Math.max(1, c.z));
    // The photo never leaves the window.
    const mx = (fitRef.current.w * (z - 1)) / 2;
    const my = (fitRef.current.h * (z - 1)) / 2;
    return { z, x: Math.min(mx, Math.max(-mx, c.x)), y: Math.min(my, Math.max(-my, c.y)) };
  };
  const ease = () => {
    if (raf.current) return;
    const step = () => {
      const c = cam.current;
      const t = want.current;
      const k = 0.24;
      const next = { z: c.z + (t.z - c.z) * k, x: c.x + (t.x - c.x) * k, y: c.y + (t.y - c.y) * k };
      const done = Math.abs(next.z - t.z) < 0.001 && Math.abs(next.x - t.x) < 0.3 && Math.abs(next.y - t.y) < 0.3;
      cam.current = done ? { ...t } : next;
      if (camEl.current) camEl.current.style.transform = `translate(${cam.current.x}px, ${cam.current.y}px) scale(${cam.current.z})`;
      raf.current = done ? 0 : requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  const moveCam = (c: { z: number; x: number; y: number }) => {
    want.current = clampCam(c);
    setZoomed(want.current.z > 1.001);
    ease();
  };
  const zoomedRef = useRef(false);
  zoomedRef.current = zoomed;
  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      // A frame cancelled is no frame running: the next move starts its own.
      raf.current = 0;
    },
    [],
  );
  // Another desk or window size: the whole photo again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => moveCam({ z: 1, x: 0, y: 0 }), [fit.w, fit.h, d?.id]);

  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const t = want.current;
      if (e.ctrlKey || !zoomedRef.current) {
        // Towards the point under the cursor.
        const r = el.getBoundingClientRect();
        const px = e.clientX - (r.left + r.width / 2);
        const py = e.clientY - (r.top + r.height / 2);
        const z = Math.min(8, Math.max(1, t.z * Math.exp(-e.deltaY * 0.0022)));
        const k = z / t.z;
        moveCam({ z, x: px - (px - t.x) * k, y: py - (py - t.y) * k });
      } else moveCam({ z: t.z, x: t.x - e.deltaX, y: t.y - e.deltaY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------- the sheet's place
  const shownSheet = pages?.[Math.min(page, (pages?.length ?? 1) - 1)];
  const sheetMap = (() => {
    if (!d || !shownSheet) return null;
    const { corners } = cornersFor(d, shownSheet.w > shownSheet.h);
    const h = homography(UNIT, corners);
    return { h, inv: invert(h), w: shownSheet.w, sh: shownSheet.h };
  })();

  /** Photo px under a pointer (through the camera). */
  const photoAt = (e: { clientX: number; clientY: number }): Pt | null => {
    const el = inner.current;
    if (!el || !d) return null;
    const r = el.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * d.width, ((e.clientY - r.top) / r.height) * d.height];
  };

  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as Element).closest('.desk-corners circle')) return;
    drag.current = { x: e.clientX, y: e.clientY, cx: want.current.x, cy: want.current.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (want.current.z > 1.001) moveCam({ z: want.current.z, x: g.cx + dx, y: g.cy + dy });
  };
  const onUp = (e: React.PointerEvent) => {
    const g = drag.current;
    drag.current = null;
    if (!g || g.moved || !sheetMap || !onPick) return;
    // A click on the sheet: the caret goes there.
    const at = photoAt(e);
    if (!at || !shot) return;
    const p = shot.from(at[0], at[1]);
    const [u, v] = apply(sheetMap.inv, p[0], p[1]);
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    onPick({ page, x: u * sheetMap.w, y: v * sheetMap.sh });
  };

  const k = d ? fit.w / d.width : 0;
  // The sheet's own shot turns and moves the photo a little: the caret and clicks with it.
  const shot = d ? shotMap(shotOf(doc, page, d.id), d.width, d.height) : null;
  const caretLine = (() => {
    if (!caret || !sheetMap || caret.page !== page || !k || !shot) return null;
    const a = shot.to(...apply(sheetMap.h, caret.x / sheetMap.w, caret.y / sheetMap.sh));
    const b = shot.to(...apply(sheetMap.h, caret.x / sheetMap.w, (caret.y + caret.h) / sheetMap.sh));
    return { x1: a[0] * k, y1: a[1] * k, x2: b[0] * k, y2: b[1] * k };
  })();

  return (
    <div
      ref={box}
      className={`desk-photo${zoomed ? ' zoomed' : ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onDoubleClick={() => moveCam({ z: 1, x: 0, y: 0 })}
    >
      <div ref={camEl} className="desk-cam">
        <div ref={inner} className="desk-cam-in" style={{ width: fit.w, height: fit.h }}>
          {d && fit.w > 0 && shot && <Corners desk={d} fit={fit} always={cornersOn} shot={shot} />}
          {caretLine && (
            <svg className="desk-caret" width={fit.w} height={fit.h}>
              <line {...caretLine} />
            </svg>
          )}
        </div>
      </div>
      {error && <p className="hint desk-error">{error}</p>}
    </div>
  );
}

/** The shot a sheet of a document is taken with (none when every sheet is the same photo). */
function shotOf(doc: string, page: number, deskId: string) {
  return getSettings().shots ? shotFor((hashOf(doc) ^ Math.imul(page + 7, 0x85ebca6b) ^ hashOf(deskId)) >>> 0) : null;
}

/**
 * The sheet's corners over the photo: they show when the mouse comes near
 * one (or always, when asked for, or while Alt is held), and are dragged where the sheet really is.
 */
function Corners({ desk, fit, always, shot }: { desk: SavedDesk; fit: { w: number; h: number }; always: boolean; shot: ReturnType<typeof shotMap> }) {
  const k = fit.w / desk.width;
  // Shown where the sheet is in the shot; a drag back in the photo's own px.
  const shown_ = (p: Pt) => shot.to(p[0], p[1]);
  const [drag, setDrag] = useState<{ i: number; pts: Pt[] } | null>(null);
  const [near, setNear] = useState(false);
  const pts = drag?.pts ?? desk.corners;
  const toPhoto = (e: React.PointerEvent, el: Element): Pt => {
    const r = el.getBoundingClientRect();
    const [x, y] = shot.from(((e.clientX - r.left) / r.width) * desk.width, ((e.clientY - r.top) / r.height) * desk.height);
    return [Math.min(Math.max(x, 0), desk.width), Math.min(Math.max(y, 0), desk.height)];
  };
  const shown = always || near || !!drag;
  return (
    <svg
      className={`desk-corners${shown ? ' shown' : ''}`}
      width={fit.w}
      height={fit.h}
      onPointerMove={(e) => {
        if (drag) {
          const p = toPhoto(e, e.currentTarget);
          setDrag({ i: drag.i, pts: drag.pts.map((q, j) => (j === drag.i ? p : q)) });
          return;
        }
        const [x, y] = toPhoto(e, e.currentTarget);
        const s = e.currentTarget.getBoundingClientRect().width / desk.width;
        setNear(desk.corners.some((c) => Math.hypot(c[0] - x, c[1] - y) * s < 70));
      }}
      onPointerLeave={() => setNear(false)}
      onPointerUp={(e) => {
        if (drag) {
          e.stopPropagation();
          void setCorners(drag.pts, desk.id);
        }
        setDrag(null);
      }}
    >
      <polygon points={pts.map((p) => shown_(p).map((v) => v * k).join(',')).join(' ')} />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={shown_(p)[0] * k}
          cy={shown_(p)[1] * k}
          r={9}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.ownerSVGElement?.setPointerCapture(e.pointerId);
            setDrag({ i, pts: desk.corners });
          }}
        />
      ))}
    </svg>
  );
}
