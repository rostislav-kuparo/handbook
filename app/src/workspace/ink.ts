// Live ink: every paragraph is written by the core in the person's hand,
// with the line breaks the editor made, and laid over the (then invisible)
// text. While a paragraph is being typed it shows the hand font; a moment
// after typing stops the ink fades in. Only changed paragraphs are rewritten.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { engine, type ParagraphRender } from '../engine/client';
import { fallbackWidths } from '../hand/fallback';
import { inkEntry, inkSvgGapped, LINE_HEIGHT_EM, type InkEntry } from '../hand/inkSvg';
import { pagingKey } from './paging';
import { getHand, subscribeHand } from '../hand/store';
import { charStylesOf } from './math';
import { getSettings, subscribeSettings } from '../settings';
import { fixFor, linePlan, lookSig, PLAIN_LOOK, strikePath, wordSpans, type LineLook } from '../hand/realism';

export const inkKey = new PluginKey('ink');

/** Paragraph key → its ink. Kept while the program runs (switching documents back is instant). */
const cache = new Map<string, InkEntry>();
/** What each editor's ink depends on besides the text (for reading the ink back out). */
const contexts = new WeakMap<EditorView, { seed: number; width: number; fs: number }>();

/** Every paragraph's DOM node with its ink (null while not yet written), in order. */
export function inkOf(view: EditorView): { dom: HTMLElement; text: string; ink: InkEntry | null }[] {
  const ctx = contexts.get(view);
  if (!ctx) return [];
  return paragraphs(view.state, ctx).map((p) => ({
    dom: view.nodeDOM(p.pos) as HTMLElement,
    text: p.text,
    ink: p.text ? (cache.get(p.key) ?? null) : null,
  }));
}
const MAX_CACHE = 4000;

interface Para {
  pos: number;
  text: string;
  key: string;
  seen: Record<string, number>;
  /** Indices: size and raise of every character; null: all plain. */
  styles: { scales: number[]; shifts: number[] } | null;
}

/** Each paragraph with what its ink depends on: text, words before it, width, hand, document. */
function paragraphs(state: EditorState, ctx: { seed: number; width: number }): Para[] {
  const total = new Map<string, number>();
  const out: Para[] = [];
  const hand = getHand().fontVersion;
  const fixes = getSettings().realism.fixes ? 'F' : '';
  state.doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph') return;
    const text = node.textContent;
    const words = text.split(/\s+/).filter(Boolean);
    const seen: Record<string, number> = {};
    for (const w of words) if (!(w in seen)) seen[w] = total.get(w) ?? 0;
    for (const w of words) total.set(w, (total.get(w) ?? 0) + 1);
    const seenKey = Object.values(seen).some((v) => v > 0) ? JSON.stringify(seen) : '';
    const styles = charStylesOf(node);
    out.push({ pos, text, seen, styles, key: `${hand}${fixes}|${ctx.width.toFixed(0)}|${ctx.seed}|${seenKey}|${styles?.sig ?? ''}|${text}` });
  });
  return out;
}

/**
 * Each paragraph's lines' looks (a tired hand, another pen), by its position:
 * the document's lines counted in order, a task starting a new sitting.
 */
function looksOf(state: EditorState, ctx: { seed: number; width: number }): Map<number, LineLook[]> {
  const { realism, ink } = getSettings();
  const out = new Map<number, LineLook[]>();
  if (!realism.fatigue && !realism.pens) return out;
  const counts: { pos: number; n: number }[] = [];
  const starts = new Set<number>();
  let total = 0;
  const paras = new Map(paragraphs(state, ctx).map((p) => [p.pos, p]));
  state.doc.forEach((node, pos) => {
    if (node.type.name === 'blank') starts.add(total);
    if (node.type.name !== 'paragraph') return;
    const p = paras.get(pos);
    const e = p?.text ? cache.get(p.key) : undefined;
    const n = e ? Math.max(e.lines.length, e.breaks.length + 1) : 1;
    counts.push({ pos, n });
    total += n;
  });
  const plan = linePlan(ctx.seed, total, starts, ink, realism);
  let i = 0;
  for (const c of counts) {
    out.set(c.pos, plan.slice(i, i + c.n));
    i += c.n;
  }
  return out;
}

