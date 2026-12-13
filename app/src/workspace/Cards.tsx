// The cards of the sheet and of the desk: what the program chose on top,
// the manual settings folded under «Вручную». Opened from ⋯ in the pill,
// a click on the sheet's margin, or Ctrl+K.
import { IconAgain, IconClose, IconHelp } from '../ui/icons';
import { useEffect, useState } from 'react';
import { chooseDesk, deskList, deskThumb, hasOwnDesk, hideDesk, setSheetDesk, sheetDeskId, useDesk, type DeskEntry } from '../desk/desk';
import { ask } from '../ui/overlay';
import { PENS, setSettings, useSettings, type PageChoice } from '../settings';
import { autoState, STATES, wearFor } from '../desk/look';
import type { WearSettings } from '../desk/wear';
import type { Realism } from '../hand/realism';
import { showHelp } from '../ui/overlay';

export type CardKind = 'sheet' | 'desk';

export function Card({ kind, hasTask, onClose, onNewDesk, onCorners, corners, doc, page, pages, onSheetPhoto }: {
  kind: CardKind;
  hasTask: boolean;
  onClose: () => void;
  onNewDesk: () => void;
  onCorners: () => void;
  corners: boolean;
  /** The document and its shown sheet (a sheet may lie on a desk of its own). */
  doc: string;
  page: number;
  pages: number;
  /** A photo file for this sheet only. */
  onSheetPhoto: () => void;
}) {
  return (
    <aside className="card-panel glass" aria-label={kind === 'sheet' ? 'Лист' : 'Стол'} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <header>
        <h2>{kind === 'sheet' ? 'Лист' : 'Стол'}</h2>
        <span>
          <button className="icon-btn" onClick={() => showHelp(kind === 'sheet' ? 'Лист' : 'Стол', kind === 'sheet' ? <SheetHelp /> : <DeskHelp />)} aria-label="Что здесь">
            <IconHelp />
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <IconClose />
          </button>
        </span>
      </header>
      {kind === 'sheet' ? (
        <SheetCard />
      ) : (
        <DeskCard hasTask={hasTask} onNewDesk={onNewDesk} onCorners={onCorners} corners={corners} doc={doc} page={page} pages={pages} onSheetPhoto={onSheetPhoto} />
      )}
    </aside>
  );
}

function Choice<T extends string>({ value, options, onPick }: { value: T; options: { id: T; name: string; note?: string }[]; onPick: (v: T) => void }) {
  return (
    <div className="choice" role="group">
      {options.map((o) => (
        <button key={o.id} className="chip" aria-pressed={o.id === value} onClick={() => onPick(o.id)}>
          {o.name}
          {o.note && <small>{o.note}</small>}
        </button>
      ))}
    </div>
  );
}

const SIZES: { id: PageChoice['size']; name: string }[] = [
  { id: 'small', name: 'Мельче' },
  { id: 'normal', name: 'Обычно' },
  { id: 'large', name: 'Крупнее' },
];
const RULINGS: { id: PageChoice['ruling']; name: string }[] = [
  { id: 'lines', name: 'Линейка' },
  { id: 'grid', name: 'Клетка' },
  { id: 'none', name: 'Чистый' },
];

