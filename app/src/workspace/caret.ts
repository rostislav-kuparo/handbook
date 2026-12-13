// The caret is ours: a bar that glides from place to place (the system one
// jumps) and blinks by fading. It stands where the editor's own caret would,
// over the ink, and steps aside while text is selected or the editor is away.
import { Plugin } from 'prosemirror-state';

export function caretPlugin(): Plugin {
  return new Plugin({
    view(view) {
      const host = view.dom.parentElement!;
      const bar = document.createElement('div');
      bar.className = 'caret';
      bar.setAttribute('aria-hidden', 'true');
      host.append(bar);
      let raf = 0;
      let first = true;
      // The window away (another program in front): no caret, as with the system one.
      let away = false;

      const place = () => {
        raf = 0;
        const { selection } = view.state;
        const focused = view.hasFocus();
        if (!focused || !selection.empty || away) {
          bar.classList.remove('on');
          first = true;
          return;
        }
        let c: { left: number; top: number; bottom: number };
        try {
          c = view.coordsAtPos(selection.head, 1);
        } catch {
          return;
        }
        const r = host.getBoundingClientRect();
        const k = r.width / Math.max(1, host.offsetWidth) || 1;
        const fs = parseFloat(getComputedStyle(view.dom).fontSize) || 21;
        const mid = ((c.top + c.bottom) / 2 - r.top) / k;
        const h = fs * 1.15;
        const x = (c.left - r.left) / k;
        // The first time it shows it appears where it is, after that it glides.
        bar.classList.toggle('glide', !first);
        bar.style.transform = `translate(${x.toFixed(2)}px, ${(mid - h * 0.55).toFixed(2)}px)`;
        bar.style.height = `${h.toFixed(1)}px`;
        bar.classList.add('on');
        // Moving restarts the blink: a caret that moves is never caught half-faded.
        bar.classList.remove('blink');
        void bar.offsetWidth;
        bar.classList.add('blink');
        first = false;
      };
      const schedule = () => {
        if (!raf) raf = requestAnimationFrame(place);
      };
      const onFocus = () => schedule();
      const onWin = (e: FocusEvent) => {
        away = e.type === 'blur';
        schedule();
      };
      window.addEventListener('blur', onWin);
      window.addEventListener('focus', onWin);
      view.dom.addEventListener('focus', onFocus);
      view.dom.addEventListener('blur', onFocus);
      window.addEventListener('resize', schedule);
      const ro = new ResizeObserver(schedule);
      ro.observe(host);
      schedule();
      return {
        update() {
          schedule();
        },
        destroy() {
          cancelAnimationFrame(raf);
          view.dom.removeEventListener('focus', onFocus);
          view.dom.removeEventListener('blur', onFocus);
          window.removeEventListener('resize', schedule);
          window.removeEventListener('blur', onWin);
          window.removeEventListener('focus', onWin);
          ro.disconnect();
          bar.remove();
        },
      };
    },
  });
}