/** Each paragraph's lines' looks for the sheets (by the paragraph's position). */
export function lineLooks(view: EditorView): Map<number, LineLook[]> {
  const ctx = contexts.get(view);
  return ctx ? looksOf(view.state, ctx) : new Map();
}

const looked = new Map<string, string>();

/** Each written paragraph's line breaks (by its position), as the ink was written. */
export function inkBreaks(view: EditorView): Map<number, number[]> {
  const ctx = contexts.get(view);
  const out = new Map<number, number[]>();
  if (!ctx) return out;
  for (const p of paragraphs(view.state, ctx)) {
    const e = p.text ? cache.get(p.key) : undefined;
    if (e) out.set(p.pos, e.breaks);
  }
  return out;
}

/** Where the editor broke the paragraph's lines: text offsets of each new line. */
export function measureBreaks(view: EditorView, pos: number, text: string): number[] {
  const dom = view.nodeDOM(pos) as HTMLElement | null;
  if (!dom) return [];
  const zoom = dom.getBoundingClientRect().height / Math.max(1, dom.offsetHeight) || 1;
  const lh = parseFloat(getComputedStyle(dom).fontSize) * LINE_HEIGHT_EM * zoom;
  const out: number[] = [];
  let top = view.coordsAtPos(pos + 1, 1).top;
  for (let i = 1; i < text.length; i++) {
    const t = view.coordsAtPos(pos + 1 + i, 1).top;
    if (t - top > lh * 0.5) {
      out.push(i);
      top = t;
    }
  }
  return out;
}

/** One line's ink, written alone (its baseline as a first line's), kept by everything it depends on. */
interface LineInk {
  d: string;
  fallback: ParagraphRender['fallback'];
}
const lineCache = new Map<string, LineInk>();
const MAX_LINES = 20000;

const hashText = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};

/** Path data (M, Q, Z with x y pairs only, as the core writes it) moved `dy` down. */
const shiftPath = (d: string, dy: number) => (dy ? d.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x, y) => `${x} ${(Number(y) + dy).toFixed(1)}`) : d);

/**
 * A line with a false start: the start of a word, crossed out, then the word.
 * Null when it would not fit the line or the words cannot be told apart in the ink.
 */
async function fixedLine(
  line: string,
  fx: { word: number; typo: string },
  ctx: { seed: number; width: number },
  seen: Record<string, number>,
  hand: ReturnType<typeof getHand>,
): Promise<LineInk | null> {
  const words = [...line.matchAll(/\S+/g)];
  const at = words[fx.word]?.index;
  if (at === undefined) return null;
  const text = `${line.slice(0, at)}${fx.typo} ${line.slice(at)}`;
  const r = await engine.renderParagraph(text, ctx.width * 1.6, LINE_HEIGHT_EM * 1000, (ctx.seed ^ hashText(line)) >>> 0, fallbackWidths(text, (c) => hand.written.has(c)), {
    breaks: [],
    seen,
  });
  if (r.fallback.length) return null;
  const d = r.lineD.flat().map((p) => p.d).join('');
  const spans = wordSpans(d);
  if (spans.length !== text.split(/\s+/).filter(Boolean).length || spans[spans.length - 1][1] > ctx.width * 0.995) return null;
  const [x0, x1] = spans[fx.word];
  return { d: d + strikePath(x0, x1, hashText(text) ^ ctx.seed), fallback: [] };
}

/**
 * A paragraph written line by line: the core's time grows faster than the
 * text, and a line not changed by an edit is taken as it was. Each line is
 * written alone and moved to its place; its letters' variants still come
 * from its words, and words met before (in earlier lines too) count as seen.
 * Stops early (null) when `stop` says the text has changed meanwhile.
 */
