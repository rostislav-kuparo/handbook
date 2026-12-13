// One workspace: the sheet in the middle, documents behind a hairline at the
// left, one floating pill, everything else in Ctrl+K.
import { IconHelp, IconPlus, IconMore, IconNext, IconPrev, IconSave } from '../ui/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from 'prosemirror-view';
import { moreSteps, detectLangs, type Lang, type Step } from '../hand/phrases';
import { getHand, importSamples, resetHand, setNeatness, useHand } from '../hand/store';
import { platform } from '../platform';
import { getSettings, PENS, setSettings, useSettings, type Theme } from '../settings';
import { ask, decide, showHelp, showModal } from '../ui/overlay';
import { Palette, type Command } from '../ui/Palette';
import { addDocFile, createDoc, flushSave, getDocs, openDoc, refreshDocs, renameDoc, saveContent, titleOf, trashDoc, useDocs } from './docs';
import { Editor } from './Editor';
import { readIncoming } from './importing';
import { fontPx, geometry, printSvg, sheetPics, type SheetPic } from './pages';
import { Card, type CardKind } from './Cards';
import { blankFrom, inkCover, insertBlank, isLandscape, BlankSheetImage } from './blankUi';
import { isPdf, pdfPages } from './pdfTask';
import { docxPages, isDocx } from './docxTask';
import { photoHand } from '../onboarding/PhotoHand';
import { checkDoc, docPrompt, fileStem, GiveIn, headerMissing, workDialog, type GiveInChoice } from './work';
import { zip } from '../util/zip';
import { historyDialog } from './HistoryDialog';
import { AskPanel } from '../bridge/AskPanel';
import { answerTarget, isAnswer, pasteAnswer } from '../bridge/answerPaste';
import { pageAt, repaginate, sheetTops, type BlankSheet } from './paging';
import { closeSketch, insertSketch, useSketchEditing } from './sketch';
import { blankBefore, blobOf } from './blank';
import { SketchPanel } from './SketchPanel';
import { addDesk, clearDesk, getDesk as getDeskState, loadDesk, look, setSheetDesk, straighten, useDesk } from '../desk/desk';
import { DeskView, type DeskHandle } from '../desk/DeskView';
import { caretAtSheet, caretOnSheet } from './deskCaret';

const WELCOME = [
  'Печатайте — и лист сам станет рукописным: каждая буква ваша, и ни одна не повторяется.',
  '',
  'Ctrl+K — все команды: PDF, ручка, аккуратность, почерк, тема.',
  'Ctrl+B — документы. Ctrl и колёсико — ближе или дальше.',
  'Файлы почерка и документы прежнего Handbook можно просто перетащить в окно.',
];

const IMAGES = ['jpg', 'jpeg', 'png', 'webp'];

interface Props {
  onMore: (steps: Step[]) => void;
  onRestart: () => void;
}

const sheetsWord = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'лист' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'листа' : 'листов');

