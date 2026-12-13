// A ruled strip to write one line on. Points are kept in font units (y up,
// baseline 0), the way the core reads them.
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { Stroke } from '../hand/types';

/** Font units above and below the baseline the strip shows. */
const TOP = 950;
const BOTTOM = -420;
const SPAN = TOP - BOTTOM;
const MAX_H = 300;
const MIN_H = 150;

export interface StripHandle {
  take(): { strokes: Stroke[]; pointerType: string };
  clear(): void;
  undo(): void;
}

interface Props {
  text: string;
  onCount: (n: number) => void;
  onPointerType?: (t: string) => void;
  ref?: Ref<StripHandle>;
}

export function WriteStrip({ text, onCount, onPointerType, ref }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const t0 = useRef<number | null>(null);
  const ptype = useRef('mouse');
  const penSeen = useRef(false);
  const [size, setSize] = useState({ w: 800, h: 200, s: 0.15 });

  // Letters as big as the text needs to fit one line, the strip no taller than comfortable.
  useEffect(() => {
    const el = box.current!;
    const fit = () => {
      const w = el.clientWidth;
      const s = Math.min(w / (Math.max(8, text.length) * 400 + 500), MAX_H / SPAN);
      setSize({ w, h: Math.max(MIN_H, Math.round(SPAN * s)), s });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  // Units → px: the baseline sits where the strip's height puts it.
  const base = useCallback(() => (size.h - SPAN * size.s) / 2 + TOP * size.s, [size]);

  const draw = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const css = getComputedStyle(c);
    const b = base();
    g.strokeStyle = css.getPropertyValue('--rule').trim() || 'rgba(64,98,170,.25)';
    g.lineWidth = 1;
    g.setLineDash([]);
    g.beginPath();
    g.moveTo(0, b + 0.5);
    g.lineTo(size.w, b + 0.5);
    g.stroke();
    g.setLineDash([3, 5]);
    g.beginPath();
    const xh = b - 450 * size.s;
    g.moveTo(0, xh + 0.5);
    g.lineTo(size.w, xh + 0.5);
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = g.fillStyle = css.getPropertyValue('--ink').trim() || '#1d3a8f';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const s of [...strokes.current, ...(current.current ? [current.current] : [])]) paint(g, s, 0);
  }, [size, base]);

  const toPx = (x: number, y: number) => [x * size.s, base() - y * size.s] as const;
  const paint = (g: CanvasRenderingContext2D, s: Stroke, from: number) => {
    for (let i = Math.max(1, from); i < s.length; i++) {
      const [ax, ay] = toPx(s[i - 1].x, s[i - 1].y);
      const [bx, by] = toPx(s[i].x, s[i].y);
      g.lineWidth = 1.1 + 2.2 * s[i].p;
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(bx, by);
      g.stroke();
    }
    if (s.length === 1) {
      const [x, y] = toPx(s[0].x, s[0].y);
      g.beginPath();
      g.arc(x, y, 1.5, 0, Math.PI * 2);
      g.fill();
    }
  };

  useEffect(draw, [draw]);

  useImperativeHandle(ref, () => ({
    take: () => ({ strokes: strokes.current.filter((s) => s.length > 0), pointerType: ptype.current }),
    clear: () => {
      strokes.current = [];
      current.current = null;
      t0.current = null;
      onCount(0);
      draw();
    },
    undo: () => {
      strokes.current.pop();
      onCount(strokes.current.length);
      draw();
    },
  }));

  const point = (e: PointerEvent | React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const now = e.timeStamp;
    t0.current ??= now;
    return {
      x: (e.clientX - r.left) / size.s,
      y: (base() - (e.clientY - r.top)) / size.s,
      t: Math.round(now - t0.current),
      p: e.pointerType === 'mouse' ? 0.5 : Math.max(0.05, e.pressure || 0.5),
    };
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (e.pointerType === 'pen') penSeen.current = true;
    if (e.pointerType === 'touch' && penSeen.current) return; // the palm, while a pen writes
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    ptype.current = e.pointerType;
    onPointerType?.(e.pointerType);
    current.current = [point(e)];
    draw();
  };
  const onMove = (e: React.PointerEvent) => {
    const s = current.current;
    if (!s) return;
    const g = canvas.current!.getContext('2d')!;
    const from = s.length;
    for (const ev of e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]) s.push(point(ev));
    paint(g, s, from);
  };
  const onUp = () => {
    const s = current.current;
    if (!s) return;
    current.current = null;
    strokes.current.push(s);
    onCount(strokes.current.length);
  };

  return (
    <div ref={box} className="strip" style={{ height: size.h }}>
      <canvas ref={canvas} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
    </div>
  );
}