async function renderLines(
  text: string,
  breaks: number[],
  ctx: { seed: number; width: number },
  seen: Record<string, number>,
  styles: { scales: number[]; shifts: number[] } | null,
  hand: ReturnType<typeof getHand>,
  stop: () => boolean,
  fixes = false,
): Promise<ParagraphRender | null> {
  // Code point index of every UTF-16 offset (the styles go by code points).
  const cpAt: number[] = [];
  let cp = 0;
  for (let i = 0; i < text.length; i++) {
    cpAt[i] = cp;
    const c = text.charCodeAt(i);
    if (!(c >= 0xd800 && c < 0xdc00)) cp++;
  }
  cpAt[text.length] = cp;
  const starts = [0, ...breaks];
  const counts = new Map<string, number>(Object.entries(seen));
  const lineD: ParagraphRender['lineD'] = [];
  const fallback: ParagraphRender['fallback'] = [];
  for (let j = 0; j < starts.length; j++) {
    if (stop()) return null;
    const from = starts[j];
    const to = starts[j + 1] ?? text.length;
    const line = text.slice(from, to);
    const words = line.split(/\s+/).filter(Boolean);
    const lineSeen: Record<string, number> = {};
    for (const w of words) if (!(w in lineSeen)) lineSeen[w] = counts.get(w) ?? 0;
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    const st = styles && { scales: styles.scales.slice(cpAt[from], cpAt[to]), shifts: styles.shifts.slice(cpAt[from], cpAt[to]) };
    const seenSig = Object.values(lineSeen).some((v) => v > 0) ? JSON.stringify(lineSeen) : '';
    // Now and then a started word crossed out (not in formulas).
    const fx = fixes && !st ? fixFor(line, ctx.seed, (c) => hand.written.has(c)) : null;
    const key = `${hand.fontVersion}|${ctx.width.toFixed(0)}|${ctx.seed}|${seenSig}|${st ? st.scales.join(',') + '/' + st.shifts.join(',') : ''}|${fx ? `${fx.word}:${fx.typo}` : ''}|${line}`;
    let ink = lineCache.get(key);
    if (!ink && fx) ink = (await fixedLine(line, fx, ctx, lineSeen, hand)) ?? undefined;
    if (ink && fx) lineCache.set(key, ink);
    if (!ink && line.trim()) {
      // Room enough that the core never breaks a line the editor kept whole.
      const r = await engine.renderParagraph(line, ctx.width * 1.6, LINE_HEIGHT_EM * 1000, (ctx.seed ^ hashText(line)) >>> 0, fallbackWidths(line, (c) => hand.written.has(c)), {
        breaks: [],
        seen: lineSeen,
        ...(st ? st : {}),
      });
      ink = { d: r.lineD.flat().map((p) => p.d).join(''), fallback: r.fallback };
      lineCache.set(key, ink);
      if (lineCache.size > MAX_LINES) lineCache.delete(lineCache.keys().next().value!);
    }
    const dy = j * LINE_HEIGHT_EM * 1000;
    lineD.push(ink?.d ? [{ color: 0, d: shiftPath(ink.d, dy) }] : []);
    for (const f of ink?.fallback ?? []) fallback.push({ ...f, line: j, y: f.y + dy });
  }
  const d = lineD.flat().map((p) => p.d).join('');
  return { width: ctx.width, height: starts.length * LINE_HEIGHT_EM * 1000, lines: starts.length, d, lineD, missing: [], fallback };
}

export interface InkOptions {
  seed: number;
  onBusy: (pending: number) => void;
}

