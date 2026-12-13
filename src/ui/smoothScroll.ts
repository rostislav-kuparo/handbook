// Smooth scrolling with a mouse wheel: each notch glides instead of jumping by
// a whole step. A touchpad already scrolls smoothly (many small deltas), so
// only clear notches are taken over; anything that handles the wheel itself
// (zooming photos, sideways rows, Ctrl + wheel) is left alone.

interface Glide {
  el: HTMLElement;
  top: number;
  left: number;
  raf: number;
}

const glides = new Map<HTMLElement, Glide>();

/** The nearest element under `start` that can still scroll in that direction. */
function scrollerFor(start: Element | null, dx: number, dy: number): HTMLElement | null {
  for (let el = start instanceof HTMLElement ? start : start?.parentElement ?? null; el && el !== document.body; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (dy) {
      const can = (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
      if (can && (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1)) return el;
    } else if (dx) {
      const can = (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
      if (can && (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1)) return el;
    }
  }
  return null;
}

/** A notch of a mouse wheel, not a touchpad's flow of small deltas. */
const isNotch = (e: WheelEvent) => e.deltaMode === 1 || (e.deltaMode === 0 && Math.abs(e.deltaY || e.deltaX) >= 50 && Number.isInteger(e.deltaY) && Number.isInteger(e.deltaX));

function step(g: Glide) {
  const { el } = g;
  const was = [el.scrollTop, el.scrollLeft];
  const top = el.scrollTop + (g.top - el.scrollTop) * 0.2;
  const left = el.scrollLeft + (g.left - el.scrollLeft) * 0.2;
  const close = Math.abs(g.top - top) < 0.5 && Math.abs(g.left - left) < 0.5;
  el.scrollTop = close ? g.top : top;
  el.scrollLeft = close ? g.left : left;
  // Whole pixels only, or an edge: the last bit goes in one move.
  const stuck = !close && el.scrollTop === was[0] && el.scrollLeft === was[1];
  if (stuck) {
    el.scrollTop = g.top;
    el.scrollLeft = g.left;
  }
  if (close || stuck) {
    glides.delete(el);
    return;
  }
  g.raf = requestAnimationFrame(() => step(g));
}

/** Scrolls `el` by (dx, dy), gliding there; further calls add to where it is going. */
export function glideBy(el: HTMLElement, dx: number, dy: number) {
  let g = glides.get(el);
  if (!g) {
    g = { el, top: el.scrollTop, left: el.scrollLeft, raf: 0 };
    glides.set(el, g);
    const started = g;
    g.raf = requestAnimationFrame(() => step(started));
  }
  g.top = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, g.top + dy));
  g.left = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, g.left + dx));
}

export function installSmoothScroll() {
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || !isNotch(e)) return;
      const t = e.target as Element | null;
      if (t?.closest('input, select, textarea, .cm-editor, canvas, [data-own-wheel]')) return;
      const lines = e.deltaMode === 1 ? 40 : 1;
      let dx = e.deltaX * lines;
      let dy = e.deltaY * lines;
      if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
      const el = scrollerFor(t, dx, dy);
      if (!el) return;
      e.preventDefault();
      glideBy(el, dx, dy);
    },
    { passive: false },
  );
  // A drag of the scrollbar, a key or a jump from code takes over: forget the glide.
  window.addEventListener('keydown', () => glides.forEach((g) => (cancelAnimationFrame(g.raf), glides.delete(g.el))), true);
}
