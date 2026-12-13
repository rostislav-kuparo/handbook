// The task on its sheet on screen, as the printer will put it.
import { useEffect, useState } from 'react';
import { blankRect, tonerPicture, type BlankAttrs } from './blank';

export { blankFrom, inkCover, insertBlank, isLandscape } from './blank';

export function BlankSheetImage({ attrs, w, h }: { attrs: BlankAttrs; w: number; h: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void tonerPicture(attrs).then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [attrs]);
  const r = blankRect(attrs, w, h);
  return src ? <img className="blank-img" src={src} alt="" draggable={false} style={{ left: r.x, top: r.y, width: r.w, height: r.h }} /> : null;
}