export function inkPlugin(opts: InkOptions): Plugin {
  const ctx = { seed: opts.seed, width: 0, fs: 21 };
  return new Plugin({
    key: inkKey,
    props: {
      decorations(state) {
        if (!ctx.width || getHand().fontVersion === 0) return DecorationSet.empty;
        const decos: Decoration[] = [];
        const inside = pagingKey.getState(state)?.inside;
        const fs = ctx.fs;
        const looks = looksOf(state, ctx);
        for (const p of paragraphs(state, ctx)) {
          const entry = p.text ? cache.get(p.key) : undefined;
          if (!entry) continue;
          // A sheet ends inside it: the lines after go onto the next sheet.
          const gaps = inside?.get(p.pos)?.map((g) => ({ line: g.line, units: (g.h / fs) * 1000 }));
          const own = looks.get(p.pos)?.filter((l) => l !== PLAIN_LOOK);
          const sig = own?.length ? lookSig(looks.get(p.pos)!) : '';
          const wkey = `${p.key}#${gaps?.map((g) => `${g.line}:${g.units.toFixed(0)}`).join(',') ?? ''}#${sig}`;
          let svg = gaps?.length || sig ? looked.get(wkey) : entry.svg;
          if (svg === undefined) {
            svg = inkSvgGapped(entry, gaps ?? [], sig ? looks.get(p.pos) : undefined);
            looked.set(wkey, svg);
            if (looked.size > 3000) looked.delete(looked.keys().next().value!);
          }
          const node = state.doc.nodeAt(p.pos)!;
          decos.push(Decoration.node(p.pos, p.pos + node.nodeSize, { class: 'inked' }));
          decos.push(
            Decoration.widget(
              p.pos + 1,
              () => {
                const el = document.createElement('span');
                el.className = 'ink';
                el.contentEditable = 'false';
                el.innerHTML = svg;
                return el;
              },
              { side: -1, key: wkey, ignoreSelection: true },
            ),
          );
        }
        return DecorationSet.create(state.doc, decos);
      },
    },
    view(view) {
      contexts.set(view, ctx);
      let timer: number | undefined;
      let running = false;
      let again = false;
      let alive = true;

      const units = () => {
        const fs = parseFloat(getComputedStyle(view.dom).fontSize) || 21;
        ctx.fs = fs;
        return (view.dom.clientWidth / fs) * 1000;
      };

      const run = async () => {
        if (running) {
          again = true;
          return;
        }
        running = true;
        try {
          do {
            again = false;
            const hand = getHand();
            if (hand.fontVersion === 0) break;
            // The hand font must be in place: the breaks are measured in it.
            await document.fonts.ready;
            ctx.width = units();
            const todo = paragraphs(view.state, ctx).filter((p) => p.text && !cache.has(p.key));
            opts.onBusy(todo.length);
            for (const [i, want] of todo.entries()) {
              if (!alive || again) break;
              // The text may have moved while the last one was written: find it again.
              const p = paragraphs(view.state, ctx).find((q) => q.key === want.key);
              if (!p) continue;
              const breaks = measureBreaks(view, p.pos, p.text);
              try {
                const r = await renderLines(p.text, breaks, ctx, p.seen, p.styles, hand, () => !alive || again, getSettings().realism.fixes);
                if (!r) break;
                cache.set(p.key, inkEntry(r, ctx.width, breaks));
                if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
              } catch (err) {
                console.error(err);
              }
              opts.onBusy(todo.length - i - 1);
              if (alive) view.dispatch(view.state.tr.setMeta(inkKey, 'ink').setMeta('addToHistory', false));
            }
          } while (again && alive);
        } finally {
          running = false;
          if (alive) opts.onBusy(paragraphs(view.state, ctx).filter((p) => p.text && !cache.has(p.key)).length);
        }
      };
      const schedule = (ms = 220) => {
        clearTimeout(timer);
        timer = window.setTimeout(() => void run(), ms);
      };
      // A new font (more letters, other neatness): everything is written again.
      const unsub = subscribeHand(() => {
        if (getHand().fontVersion !== lastHand) {
          lastHand = getHand().fontVersion;
          schedule(50);
        }
      });
      let lastHand = getHand().fontVersion;
      // Another pen or realism: the looks drawn again; crossings out written again.
      let lastSet = getSettings();
      const unsubSet = subscribeSettings(() => {
        const now = getSettings();
        if (now.realism === lastSet.realism && now.ink === lastSet.ink) return;
        const refix = now.realism.fixes !== lastSet.realism.fixes;
        lastSet = now;
        if (refix) schedule(50);
        else if (alive) view.dispatch(view.state.tr.setMeta(inkKey, 'look').setMeta('addToHistory', false));
      });
      const ro = new ResizeObserver(() => {
        ctx.width = units();
        schedule(100);
      });
      ro.observe(view.dom);
      schedule(30);
      return {
        update(v, prev) {
          if (v.state.doc !== prev.doc) schedule();
        },
        destroy() {
          alive = false;
          clearTimeout(timer);
          unsub();
          unsubSet();
          ro.disconnect();
        },
      };
    },
  });
}
