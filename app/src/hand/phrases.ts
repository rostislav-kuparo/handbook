// What a person writes to teach the program their hand: pangrams (every
// letter), twice each, then a line with the capitals the pangrams lack, then
// one with digits. Pieces fit one comfortable line.

export type Lang = 'ru' | 'uk' | 'en';

export const LANG_NAMES: Record<Lang, string> = { ru: 'Русский', uk: 'Українська', en: 'English' };

const PANGRAMS: Record<Lang, string[]> = {
  ru: ['Съешь же ещё этих мягких французских булок, да выпей же чаю.', 'Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства.'],
  uk: ['Чуєш їх, доцю, га? Кумедна ж ти, прощайся без ґольфів!', "Жебракують філософи при ґанку церкви в Гадячі, ще й шатро їхнє п'яне знаємо."],
  // Three: Latin letters repeat less in two, and the cutting learns from repeats.
  en: ['The quick brown fox jumps over the lazy dog.', 'Pack my box with five dozen liquor jugs.', 'Sphinx of black quartz, judge my vow.'],
};

/** A short word for every capital, by language. Latin look-alikes of Cyrillic are left out: they are derived. */
const CAPITALS: Record<Lang, Record<string, string>> = {
  ru: {
    А: 'Аня', Б: 'Боря', В: 'Вера', Г: 'Глеб', Д: 'Даша', Е: 'Егор', Ж: 'Женя', З: 'Зоя', И: 'Ира', К: 'Кира', Л: 'Лев',
    М: 'Маша', Н: 'Нина', О: 'Оля', П: 'Петя', Р: 'Рая', С: 'Саша', Т: 'Тёма', У: 'Уля', Ф: 'Федя', Х: 'Хасан', Ц: 'Цой',
    Ч: 'Чук', Ш: 'Шура', Щ: 'Щукин', Э: 'Эля', Ю: 'Юра', Я: 'Яна',
  },
  uk: {
    А: 'Аня', Б: 'Богдан', В: 'Віра', Г: 'Галя', Ґ: 'Ґонта', Д: 'Дана', Е: 'Еліна', Є: 'Євген', Ж: 'Женя', З: 'Зоя', И: 'Ирій',
    І: 'Іра', Ї: 'Їжак', К: 'Кая', Л: 'Леся', М: 'Марко', Н: 'Ніна', О: 'Оля', П: 'Петро', Р: 'Роман', С: 'Соля', Т: 'Тарас',
    У: 'Уляна', Ф: 'Федір', Х: 'Христя', Ц: 'Цвях', Ч: 'Чумак', Ш: 'Шура', Щ: 'Щука', Ю: 'Юля', Я: 'Яся',
  },
  en: {
    D: 'Dan', F: 'Fay', G: 'Gus', I: 'Ivy', J: 'Jo', L: 'Liz', N: 'Ned', Q: 'Quinn', R: 'Rex', S: 'Sue', U: 'Uma', V: 'Val',
    W: 'Wes', Y: 'Yan', Z: 'Zoe', A: 'Amy', B: 'Bob', C: 'Cy', E: 'Eve', H: 'Hal', K: 'Kim', M: 'Max', O: 'Otto', P: 'Pam', T: 'Tom', X: 'Xi',
  },
};
/** Latin capitals that look like Cyrillic ones: not asked for when a Cyrillic language is written. */
const LOOKALIKE = new Set(['A', 'B', 'C', 'E', 'H', 'K', 'M', 'O', 'P', 'T', 'X']);

const NUMBERS = ['12.03.2025 № 47 (3/5)', '6 + 8 = 14; 90% − 1?'];

export const CHUNK = 26;

export interface Step {
  text: string;
  lang: Lang | 'any';
  kind: 'pangram' | 'capitals' | 'numbers';
}

/** Words into pieces of at most `max` characters. */
export function chunks(text: string, max = CHUNK): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (cur && cur.length + 1 + w.length > max) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

export function stepsFor(langs: Lang[]): Step[] {
  const steps: Step[] = [];
  // Twice in the first language (the cutting learns from repeats); the others
  // share most letters with it, so once is enough there.
  for (const [i, lang] of langs.entries()) {
    for (let round = 0; round < (i === 0 ? 2 : 1); round++)
      for (const p of PANGRAMS[lang]) for (const text of chunks(p)) steps.push({ text, lang, kind: 'pangram' });
  }
  // Capitals the pangrams did not give, each from the first language that has it.
  const have = new Set(langs.flatMap((l) => [...PANGRAMS[l].join('')]));
  const cyrillic = langs.some((l) => l !== 'en');
  const words: string[] = [];
  for (const lang of langs)
    for (const [cap, word] of Object.entries(CAPITALS[lang])) {
      if (have.has(cap) || (lang === 'en' && cyrillic && LOOKALIKE.has(cap))) continue;
      have.add(cap);
      words.push(word);
    }
  for (const text of chunks(words.join(' '))) steps.push({ text, lang: 'any', kind: 'capitals' });
  for (const text of NUMBERS) steps.push({ text, lang: 'any', kind: 'numbers' });
  return steps;
}

/** Languages to learn, as Windows (the browser) says. */
export function detectLangs(): Lang[] {
  const out = new Set<Lang>();
  for (const l of navigator.languages ?? [navigator.language]) {
    const code = l.slice(0, 2).toLowerCase();
    if (code === 'ru' || code === 'uk' || code === 'en') out.add(code);
  }
  if (!out.has('ru') && !out.has('uk')) out.add('ru');
  // English only by itself is the browser default, not a choice.
  if (out.size > 1) out.delete('en');
  return [...out];
}

/** Text shown in the person's hand after learning. */
export const PREVIEW: Record<Lang, string> = {
  ru: 'Вот так теперь пишет программа: каждая буква — ваша, и ни одна не повторяется дважды. Напечатайте что угодно, а лист сам станет рукописным.',
  uk: 'Ось так тепер пише програма: кожна літера — ваша, і жодна не повторюється двічі. Надрукуйте що завгодно, а аркуш сам стане рукописним.',
  en: 'This is how the program writes now: every letter is yours, and no two are ever the same. Type anything and the sheet turns handwritten.',
};

/** A few more pieces for «Почерк → дописать»: the ones with the letters that have the fewest variants. */
export function moreSteps(langs: Lang[], counts: Map<string, number>, n = 4): Step[] {
  const pieces = langs.flatMap((lang) => PANGRAMS[lang].flatMap((p) => chunks(p).map((text) => ({ text, lang }))));
  const score = (t: string) => [...t].filter((c) => /\p{L}/u.test(c)).reduce((a, c) => a + 1 / (1 + (counts.get(c) ?? 0)), 0) / t.length;
  return pieces
    .sort((a, b) => score(b.text) - score(a.text))
    .slice(0, n)
    .map((p) => ({ ...p, kind: 'pangram' as const }));
}

/** «1 строка», «3 строки», «33 строки», «25 строк». */
export function linesWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} строка`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} строки`;
  return `${n} строк`;
}
