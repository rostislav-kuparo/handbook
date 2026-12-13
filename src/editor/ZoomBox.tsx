import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/** The stack's own style for a zoom: its picture enlarged from its top left corner (see zoom.ts). */
export const zoomedStyle = (zoom: number): CSSProperties => (zoom === 1 ? {} : { transform: `scale(${zoom})`, transformOrigin: '0 0' });

/**
 * The room a zoomed stack of sheets takes in the page: the stack itself is
 * laid out at 100 % and only drawn larger, so the scroller learns its size
 * from here. The stack (the only child) must carry `data-zoom` and `zoomedStyle`.
 */
export function ZoomBox({ zoom, width, children }: { zoom: number; width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const stack = ref.current?.firstElementChild as HTMLElement | null;
    if (!stack) return;
    // offsetHeight is the laid-out size: a transform does not change it.
    const measure = () => setHeight(stack.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stack);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="zoom-box" style={{ width: width * zoom, height: height * zoom }}>
      {children}
    </div>
  );
}

/**
 * One frame of a gliding zoom, straight in the page: every stack of sheets in
 * `scroller` is drawn at `to` (its box resized to match) and the scroll moves
 * so that the sheet point at (cx, cy) of the scroller's view stays there.
 */
export function showZoom(scroller: HTMLElement, from: number, to: number, cx: number, cy: number) {
  const boxes = [...scroller.querySelectorAll<HTMLElement>('.zoom-box')];
  if (!boxes.length) return;
  const view = scroller.getBoundingClientRect();
  // Where the first box lies in the scroller's content.
  const place = (box: HTMLElement) => {
    const r = box.getBoundingClientRect();
    return { x: r.left - view.left + scroller.scrollLeft, y: r.top - view.top + scroller.scrollTop };
  };
  const before = place(boxes[0]);
  const px = (scroller.scrollLeft + cx - before.x) / from;
  const py = (scroller.scrollTop + cy - before.y) / from;
  for (const box of boxes) {
    const stack = box.firstElementChild as HTMLElement | null;
    if (!stack) continue;
    box.style.width = `${stack.offsetWidth * to}px`;
    box.style.height = `${stack.offsetHeight * to}px`;
    stack.style.transformOrigin = '0 0';
    stack.style.transform = to === 1 ? '' : `scale(${to})`;
    stack.dataset.zoom = String(to);
  }
  const after = place(boxes[0]);
  scroller.scrollLeft = px * to + after.x - cx;
  scroller.scrollTop = py * to + after.y - cy;
}