function SheetCard() {
  const s = useSettings();
  const page = s.page;
  const set = (p: Partial<PageChoice>) => setSettings({ page: { ...page, ...p } });
  return (
    <>
      <section>
        <h3>Бумага</h3>
        <Choice value={page.ruling} options={RULINGS} onPick={(ruling) => set({ ruling })} />
      </section>
      <section>
        <h3>Буквы</h3>
        {page.ruling === 'grid' ? (
          <p className="soft">На клетке строка — две клетки</p>
        ) : (
          <Choice value={page.size} options={SIZES} onPick={(size) => set({ size })} />
        )}
      </section>
      <section>
        <h3>Ручка</h3>
        <div className="choice" role="group">
          {PENS.map((p) => (
            <button key={p.color} className="chip" aria-pressed={p.color === s.ink} onClick={() => setSettings({ ink: p.color })}>
              <i className="pen-dot" style={{ background: p.color }} />
              {p.name}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>Как от руки</h3>
        <div className="choice" role="group">
          {REALISM.map((r) => (
            <button key={r.id} className="chip" aria-pressed={s.realism[r.id]} onClick={() => setSettings({ realism: { ...s.realism, [r.id]: !s.realism[r.id] } })}>
              {r.name}
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

const REALISM: { id: keyof Realism; name: string }[] = [
  { id: 'fatigue', name: 'Рука устаёт' },
  { id: 'pens', name: 'Ручки меняются' },
  { id: 'fixes', name: 'Изредка зачёркнуто' },
];

type Manual = Partial<WearSettings>;

function DeskCard({ hasTask, onNewDesk, onCorners, corners, doc, page, pages, onSheetPhoto }: {
  hasTask: boolean;
  onNewDesk: () => void;
  onCorners: () => void;
  corners: boolean;
  doc: string;
  page: number;
  pages: number;
  onSheetPhoto: () => void;
}) {
  const { deskLook, shots } = useSettings();
  const [open, setOpen] = useState(Object.keys(deskLook.manual).length > 0);
  const { state, wear } = wearFor(deskLook, hasTask);
  const auto = autoState(hasTask);
  const setManual = (m: Manual) => setSettings({ deskLook: { ...deskLook, manual: { ...deskLook.manual, ...m } } });
  return (
    <>
      <section>
        <h3>Лист</h3>
        <Choice
          value={state}
          options={STATES.map((st) => ({ ...st, note: st.id === auto && deskLook.state === null ? 'сам' : undefined }))}
          onPick={(id) => setSettings({ deskLook: { state: id === auto ? null : id, manual: {} } })}
        />
      </section>
      <section>
        <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Вручную
        </button>
        {open && (
          <div className="manual">
            <Range label="Потёртости" value={wear.on ? wear.smudge : 0} max={2} onChange={(v) => setManual({ on: v > 0 || wear.holes, smudge: v })} />
            <Range label="Складки" value={wear.folds} max={2} onChange={(v) => setManual({ folds: v })} />
            <Range label="Стёртые линии" value={wear.erasers} max={3} step={1} onChange={(v) => setManual({ on: true, erasers: v })} />
            <label className="check">
              <input type="checkbox" checked={wear.on && wear.holes} onChange={(e) => setManual({ on: wear.on || e.target.checked, holes: e.target.checked })} />
              Следы иглы циркуля
            </label>
            <label className="check">
              <input type="checkbox" checked={wear.sharp} onChange={(e) => setManual({ sharp: e.target.checked })} />
              Резкий сгиб
            </label>
            {hasTask && (
              <div className="row">
                <span>Принтер</span>
                <Choice
                  value={wear.printer}
                  options={[
                    { id: 'new', name: 'Новый' },
                    { id: 'usual', name: 'Обычный' },
                    { id: 'tired', name: 'Уставший' },
                  ]}
                  onPick={(printer) => setManual({ printer })}
                />
              </div>
            )}
            <div className="row">
              <button className="chip" onClick={() => setManual({ seed: wear.seed + 1 })}>
                <IconAgain /> другие следы
              </button>
              {hasTask && (
                <button className="chip" onClick={() => setManual({ printerSeed: wear.printerSeed + 1 })}>
                  <IconAgain /> другой принтер
                </button>
              )}
              {Object.keys(deskLook.manual).length > 0 && (
                <button className="link" onClick={() => setSettings({ deskLook: { ...deskLook, manual: {} } })}>
                  как было
                </button>
              )}
            </div>
          </div>
        )}
      </section>
      <section>
        <h3>Фото</h3>
        <div className="choice">
          <button className="chip" aria-pressed={corners} onClick={onCorners}>
            Уголки листа
          </button>
          <button className="chip" onClick={onNewDesk}>
            Другое фото…
          </button>
          <button className="chip" aria-pressed={shots} onClick={() => setSettings({ shots: !shots })}>
            Каждый лист — свой снимок
          </button>
        </div>
      </section>
      {pages > 1 && (
        <section>
          <h3>Лист {page + 1}</h3>
          <div className="choice">
            <button className="chip" aria-pressed={!hasOwnDesk(doc, page)} onClick={() => setSheetDesk(doc, page, null)}>
              Как все
            </button>
            <button className="chip" aria-pressed={hasOwnDesk(doc, page)} onClick={onSheetPhoto}>
              Своё фото…
            </button>
          </div>
        </section>
      )}
      <Gallery doc={doc} page={page} pages={pages} />
    </>
  );
}

/** The desks one has had: a click lays the documents on it; «этот лист» — only the shown sheet. */
function Gallery({ doc, page, pages }: { doc: string; page: number; pages: number }) {
  const { desk, tick } = useDesk();
  const [list, setList] = useState<DeskEntry[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void deskList().then(async (l) => {
      if (!alive) return;
      setList(l);
      for (const e of l) {
        const url = await deskThumb(e.id).catch(() => null);
        if (alive && url) setThumbs((t) => ({ ...t, [e.id]: url }));
      }
    });
    return () => {
      alive = false;
    };
  }, [tick, desk?.id]);
  if (list.length < 2) return null;
  const onSheet = sheetDeskId(doc, page);
  return (
    <section>
      <h3>Столы</h3>
      <div className="gallery">
        {list.map((e) => (
          <figure key={e.id} className={e.id === onSheet ? 'on' : ''}>
            <button className="thumb" onClick={() => void chooseDesk(e.id)} aria-label={`Стол «${e.name}» для всех листов`}>
              {thumbs[e.id] ? <img src={thumbs[e.id]} alt="" /> : <span />}
            </button>
            <figcaption>
              {pages > 1 && (
                <button className="link" onClick={() => setSheetDesk(doc, page, e.id)}>
                  этому листу
                </button>
              )}
              <button
                className="link"
                aria-label="Убрать из столов"
                onClick={async () => {
                  if (await ask('Убрать стол?', `«${e.name}» пропадёт из списка столов. Само фото остаётся в папке программы.`, 'Убрать')) await hideDesk(e.id);
                }}
              >
                убрать
              </button>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function Range({ label, value, max, step = 0.1, onChange }: { label: string; value: number; max: number; step?: number; onChange: (v: number) => void }) {
  return (
    <label className="range">
      <span>{label}</span>
      <input type="range" min={0} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function SheetHelp() {
  return (
    <dl>
      <dt>Бумага</dt>
      <dd>линейка, клетка (строка — две клетки) или чистый лист; на столе и в PDF — так же</dd>
      <dt>Буквы</dt>
      <dd>размер почерка; строки линейки идут под ним</dd>
      <dt>Ручка</dt>
      <dd>цвет и вид: шариковая, гелевая, карандаш — на столе пишут по-разному</dd>
      <dt>Рука устаёт</dt>
      <dd>
        документ пишется «подходами» (новое задание — новый подход): к концу подхода буквы чуть крупнее, наклон и строка плывут, после перерыва снова ровно
      </dd>
      <dt>Ручки меняются</dt>
      <dd>иногда следующий подход написан другой ручкой того же цвета, а паста на несколько строк бледнеет — как у настоящей ручки</dd>
      <dt>Изредка зачёркнуто</dt>
      <dd>примерно раз в полтора листа начало слова написано неверно, зачёркнуто, а рядом — правильно. Только в обычном тексте, не в формулах</dd>
    </dl>
  );
}

function DeskHelp() {
  return (
    <dl>
      <dt>Новый / После принтера / Потрёпанный</dt>
      <dd>
        как выглядит лист: программа выбирает сама (лист с заданием вышел из принтера, чистый — новый). «Потрёпанный» — складки, потёртости графита, стёртые
        линии, следы иглы, уставший принтер
      </dd>
      <dt>Вручную</dt>
      <dd>каждое по отдельности поверх выбранного; ↺ — те же настройки, другие следы</dd>
      <dt>Уголки листа</dt>
      <dd>если программа нашла лист неточно: потяните уголки прямо на фото (или зажмите Alt — покажется всё, что можно потянуть)</dd>
      <dt>Каждый лист — свой снимок</dt>
      <dd>
        листы сняты чуть по-разному, как настоящие: другой наклон и кадр, свет и баланс белого, иногда тень руки или телефона, редкая вспышка, свой шум и сжатие
      </dd>
      <dt>Лист N: своё фото</dt>
      <dd>этот лист лежит на другом столе (своё фото), остальные — на общем</dd>
      <dt>Столы</dt>
      <dd>все фото столов, что были: щелчок — положить документ на этот стол, «этому листу» — только показанный лист. «Убрать» убирает из списка, файл остаётся</dd>
      <dt>Камера</dt>
      <dd>Ctrl и колёсико — ближе к месту под мышью, колёсико и перетаскивание — двигать, двойной щелчок — всё фото. Щелчок по листу ставит туда курсор — можно печатать прямо на столе</dd>
    </dl>
  );
}