export function Workspace({ onMore, onRestart }: Props) {
  const docs = useDocs();
  const settings = useSettings();
  const hand = useHand();
  const desk = useDesk();
  const [busy, setBusy] = useState(0);
  const [mode, setMode] = useState<'sheet' | 'desk'>('sheet');
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState<SheetPic[] | null>(null);
  const [blanks, setBlanks] = useState<BlankSheet[]>([]);
  const [wides, setWides] = useState<number[]>([]);
  /** A long job of the sheet's own (reading a PDF): what it is doing. */
  const [working, setWorking] = useState<string | null>(null);
  const [count, setCount] = useState(1);
  const [sketchTick, setSketchTick] = useState(0);
  const sketchEditing = useSketchEditing();
  const [card, setCard] = useState<CardKind | null>(null);
  const [cornersOn, setCornersOn] = useState(false);
  useEffect(() => {
    const on = () => setSketchTick((t) => t + 1);
    window.addEventListener('hb-sketch', on);
    return () => window.removeEventListener('hb-sketch', on);
  }, []);
  // A newer version downloaded: it goes in when the window closes, or now.
  useEffect(() => {
    platform.updates?.onReady((version) =>
      decide(`Новая версия ${version} скачана — встанет при закрытии`, {
        ms: 20000,
        action: { label: 'Перезапустить', run: () => void flushSave().then(() => platform.updates!.install()) },
      }),
    );
  }, []);
  const deskRef = useRef<DeskHandle>(null);
  // The format: a task's own (landscape task, landscape sheets), else the desk's sheet, else upright.
  const firstBlank = blanks[0]?.attrs;
  const orientation = firstBlank ? (isLandscape(firstBlank) ? 'landscape' : 'portrait') : (desk.desk?.orientation ?? 'portrait');
  const letters = fontPx(settings.page);
  const geo = useMemo(() => geometry(orientation, letters), [orientation, letters]);
  const tops = useMemo(() => sheetTops(Math.max(1, count), wides, geo), [count, wides, geo]);
  const geoRef = useRef(geo);
  geoRef.current = geo;
  const [docsOpen, setDocsOpen] = useState<'hover' | 'pinned' | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const busyRef = useRef(0);
  busyRef.current = busy;
  /** Alt held: everything that can be pulled or opened shows («рентген»). */
  const [xray, setXray] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        e.preventDefault();
        if (!e.repeat) setXray(true);
      } else setXray(false);
    };
    const up = (e: KeyboardEvent) => e.key === 'Alt' && (e.preventDefault(), setXray(false));
    const off = () => setXray(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', off);
    window.addEventListener('pointerdown', off);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', off);
      window.removeEventListener('pointerdown', off);
    };
  }, []);
  /** Writing on the desk: where the caret is on its sheet. */
  const [deskCaret, setDeskCaret] = useState<ReturnType<typeof caretOnSheet>>(null);
  const editorFocused = () => !!document.activeElement?.closest('.ProseMirror');

  // ------------------------------------------------------------- documents
  useEffect(() => {
    void loadDesk();
    void (async () => {
      await refreshDocs();
      const { entries } = getDocs();
      let file = settings.lastDoc && entries.some((e) => e.file === settings.lastDoc) ? settings.lastDoc : entries[0]?.file;
      file ??= await createDoc('Первый лист', WELCOME);
      await openDoc(file);
    })().catch((err) => decide(String(err), { error: true }));
    const flush = () => void flushSave();
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (docs.current) setSettings({ lastDoc: docs.current });
  }, [docs.current]);

  const open = useCallback(async (file: string) => {
    try {
      await openDoc(file);
    } catch (err) {
      decide(String(err), { error: true });
    }
  }, []);

  const newDoc = useCallback(async () => {
    const file = await createDoc('Новый документ');
    await open(file);
    setDocsOpen('pinned');
    setRenaming(file);
  }, [open]);

  const [renaming, setRenaming] = useState<string | null>(null);

  // ----------------------------------------------------------------- camera
  const fit = () => Math.min(1.3, Math.max(0.35, ((scroller.current?.clientWidth ?? 1200) - 160) / geoRef.current.w));
  const [zoom, setZoom] = useState(() => settings.zoom ?? 1);
  const target = useRef(settings.zoom ?? 0);
  const anchor = useRef<number | null>(null);
  useEffect(() => {
    if (!target.current) {
      target.current = fit();
      setZoom(target.current);
    }
  }, []);
  // The camera eases to where it was sent; the point under the cursor stays put.
  const raf = useRef(0);
  const zoomTo = useCallback((z: number, atY?: number) => {
    target.current = Math.min(3, Math.max(0.35, z));
    anchor.current = atY ?? null;
    setSettings({ zoom: target.current });
    if (raf.current) return;
    const step = () => {
      setZoom((cur) => {
        const next = Math.abs(target.current - cur) < 0.002 ? target.current : cur + (target.current - cur) * 0.28;
        const el = scroller.current;
        if (el) {
          const y = anchor.current ?? el.clientHeight / 2;
          el.scrollTop = ((el.scrollTop + y) * next) / cur - y;
        }
        raf.current = next === target.current ? 0 : requestAnimationFrame(step);
        return next;
      });
    };
    raf.current = requestAnimationFrame(step);
  }, []);
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(target.current * Math.exp(-e.deltaY * 0.0018), e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  // A landscape desk makes the sheet landscape: the camera follows.
  const firstGeo = useRef(true);
  useEffect(() => {
    if (firstGeo.current) return void (firstGeo.current = false);
    zoomTo(fit());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  // ----------------------------------------------------------------- sheets
  // Another format: the sheets end elsewhere.
  useEffect(() => {
    if (viewRef.current) repaginate(viewRef.current);
  }, [geo]);

  // The sheets as pictures, for the desk; once every line is written.
  useEffect(() => {
    if (mode !== 'desk' || busy > 0) return;
    let alive = true;
    const t = setTimeout(() => {
      const v = viewRef.current;
      if (v) void sheetPics(v, geo, settings.ink).then((p) => alive && p && setPages(p));
    }, 60);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [mode, busy, geo, settings.ink, docs.doc, hand.fontVersion, sketchTick, blanks]);
  useEffect(() => setPage((p) => Math.min(p, Math.max(0, (pages?.length ?? 1) - 1))), [pages]);
  // On the desk, the caret shows on the photo while the editor has the keys; the desk follows it to its sheet.
  useEffect(() => {
    if (mode !== 'desk') return setDeskCaret(null);
    const track = () => {
      const v = viewRef.current;
      if (!v || !editorFocused()) return setDeskCaret(null);
      const c = caretOnSheet(v, geoRef.current, tops, wides);
      setDeskCaret(c);
      if (c) setPage((p) => (p === c.page ? p : c.page));
    };
    track();
    window.addEventListener('hb-sel', track);
    window.addEventListener('focusin', track);
    window.addEventListener('focusout', track);
    return () => {
      window.removeEventListener('hb-sel', track);
      window.removeEventListener('focusin', track);
      window.removeEventListener('focusout', track);
    };
  }, [mode, tops, wides]);

  // ------------------------------------------------------------------ desk
  const takePhoto = useCallback(async (bytes: Uint8Array, name: string, looked?: Awaited<ReturnType<typeof look>>, other?: { label: string; run: () => void }) => {
    try {
      const prev = getSettings().deskId;
      const { notes } = await addDesk(bytes, name, looked);
      setPage(0);
      setMode('desk');
      decide(notes.join(' · '), {
        action: other && {
          label: other.label,
          run: () => {
            // The desk there was before comes back.
            setSettings({ deskId: prev });
            if (prev) void loadDesk();
            else clearDesk();
            other.run();
          },
        },
      });
    } catch (err) {
      decide(err instanceof Error ? err.message : String(err), { error: true });
    }
  }, []);
  const takeBlank = useCallback(async (bytes: Uint8Array, name: string, undo?: { label: string; run: () => void }, note = '') => {
    const v = viewRef.current;
    if (!v) return;
    try {
      const attrs = await blankFrom(bytes, name);
      setMode('sheet');
      const before = v.state.doc;
      insertBlank(v, attrs);
      const after = v.state.doc;
      decide(note || `Задание — бланк на своём листе${isLandscape(attrs) ? ', альбомном' : ''}. Чертёж поверх: Ctrl+Shift+E`, {
        action: undo && {
          label: undo.label,
          run: () => {
            // Only if nothing was written meanwhile: the task taken out again.
            if (viewRef.current && viewRef.current.state.doc === after) {
              const cur = viewRef.current;
              cur.dispatch(cur.state.tr.replaceWith(0, cur.state.doc.content.size, before.content));
            }
            undo.run();
          },
        },
      });
    } catch (err) {
      decide(err instanceof Error ? err.message : String(err), { error: true });
    }
  }, []);
  /**
   * A picture: the program tells a desk from a task. A sheet lying in the
   * photo is a desk; a page filling the frame with printing on it (a
   * screenshot, a scan) is a task; a clean page filling the frame is a desk too.
   */
  const takeImage = useCallback(
    async (bytes: Uint8Array, name: string) => {
      try {
        const looked = await look(bytes, name);
        const lying = looked.a.found && !looked.a.found.scan;
        if (!lying && (await inkCover(bytes)) > 0.004) return takeBlank(bytes, name);
        if (!looked.a.found) return decide('На картинке не нашёлся лист бумаги', { error: true });
        // A photo of a printed task: the sheet straightened becomes the task (a clean one is a desk).
        const flat = await straighten(looked);
        if ((await inkCover(flat)) > 0.006) {
          return takeBlank(flat, name, { label: 'Это стол', run: () => void takePhoto(bytes, name, looked) }, 'Фото задания — лист выпрямлен и стал бланком');
        }
        await takePhoto(bytes, name, looked, { label: 'Это задание', run: () => void takeBlank(flat, name, undefined, 'Лист с фото выпрямлен и стал бланком') });
      } catch (err) {
        decide(err instanceof Error ? err.message : String(err), { error: true });
      }
    },
    [takeBlank, takePhoto],
  );
  const pickPhoto = useCallback(async () => {
    const f = await platform.dialog.openBin([{ name: 'Фото', extensions: IMAGES }]);
    if (f) await takePhoto(f.bytes, f.name);
  }, [takePhoto]);
  /** A photo for the shown sheet only: it lies on a desk of its own. */
  const pickSheetPhoto = useCallback(async () => {
    const f = await platform.dialog.openBin([{ name: 'Фото', extensions: IMAGES }]);
    if (!f || !docs.doc) return;
    try {
      const { desk: d, notes } = await addDesk(f.bytes, f.name, undefined, false);
      setSheetDesk(String(docs.doc.createdAt), page, d.id);
      decide(`Лист ${page + 1} — на своём столе. ${notes[0] ?? ''}`);
    } catch (err) {
      decide(err instanceof Error ? err.message : String(err), { error: true });
    }
  }, [docs.doc, page]);
  /** A task as PDF: each page a task on a sheet of its own, one after another. */
  const takePdf = useCallback(async (bytes: Uint8Array, name: string) => {
    if (!viewRef.current) return;
    const word = isDocx(name, bytes);
    const what = word ? 'Word' : 'PDF';
    const base = name.replace(/\.(pdf|docx|docm|dotx|dotm)$/i, '');
    try {
      setWorking(`Читаю ${what}…`);
      const pages = await (word ? docxPages : pdfPages)(bytes, (done, all) => setWorking(`Страницы задания: ${done} из ${all}`));
      setMode('sheet');
      for (const p of pages) insertBlank(viewRef.current!, await blankFrom(p.png, pages.length > 1 ? `${base} · ${p.page}` : base));
      const more = pages.length && pages[0].pages > pages.length ? ` (из ${pages[0].pages} взяты первые ${pages.length})` : '';
      decide(pages.length === 1 ? `Задание из ${what} — бланк на своём листе` : `Задание из ${what}: ${pages.length} ${sheetsWord(pages.length)}${more}`);
    } catch (err) {
      decide(`${what} не открылся: ${err instanceof Error ? err.message : String(err)}`, { error: true });
    } finally {
      setWorking(null);
    }
  }, []);
  const pickBlank = useCallback(async () => {
    const f = await platform.dialog.openBin([{ name: 'Задание', extensions: [...IMAGES, 'pdf', 'docx'] }]);
    if (!f) return;
    if (isPdf(f.name, f.bytes) || isDocx(f.name, f.bytes)) await takePdf(f.bytes, f.name);
    else await takeBlank(f.bytes, f.name);
  }, [takeBlank, takePdf]);
  /** «Заполнить с нейронкой» for the task before the caret. */
  const askAi = useCallback(() => {
    const v = viewRef.current;
    if (!v) return;
    const pos = blankBefore(v.state.doc, v.state.selection.from);
    if (pos === null) return decide('Сначала поставьте курсор под задание (или положите задание: перетащите картинку или PDF в окно)', { error: true });
    setMode('sheet');
    showModal((close) => <AskPanel view={v} pos={pos} onClose={close} />);
  }, []);
  /** A neural net's answer pasted under a task: laid onto it. */
  const onAnswer = useCallback((text: string) => {
    const v = viewRef.current;
    if (!v || !isAnswer(text)) return false;
    const pos = answerTarget(v);
    if (pos === null) return false;
    void pasteAnswer(v, text, pos).then(
      (r) => {
        const done = [r.drawings && `чертежей: ${r.drawings}`, r.notes && `надписей: ${r.notes}`].filter(Boolean).join(', ');
        if (!r.problems.length) return decide(`Ответ лёг на задание${done ? ` — ${done}` : ''}`);
        decide(`Ответ лёг на задание${done ? ` (${done})` : ''}, но есть ошибки: ${r.problems.length}`, {
          error: true,
          ms: 15000,
          action: { label: 'Копировать просьбу исправить', run: () => void (platform.copy ? platform.copy.text(r.fix!) : navigator.clipboard.writeText(r.fix!)).then(() => decide('Скопировано — вставьте в тот же чат')) },
        });
      },
      (err) => decide(`Ответ не разобрался: ${err instanceof Error ? err.message : String(err)}`, { error: true }),
    );
    return true;
  }, []);
  /** A drawing on the task before the caret (НаБланке), opened for its commands. */
  const blankSketch = useCallback(() => {
    const v = viewRef.current;
    if (!v) return;
    const pos = v.state.selection.from;
    const has = blankBefore(v.state.doc, pos);
    if (has === null) return decide('Сначала положите задание: перетащите картинку в окно или «Бланк…» в Ctrl+K', { error: true });
    setMode('sheet');
    insertSketch(v, 'OnBlank(40, 60)\nA = (0, 0)\nB = (40, 0)\nSegment(A, B)');
    decide('Щелчок по заданию, пока открыты команды, — вставит точку в мм');
  }, []);
  const toDesk = useCallback(() => {
    if (getDeskState().desk) setMode('desk');
    else void pickPhoto();
  }, [pickPhoto]);

  // ----------------------------------------------------------------- export
  const waitInk = async () => {
    if (busyRef.current > 0) {
      decide('Дописываю чернила…');
      await new Promise<void>((resolve) => {
        const t = setInterval(() => busyRef.current === 0 && (clearInterval(t), resolve()), 150);
      });
    }
  };
  const exportPhotos = useCallback(async () => {
    if (!docs.current || !viewRef.current || !deskRef.current) return;
    await waitInk();
    const sheets = await sheetPics(viewRef.current, geoRef.current, settings.ink);
    if (!sheets) return decide('Чернила ещё не готовы — попробуйте через секунду', { error: true });
    try {
      const jpgs = await deskRef.current.photos(sheets);
      const paths = await platform.dialog.savePages(titleOf(docs.current), 'jpg', jpgs);
      if (paths) decide(paths.length === 1 ? `Фото сохранено: ${paths[0].split(/[\\/]/).pop()}` : `Сохранено фото: ${paths.length}`);
    } catch (err) {
      decide(err instanceof Error ? err.message : String(err), { error: true });
    }
  }, [docs.current, settings.ink]);

  const exportPdf = useCallback(async () => {
    if (!docs.current) return;
    await waitInk();
    const v = viewRef.current;
    const sheets = v && (await sheetPics(v, geoRef.current, settings.ink));
    if (!sheets) return decide('Чернила ещё не готовы — попробуйте через секунду', { error: true });
    setPrintPages(sheets.map((s) => ({ svg: printSvg(s), turned: s.w > s.h !== geoRef.current.w > geoRef.current.h })));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await flushSave();
    const path = await platform.exportPdf(`${titleOf(docs.current)}.pdf`);
    setPrintPages(null);
    if (path) decide(`PDF сохранён: ${path.split(/[\\/]/).pop()}`);
  }, [docs.current, settings.ink]);
  const [printPages, setPrintPages] = useState<{ svg: string; turned: boolean }[] | null>(null);

  /** «Сдать работу»: PDF and photos of the sheets, named by the header, into a folder or one archive. */
  const giveIn = useCallback(async () => {
    if (!docs.current || !viewRef.current) return;
    if (await headerMissing()) return;
    const stem = fileStem(getSettings().header, titleOf(docs.current));
    const go = async (c: GiveInChoice) => {
      await waitInk();
      const v = viewRef.current;
      const sheets = v && (await sheetPics(v, geoRef.current, getSettings().ink));
      if (!sheets) return decide('Чернила ещё не готовы — попробуйте через секунду', { error: true });
      const files: { name: string; bytes: Uint8Array }[] = [];
      try {
        if (c.pdf && platform.pdfBytes) {
          setPrintPages(sheets.map((s) => ({ svg: printSvg(s), turned: s.w > s.h !== geoRef.current.w > geoRef.current.h })));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          await flushSave();
          try {
            files.push({ name: `${stem}.pdf`, bytes: new Uint8Array(await platform.pdfBytes()) });
          } finally {
            setPrintPages(null);
          }
        }
        if (c.photos && deskRef.current) {
          const jpgs = await deskRef.current.photos(sheets);
          jpgs.forEach((b, i) => files.push({ name: jpgs.length === 1 ? `${stem}.jpg` : `${stem}_${i + 1}.jpg`, bytes: b }));
        }
        const out = c.zip ? [{ name: `${stem}.zip`, bytes: zip(files) }] : files;
        const paths = await platform.dialog.saveFiles(out);
        if (paths) decide(paths.length === 1 ? `Сдано: ${paths[0].split(/[\\/]/).pop()}` : `Сдано файлов: ${paths.length}`);
      } catch (err) {
        decide(err instanceof Error ? err.message : String(err), { error: true });
      }
    };
    showModal((close) => <GiveIn stem={stem} hasDesk={!!getDeskState().desk} pdfOk={!!platform.pdfBytes} onGo={go} onClose={close} />);
  }, [docs.current]);

  // -------------------------------------------------------------- incoming
  const take = useCallback(
    async (name: string, text: string) => {
      try {
        const inc = readIncoming(name, text);
        if (inc.kind === 'hand') {
          await importSamples(inc.samples);
          decide(`Почерк дополнен из копии: ${inc.samples.length} букв`);
        } else if (inc.kind === 'doc2') {
          await open(await addDocFile(inc.title, inc.text));
          decide(`Документ «${inc.title}» добавлен`);
        } else {
          let last: string | null = null;
          for (const d of inc.docs) last = await createDoc(d.title, d.paragraphs, d.legacy, d.blank);
          if (inc.samples.length) await importSamples(inc.samples);
          if (last) await open(last);
          const tasks = inc.docs.filter((d) => d.blank).length;
          // The old backup's desks go to the gallery; the latest becomes the desk, when there is none here yet.
          let deskNote = '';
          const olds = [...(inc.desks ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
          let brought = 0;
          for (const [i, old] of olds.entries()) {
            try {
              const bytes = new Uint8Array(await blobOf(old.photo).arrayBuffer());
              const looked = await look(bytes, `${old.name}.jpg`);
              if (old.corners) looked.a = { ...looked.a, found: { confidence: 1, snapped: [false, false, false, false], ...looked.a.found, scan: false, corners: old.corners }, curved: null };
              if (!looked.a.found) continue;
              await addDesk(bytes, `${old.name}.jpg`, looked, i === 0 && !getSettings().deskId);
              brought++;
            } catch (err) {
              console.error(err);
            }
          }
          if (brought) deskNote = brought === 1 ? `стол «${olds[0].name}»` : `столов: ${brought}`;
          decide(
            [
              inc.docs.length ? `документов: ${inc.docs.length}` : '',
              tasks ? `с бланками: ${tasks}` : '',
              inc.samples.length ? `букв почерка: ${inc.samples.length}` : '',
              deskNote,
            ]
              .filter(Boolean)
              .join(', ')
              .replace(/^./, (c) => c.toUpperCase()) + ' — добавлено',
          );
        }
      } catch (err) {
        decide(err instanceof Error ? err.message : String(err), { error: true });
      }
    },
    [open],
  );
  useEffect(() => {
    const over = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && e.preventDefault();
    const drop = async (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      for (const f of e.dataTransfer.files) {
        if (f.type.startsWith('image/')) {
          await takeImage(new Uint8Array(await f.arrayBuffer()), f.name);
          continue;
        }
        if (f.type === 'application/pdf' || isPdf(f.name) || isDocx(f.name)) {
          await takePdf(new Uint8Array(await f.arrayBuffer()), f.name);
          continue;
        }
        await take(f.name, await f.text());
      }
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [take, takeImage, takePdf]);

  // --------------------------------------------------------------- commands
  const langs = useMemo<Lang[]>(() => {
    const fromLines = [...new Set(hand.lines.map((l) => l.lang).filter((l): l is Lang => l === 'ru' || l === 'uk' || l === 'en'))];
    return fromLines.length ? fromLines : detectLangs();
  }, [hand.lines]);

  const commands = useMemo<Command[]>(() => {
    const cur = docs.current;
    const counts = new Map<string, number>();
    for (const s of [...getHand().cut, ...getHand().imported]) counts.set(s.char, (counts.get(s.char) ?? 0) + 1);
    const themes: [Theme, string][] = [
      ['system', 'как в Windows'],
      ['light', 'светлая'],
      ['dark', 'тёмная'],
    ];
    return [
      { id: 'new', title: 'Новый документ', keys: 'Ctrl+N', run: newDoc },
      { id: 'sketch', title: 'Чертёж', keys: 'Ctrl+E', run: () => viewRef.current && (setMode('sheet'), insertSketch(viewRef.current)) },
      { id: 'blank', group: 'Бланк', title: 'Бланк — задание на своём листе…', run: pickBlank },
      { id: 'ask-ai', group: 'Бланк', title: 'Заполнить с нейронкой…', run: askAi },
      { id: 'blank-sketch', group: 'Бланк', title: 'Чертёж на бланке', keys: 'Ctrl+Shift+E', run: blankSketch },
      { id: 'pdf', title: 'Сохранить в PDF', keys: 'Ctrl+P', run: exportPdf },
      { id: 'card-sheet', group: 'Лист', title: 'Лист: бумага, буквы, ручка…', run: () => (setMode('sheet'), setCard('sheet')) },
      ...(desk.desk
        ? [
            { id: 'card-desk', group: 'Стол', title: 'Стол: новый, после принтера, потрёпанный…', run: () => (setMode('desk'), setCard('desk')) },
            { id: 'desk-corners', group: 'Стол', title: 'Уголки листа на фото вручную', run: () => (setMode('desk'), setCard('desk'), setCornersOn(true)) },
          ]
        : []),
      { id: 'desk', group: 'Стол', title: desk.desk ? (mode === 'desk' ? 'Вернуться к листу' : 'Показать на столе') : 'Положить на стол — выбрать фото…', keys: 'Ctrl+D', run: () => (mode === 'desk' ? setMode('sheet') : toDesk()) },
      ...(desk.desk
        ? [
            { id: 'desk-photo', group: 'Стол', title: 'Сохранить фото на столе', keys: 'Ctrl+Shift+S', run: () => (setMode('desk'), setTimeout(() => void exportPhotos(), 50)) },
            { id: 'desk-new', group: 'Стол', title: 'Другое фото стола…', run: pickPhoto },
            { id: 'desk-off', group: 'Стол', title: 'Убрать стол', run: () => (setMode('sheet'), clearDesk()) },
          ]
        : []),
      { id: 'docs', title: 'Документы', keys: 'Ctrl+B', run: () => setDocsOpen((o) => (o === 'pinned' ? null : 'pinned')) },
      ...(cur
        ? [
            { id: 'rename', title: 'Переименовать документ', run: () => (setDocsOpen('pinned'), setRenaming(cur)) },
            { id: 'reveal', title: 'Показать в папке', run: () => void platform.docs.reveal(cur) },
            {
              id: 'trash',
              title: 'Удалить документ',
              run: async () => {
                if (!(await ask('Удалить документ?', `«${titleOf(cur)}» уйдёт в корзину Windows — оттуда его можно вернуть.`, 'В корзину', { danger: true }))) return;
                await trashDoc(cur);
                const next = getDocs().entries[0]?.file ?? (await createDoc('Новый документ'));
                await open(next);
              },
            },
          ]
        : []),
      { id: 'open', title: 'Открыть файл…', keys: 'Ctrl+O', run: async () => {
          const f = await platform.dialog.open([{ name: 'Handbook', extensions: ['handbook', 'json', 'txt'] }]);
          if (f) await take(f.name, f.text);
        } },
      ...PENS.map((p) => ({ id: `pen-${p.color}`, group: 'Ручка', title: p.name + (settings.ink === p.color ? ' ✓' : ''), run: () => setSettings({ ink: p.color }) })),
      ...['Чистовик', 'Обычно', 'На коленке'].map((t, i) => ({
        id: `neat-${i}`,
        group: 'Аккуратность',
        title: t + (Math.round(hand.neatness) === i ? ' ✓' : ''),
        run: () => void setNeatness(i).then(() => decide(`Аккуратность: ${t.toLowerCase()}`)),
      })),
      { id: 'more', group: 'Почерк', title: 'Дописать строки (для редких букв)', run: () => onMore(moreSteps(langs, counts)) },
      { id: 'history', group: 'Документ', title: 'История версий…', run: async () => {
          await flushSave();
          historyDialog(viewRef.current);
        } },
      { id: 'work', group: 'Работа', title: 'Шапка и правила преподавателя…', run: () => workDialog(viewRef.current) },
      { id: 'work-check', group: 'Работа', title: 'Проверить по правилам', run: () => viewRef.current && checkDoc(viewRef.current) },
      { id: 'work-prompt', group: 'Работа', title: 'Скопировать запрос для чата (решить задания)', run: async () => {
          const text = docPrompt();
          try {
            if (platform.copy) await platform.copy.text(text);
            else await navigator.clipboard.writeText(text);
            decide('Запрос скопирован — вставьте его в чат вместе с заданиями');
          } catch {
            decide('Не удалось скопировать запрос', { error: true });
          }
        } },
      { id: 'give-in', group: 'Работа', title: 'Сдать работу…', keys: 'Ctrl+Shift+P', run: () => void giveIn() },
      { id: 'photo-hand', group: 'Почерк', title: 'Почерк по фото страницы…', run: () => void photoHand() },
      { id: 'restart', group: 'Почерк', title: 'Написать почерк заново', run: async () => {
          if (!(await ask('Написать почерк заново?', 'Нынешний почерк сохранится в отдельный файл рядом с программой, а вы напишете строки заново.', 'Заново'))) return;
          await resetHand();
          onRestart();
        } },
      ...themes.map(([t, name]) => ({ id: `theme-${t}`, group: 'Тема', title: name + (settings.theme === t ? ' ✓' : ''), run: () => setSettings({ theme: t }) })),
      { id: 'zoom-fit', group: 'Вид', title: 'Лист по ширине окна', keys: 'Ctrl+0', run: () => zoomTo(fit()) },
      { id: 'help', title: 'Справка', keys: 'F1', run: () => showHelp('Handbook 2', <Help />) },
    ];
  }, [docs.current, settings.ink, settings.theme, hand.neatness, langs, newDoc, exportPdf, exportPhotos, open, take, zoomTo, onMore, onRestart, desk.desk, mode, toDesk, pickPhoto, pickBlank, blankSketch, askAi, giveIn]);

  const palette = useCallback(() => showModal((close) => <Palette commands={commands} onClose={close} />), [commands]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'k') palette();
      else if (mod && k === 'b') setDocsOpen((o) => (o === 'pinned' ? null : 'pinned'));
      else if (mod && k === 'n') void newDoc();
      else if (mod && e.shiftKey && k === 'p') void giveIn();
      else if (mod && k === 'p') void exportPdf();
      else if (mod && e.shiftKey && k === 'e') blankSketch();
      else if (mod && k === 'e' && viewRef.current) (setMode('sheet'), insertSketch(viewRef.current));
      else if (mod && k === 'd') mode === 'desk' ? setMode('sheet') : toDesk();
      else if (mod && e.shiftKey && k === 's' && desk.desk) void exportPhotos();
      else if (mode === 'desk' && (e.key === 'PageDown' || (e.key === 'ArrowRight' && !editorFocused()))) setPage((p) => Math.min(p + 1, (pages?.length ?? 1) - 1));
      else if (mode === 'desk' && (e.key === 'PageUp' || (e.key === 'ArrowLeft' && !editorFocused()))) setPage((p) => Math.max(p - 1, 0));
      else if (e.key === 'Escape' && card) (setCard(null), setCornersOn(false));
      else if (mode === 'desk' && e.key === 'Escape' && !docsOpen) setMode('sheet');
      else if (mod && k === 'o') commands.find((c) => c.id === 'open')?.run();
      else if (mod && k === '0') zoomTo(fit());
      else if (mod && (k === '=' || k === '+')) zoomTo(target.current * 1.15);
      else if (mod && k === '-') zoomTo(target.current / 1.15);
      else if (e.key === 'F1') showHelp('Handbook 2', <Help />);
      else if (e.key === 'Escape' && sketchEditing) closeSketch();
      else if (e.key === 'Escape' && docsOpen) setDocsOpen(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [palette, newDoc, exportPdf, exportPhotos, commands, zoomTo, docsOpen, mode, toDesk, desk.desk, pages, sketchEditing, blankSketch, card, giveIn]);

  const title = docs.current ? titleOf(docs.current) : '';
  const docKey = docs.doc ? String(docs.doc.createdAt) : '';

  return (
    <div className={`ws${xray ? ' xray' : ''}`} style={{ ['--ink' as string]: settings.ink }}>
      <div className="titlebar">
        <span className="doc-name">{title}</span>
      </div>

      <div
        ref={scroller}
        className={`desk-scroll${mode === 'desk' ? ' away' : ''}`}
        onPointerDown={() => docsOpen === 'hover' && setDocsOpen(null)}
      >
        <div className="camera" style={{ zoom }}>
          <div
            className={`sheets${sketchEditing ? ' sketching' : ''}`}
            style={{
              width: geo.w,
              height: tops[count - 1] + (wides.includes(count - 1) ? Math.max(geo.h, geo.w) : geo.h),
              ['--fs' as string]: `${geo.fs}px`,
              ['--m-left' as string]: `${geo.left}px`,
              ['--m-top' as string]: `${geo.top}px`,
              ['--page-h' as string]: `${geo.perPage * geo.lh}px`,
              ['--wide-extra' as string]: `${Math.max(0, geo.h - geo.w)}px`,
              // How far a turned sheet's left edge is from the others' (it lies centred).
              ['--turn-shift' as string]: `${(geo.h - geo.w) / 2}px`,
            }}
            onPointerDown={(e) => {
              // While a drawing is edited, a click on a task gives that point there, in mm.
              if (sketchEditing && !(e.target as HTMLElement).closest('.sketch-panel')) {
                const host = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const k = host.width / geo.w;
                const x = (e.clientX - host.left) / k;
                const y = (e.clientY - host.top) / k;
                const at = pageAt(tops, y);
                const yIn = y - tops[at];
                // A sheet turned the other way lies in the middle of its place.
                const turned = wides.includes(at);
                const xIn = x - (turned ? (geo.w - geo.h) / 2 : 0);
                if (!blanks.some((b) => b.page === at) || yIn > (turned ? geo.w : geo.h) || xIn < 0) return;
                window.dispatchEvent(new CustomEvent('hb-pick', { detail: { x: xIn / (96 / 25.4), y: yIn / (96 / 25.4) } }));
                e.preventDefault();
                return;
              }
              // A click on the paper outside the text: on the margin — the sheet's card; elsewhere the caret goes to the nearest line.
              if (!(e.target as HTMLElement).closest('.sheet-text')) {
                e.preventDefault();
                const host = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const x = (e.clientX - host.left) / (host.width / geo.w);
                if (x < geo.left - 4 && !(e.target as HTMLElement).closest('.sheet.blank')) setCard('sheet');
                else viewRef.current?.focus();
              }
            }}
          >
            {Array.from({ length: count }, (_, i) => {
              const b = blanks.find((x) => x.page === i);
              // A wide drawing's sheet: landscape, in the middle of its place.
              const turned = wides.includes(i);
              const sw = turned ? geo.h : geo.w;
              const sh = turned ? geo.w : geo.h;
              return (
                <div
                  key={i}
                  className={`sheet ruling-${settings.page.ruling}${b ? ' blank' : ''}${turned ? ' turned' : ''}`}
                  style={{ top: tops[i], left: (geo.w - sw) / 2, width: sw, height: sh }}
                >
                  {b && <BlankSheetImage attrs={b.attrs} w={sw} h={sh} />}
                  {count > 1 && <span className="sheet-no">{i + 1}</span>}
                </div>
              );
            })}
            <div className="sheet-text" style={{ top: geo.top, left: geo.left, width: geo.w - geo.left - geo.right }}>
            {docs.doc && (
              <Editor
                key={docKey}
                docKey={docKey}
                seedOf={docKey}
                content={docs.doc.content}
                onChange={(json) => docs.current && saveContent(docs.current, json)}
                onBusy={setBusy}
                viewRef={(v) => (viewRef.current = v)}
                geo={() => geoRef.current}
                onAnswer={onAnswer}
                onLayout={(p) => {
                  setCount(p.pages);
                  setBlanks(p.blanks);
                  setWides(p.wides);
                }}
              />
            )}
            </div>
          </div>
        </div>
      </div>

      {sketchEditing && mode === 'sheet' && <SketchPanel key={sketchEditing.pos} />}
      {card && !(sketchEditing && mode === 'sheet') && (
        <Card
          kind={card}
          hasTask={!!pages?.[page]?.blank}
          corners={cornersOn}
          onCorners={() => setCornersOn((c) => !c)}
          onNewDesk={() => void pickPhoto()}
          onClose={() => (setCard(null), setCornersOn(false))}
          doc={docKey}
          page={page}
          pages={pages?.length ?? count}
          onSheetPhoto={() => void pickSheetPhoto()}
        />
      )}

      <div className={`desk-stage${mode === 'desk' ? ' shown' : ''}`} inert={mode !== 'desk'}>
        {desk.desk && (
          <DeskView
            ref={deskRef}
            pages={pages}
            page={page}
            geo={geo}
            ink={settings.ink}
            doc={docKey}
            corners={(cornersOn || xray) && mode === 'desk'}
            caret={deskCaret}
            onPick={(p) => viewRef.current && caretAtSheet(viewRef.current, geoRef.current, tops, wides, p)}
          />
        )}
        {desk.busy && <p className="desk-busy">{desk.busy}</p>}
      </div>
      {(working || (desk.busy && mode === 'sheet')) && <div className="desk-busy floating glass">{working ?? desk.busy}</div>}

      {printPages && (
        <div className="print-pages">
          <style>{`@page { size: ${geo.w > geo.h ? 'A4 landscape' : 'A4'}; margin: 0 } @page turned { size: ${geo.w > geo.h ? 'A4' : 'A4 landscape'}; margin: 0 }`}</style>
          {printPages.map(({ svg, turned }, i) => {
            const land = (geo.w > geo.h) !== turned;
            return (
              <img
                key={i}
                className={turned ? 'turned' : ''}
                style={{ width: land ? '297mm' : '210mm', height: land ? '210mm' : '297mm' }}
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
                alt=""
              />
            );
          })}
        </div>
      )}

      <div className="docs-edge" onPointerEnter={() => !docsOpen && setDocsOpen('hover')} />
      <aside
        className={`docs glass${docsOpen ? '' : ' hidden'}`}
        onPointerLeave={() => docsOpen === 'hover' && setDocsOpen(null)}
        aria-hidden={!docsOpen}
      >
        <h2>Документы</h2>
        <button className="btn" onClick={newDoc} style={{ marginBottom: 8 }}>
          + Новый
        </button>
        <ul>
          {docs.entries.map((e) => (
            <li key={e.file}>
              {renaming === e.file ? (
                <input
                  autoFocus
                  defaultValue={titleOf(e.file)}
                  onFocus={(ev) => ev.currentTarget.select()}
                  onBlur={async (ev) => {
                    const v = ev.currentTarget.value;
                    setRenaming(null);
                    try {
                      await renameDoc(e.file, v);
                    } catch (err) {
                      decide(err instanceof Error ? err.message : String(err), { error: true });
                    }
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter') ev.currentTarget.blur();
                    if (ev.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <button aria-current={e.file === docs.current} onClick={() => void open(e.file)} onDoubleClick={() => setRenaming(e.file)}>
                  <span>{titleOf(e.file)}</span>
                  <span className="when">{when(e.mtime)}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
        {platform.electron && (
          <button className="link" onClick={() => void platform.docs.reveal()}>
            папка документов
          </button>
        )}
      </aside>

      <nav className="pill glass" aria-label="Действия">
        <AddMenu
          items={[
            ['Новый документ', 'Ctrl N', () => void newDoc()],
            ['Чертёж', 'Ctrl E', () => viewRef.current && (setMode('sheet'), insertSketch(viewRef.current))],
            ['Задание — картинка, PDF или Word…', '', () => void pickBlank()],
            ['Фото стола…', '', () => void pickPhoto()],
            ['Почерк по фото страницы…', '', () => void photoHand()],
            ['Шапка работы…', '', () => workDialog(viewRef.current)],
            ['Сдать работу…', 'Ctrl Shift P', () => void giveIn()],
          ]}
        />
        <button onClick={palette} title="Все команды">
          Команды <kbd>Ctrl K</kbd>
        </button>
        <span className="sep" />
        <span className="seg" role="group" aria-label="Вид">
          <button className={mode === 'sheet' ? 'on' : ''} onClick={() => setMode('sheet')}>
            Лист
          </button>
          <button className={mode === 'desk' ? 'on' : ''} onClick={toDesk} title={desk.desk ? 'На столе (Ctrl+D)' : 'Выбрать фото стола с чистым листом'}>
            Стол
          </button>
        </span>
        {mode === 'desk' && (pages?.length ?? 0) > 1 && (
          <span className="pager">
            <button onClick={() => setPage((p) => Math.max(p - 1, 0))} disabled={page === 0} aria-label="Предыдущий лист" className="icon">
              <IconPrev />
            </button>
            {page + 1} / {pages!.length}
            <button onClick={() => setPage((p) => Math.min(p + 1, pages!.length - 1))} disabled={page >= pages!.length - 1} aria-label="Следующий лист" className="icon">
              <IconNext />
            </button>
          </span>
        )}
        <span className="sep" />
        {mode === 'desk' ? (
          <button onClick={() => void exportPhotos()} title="Сохранить фото на столе (Ctrl+Shift+S)">
            <IconSave /> Фото
          </button>
        ) : (
          <button onClick={() => void exportPdf()} title="Сохранить в PDF (Ctrl+P)">
            <IconSave /> PDF
          </button>
        )}
        <button onClick={() => setCard((c) => (c ? null : mode))} aria-label={mode === 'desk' ? 'Стол: вид листа, уголки' : 'Лист: бумага, буквы, ручка'} aria-pressed={!!card} className="icon">
          <IconMore />
        </button>
        {(busy > 0 || hand.building) && <span className="status-dot" title={hand.building ? 'Собираю почерк' : `Пишу чернилами: ${busy}`} />}
        <button onClick={() => showHelp('Handbook 2', <Help />)} aria-label="Справка" className="icon">
          <IconHelp />
        </button>
      </nav>
    </div>
  );
}

/** «+» in the pill: what can be added or started, in one place. */
function AddMenu({ items }: { items: [string, string, () => void][] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', off);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', off);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <span className="add-menu" ref={ref}>
      <button className="icon" aria-label="Добавить" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconPlus />
      </button>
      {open && (
        <div className="add-pop glass fade-fast" role="menu">
          {items.map(([name, keys, run]) => (
            <button
              key={name}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              {name}
              {keys && <kbd>{keys}</kbd>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function when(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('ru', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

function Help() {
  return (
    <>
      <p>Печатайте на листе — через мгновение текст становится вашим почерком. Документы сохраняются сами, обычными файлами в «Документы\Handbook».</p>
      <dl>
        <dt>Ctrl K</dt>
        <dd>все команды и настройки по названию: ручка, аккуратность, тема, почерк</dd>
        <dt>Ctrl B</dt>
        <dd>документы (или подведите мышь к левому краю окна)</dd>
        <dt>Ctrl колёсико</dt>
        <dd>ближе и дальше; Ctrl 0 — лист по ширине</dd>
        <dt>Ctrl P</dt>
        <dd>сохранить в PDF</dd>
        <dt>Ctrl N</dt>
        <dd>новый документ; двойной клик по названию — переименовать</dd>
        <dt>Ctrl E</dt>
        <dd>
          чертёж: команды в духе GeoGebra (A = (0, 0), Segment(A, B), Circle(O, 3)…), по одной на строку. Можно и просто напечатать ``` и Enter, или вставить
          команды из чата — программа сама поймёт, что это чертёж. Двойной клик по чертежу — поправить команды
        </dd>
        <dt>Ctrl D</dt>
        <dd>
          «Стол»: документ, написанный на фотографии чистого листа. Сфотографируйте пустой лист на столе и перетащите фото в окно — программа сама найдёт лист,
          поймёт, книжный он или альбомный, повторит размытость и шум камеры. Стрелки — листы, Ctrl Shift S — сохранить фото
        </dd>
        <dt>$ … $</dt>
        <dd>
          формула: напечатайте $F_1 = m\cdot a^2$ — на закрывающем $ она станет рукописной, с индексами, греческими буквами и знаками; Backspace сразу после — вернуть
          как было. Формулы из чата и с сайтов (KaTeX, MathJax, Википедия) при вставке становятся рукописными сами; определитель, матрица или система — отдельным
          чертежом
        </dd>
        <dt>Бланк</dt>
        <dd>
          задание (скрин, скан) — на своём листе, как его напечатает принтер; альбомное задание — альбомные листы. Ctrl Shift E — чертёж поверх задания: пока
          открыты команды, щелчок по заданию ставит туда начало, следующие щелчки вписывают точки в миллиметрах. На «Столе» задание печатается тонером на чистый лист
          с фото, чертёж — ручкой поверх
        </dd>
        <dt>Перетащить</dt>
        <dd>
          фото стола, задание, файл почерка или документ прежнего Handbook, текст .txt — программа сама поймёт, что это: лист, лежащий на столе, — стол; страница во
          весь кадр с печатью — задание
        </dd>
      </dl>
    </>
  );
}

