//! Accuracy of cutting written phrases into letters (`align`).
//!
//! Ground truth without hand marking: real letters of the user's handwriting
//! (from a local backup, gitignored) are joined into words the way a hand
//! joins them — exit of one letter to the entry of the next by one connecting
//! movement, dots and breves written after the word — so the true letter of
//! every point is known. The aligner then cuts these lines and we count the
//! letters it got right.
//!
//! Run: cargo test -p glyph-core --release --test align_eval -- --ignored --nocapture

use std::collections::HashMap;

use glyph_core::align::{align_lines, WrittenLine};
use glyph_core::{InkPoint, Sample};

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.f()
    }
    fn pick(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn load(name: &str) -> Option<Vec<Sample>> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../backup").join(name);
    let text = std::fs::read_to_string(path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    serde_json::from_value(v.get("samples")?.clone()).ok()
}

/// A recorded letter, ready to be written into a word.
struct Letter {
    strokes: Vec<Vec<InkPoint>>,
    /// Main strokes in writing order: the entry stroke first, the exit stroke last.
    order: Vec<usize>,
    /// Strokes written after the word (dots, breves, extra pieces).
    later: Vec<usize>,
    entry_c: bool,
    exit_c: bool,
}

fn dist(p: &InkPoint, x: f64, y: f64) -> f64 {
    (p.x - x).hypot(p.y - y)
}

fn letter(s: &Sample) -> Letter {
    let n = s.strokes.len();
    let argmin = |f: &dyn Fn(&Vec<InkPoint>) -> f64| (0..n).min_by(|&a, &b| f(&s.strokes[a]).total_cmp(&f(&s.strokes[b]))).unwrap();
    let es = s.entry.map(|a| argmin(&|st| dist(&st[0], a.x, a.y))).unwrap_or(0);
    let xs = s.exit.map(|a| argmin(&|st| dist(st.last().unwrap(), a.x, a.y))).unwrap_or(n - 1);
    let is_mark = |k: usize| {
        let st = &s.strokes[k];
        let (x0, x1) = st.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, p| (a.0.min(p.x), a.1.max(p.x)));
        let (y0, y1) = st.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, p| (a.0.min(p.y), a.1.max(p.y)));
        x1 - x0 < 130.0 && y1 - y0 < 130.0 && y0 > 280.0
    };
    let mut order = vec![es];
    let mut later = Vec::new();
    let others: Vec<usize> = (0..n).filter(|&k| k != es && k != xs).collect();
    for k in others {
        if is_mark(k) || xs == es {
            later.push(k);
        } else {
            order.push(k);
        }
    }
    if xs != es {
        order.push(xs);
    }
    let entry_c = s.entry.is_some_and(|a| a.connect && dist(&s.strokes[es][0], a.x, a.y) < 40.0);
    let exit_c = s.exit.is_some_and(|a| a.connect && dist(s.strokes[xs].last().unwrap(), a.x, a.y) < 40.0);
    Letter { strokes: s.strokes.clone(), order, later, entry_c, exit_c }
}

/// Points of a stroke's rising end: from the start up to the first top
/// (`at_end` false) or from the last bottom to the end (`at_end` true).
fn rising(s: &[InkPoint], at_end: bool) -> usize {
    let n = s.len();
    if n < 3 {
        return 0;
    }
    let y = |i: usize| if at_end { s[n - 1 - i].y } else { s[i].y };
    // Walk from the end inwards while the stroke keeps going down (towards the bottom of the rise).
    let mut i = 0;
    if at_end {
        while i + 1 < n && y(i + 1) <= y(i) + 2.0 {
            i += 1;
        }
    } else {
        while i + 1 < n && y(i + 1) >= y(i) - 2.0 {
            i += 1;
        }
    }
    i
}

struct Synth {
    line: WrittenLine,
    /// Per point: true character index; -2 = connecting stroke (any cut there is fine).
    truth: Vec<Vec<i32>>,
}

const TWINS: &[(char, char)] = &[('ґ', 'г'), ('Ґ', 'Г')];

/// Write `text` with the recorded letters, joined like a hand joins them.
fn write(text: &str, lib: &HashMap<char, Vec<&Sample>>, rng: &mut Rng) -> Synth {
    let mut chars: Vec<char> = Vec::new();
    let mut out: Vec<Vec<InkPoint>> = Vec::new();
    let mut lab: Vec<Vec<i32>> = Vec::new();
    let mut later: Vec<(Vec<InkPoint>, i32)> = Vec::new();
    let mut pen_down = false;
    let mut prev_exit = (0.0, 0.0);
    let mut prev_max = f64::NAN;
    let mut next_x: Option<f64> = None;
    let phase = rng.range(0.0, 6.28);
    let flush = |out: &mut Vec<Vec<InkPoint>>, lab: &mut Vec<Vec<i32>>, later: &mut Vec<(Vec<InkPoint>, i32)>| {
        for (s, l) in later.drain(..) {
            lab.push(vec![l; s.len()]);
            out.push(s);
        }
    };
    for ch in text.chars() {
        if ch == ' ' {
            flush(&mut out, &mut lab, &mut later);
            pen_down = false;
            next_x = Some(prev_max + rng.range(300.0, 450.0));
            chars.push(' ');
            continue;
        }
        let ch = TWINS.iter().find(|t| t.0 == ch && !lib.contains_key(&ch)).map_or(ch, |t| t.1);
        let Some(variants) = lib.get(&ch) else { continue };
        let ti = chars.len() as i32;
        chars.push(ch);
        let l = letter(variants[rng.pick(variants.len())]);
        let main_min = l.order.iter().flat_map(|&k| l.strokes[k].iter()).map(|p| p.x).fold(f64::INFINITY, f64::min);
        let connect = pen_down && l.entry_c && next_x.is_none();
        let dx = if connect {
            let e = l.strokes[l.order[0]][0];
            let dx = prev_exit.0 + rng.range(5.0, 45.0) - e.x;
            dx.max(prev_max - 110.0 - main_min)
        } else if let Some(x) = next_x {
            x - main_min
        } else if prev_max.is_nan() {
            -main_min
        } else {
            prev_max + rng.range(30.0, 90.0) - main_min
        };
        next_x = None;
        let cx = main_min + dx;
        let dy = 18.0 * (cx / 650.0 + phase).sin() + rng.range(-8.0, 8.0);
        let moved: Vec<Vec<InkPoint>> =
            l.strokes.iter().map(|s| s.iter().map(|p| InkPoint { x: p.x + dx, y: p.y + dy, ..*p }).collect()).collect();
        let n_main: usize = l.order.iter().map(|&k| moved[k].len()).sum();
        let cap = n_main / 5;
        for (j, &k) in l.order.iter().enumerate() {
            let pts = moved[k].clone();
            // The rising lead-in of a joined letter: up to its first top; any cut there is fine.
            let lead = if j == 0 && connect { rising(&pts, false).min(cap) } else { 0 };
            if j == 0 && connect {
                let (ax, ay) = prev_exit;
                let b = pts[0];
                let d = (b.x - ax).hypot(b.y - ay);
                let m = ((d / 8.0) as usize).max(2);
                let pa = out.last().and_then(|s| s.last()).map_or(0.5, |p| p.p);
                let last = out.last_mut().unwrap();
                let ll = lab.last_mut().unwrap();
                for u in 1..m {
                    let t = u as f64 / m as f64;
                    let x = ax + (b.x - ax) * t;
                    let y = ay + (b.y - ay) * t + (std::f64::consts::PI * t).sin() * d * 0.08;
                    last.push(InkPoint { x, y, t: 0.0, p: pa + (b.p - pa) * t });
                    ll.push(-2);
                }
                ll.extend(std::iter::repeat_n(-2, lead));
                ll.extend(std::iter::repeat_n(ti, pts.len() - lead));
                last.extend(pts);
            } else {
                lab.push(vec![ti; pts.len()]);
                out.push(pts);
            }
        }
        for &k in &l.later {
            later.push((moved[k].clone(), ti));
        }
        let last_stroke = &moved[*l.order.last().unwrap()];
        let lp = last_stroke.last().unwrap();
        prev_exit = (lp.x, lp.y);
        // The tail of a letter that joins on: from its last bottom; any cut there is fine.
        if l.exit_c && !out.is_empty() {
            let own = moved[*l.order.last().unwrap()].len();
            let tail = rising(&moved[*l.order.last().unwrap()], true).min(cap).min(own);
            let ll = lab.last_mut().unwrap();
            let len = ll.len();
            for v in &mut ll[len - tail..] {
                *v = -2;
            }
        }
        pen_down = l.exit_c;
        prev_max = l.order.iter().flat_map(|&k| moved[k].iter()).map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
    }
    flush(&mut out, &mut lab, &mut later);
    let mut t = 0.0;
    for s in out.iter_mut() {
        for p in s.iter_mut() {
            p.t = t;
            t += 8.0;
        }
        t += 120.0;
    }
    let text: String = chars.into_iter().collect();
    Synth { line: WrittenLine { text: text.trim().to_string(), strokes: out }, truth: lab }
}

/// Phrases cut into lines of a few words.
fn chunks(phrase: &str, max: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for w in phrase.split_whitespace() {
        if !cur.is_empty() && cur.chars().count() + 1 + w.chars().count() > max {
            out.push(std::mem::take(&mut cur));
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(w);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

const PHRASES: &[(&str, &str)] = &[
    ("ru", "Съешь же ещё этих мягких французских булок, да выпей же чаю."),
    ("ru", "Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства."),
    ("uk", "Чуєш їх, доцю, га? Кумедна ж ти, прощайся без ґольфів!"),
    ("uk", "Жебракують філософи при ґанку церкви в Гадячі, ще й шатро їхнє п'яне знаємо."),
    ("en", "The quick brown fox jumps over the lazy dog."),
    ("en", "Pack my box with five dozen liquor jugs."),
];

#[derive(Default)]
struct Score {
    right: usize,
    total: usize,
    strict: usize,
    unsure: usize,
    unsure_wrong: usize,
    wrong: HashMap<char, usize>,
    confs: Vec<(f64, bool)>,
}

fn score(syn: &Synth, got: &[Vec<i32>], conf: &HashMap<usize, f64>, sc: &mut Score, show: bool) {
    let chars: Vec<char> = syn.line.text.chars().collect();
    for (ci, &c) in chars.iter().enumerate() {
        if c.is_whitespace() {
            continue;
        }
        let ci = ci as i32;
        let (mut tp, mut tn, mut gp) = (0usize, 0usize, 0usize);
        for (ts, gs) in syn.truth.iter().zip(got) {
            for (&t, &g) in ts.iter().zip(gs) {
                if t == ci {
                    tn += 1;
                }
                if g == ci && t >= 0 {
                    gp += 1;
                }
                if t == ci && g == ci {
                    tp += 1;
                }
            }
        }
        if tn == 0 {
            continue;
        }
        let rec = tp as f64 / tn as f64;
        let prec = if gp == 0 { 0.0 } else { tp as f64 / gp as f64 };
        sc.total += 1;
        let ok = rec >= 0.8 && prec >= 0.8;
        if ok {
            sc.right += 1;
        } else {
            *sc.wrong.entry(c).or_default() += 1;
            if show && std::env::var("ALIGN_WRONG").is_ok() {
                // Which letters the true points went to.
                let mut to: HashMap<i32, usize> = HashMap::new();
                for (ts, gs) in syn.truth.iter().zip(got) {
                    for (&t, &g) in ts.iter().zip(gs) {
                        if t == ci {
                            *to.entry(g).or_default() += 1;
                        }
                    }
                }
                let mut to: Vec<String> = to.iter().map(|(g, n)| format!("{}:{}", if *g < 0 { '-' } else { chars[*g as usize] }, n)).collect();
                to.sort();
                eprintln!("    «{}» [{}]{} rec {:.2} prec {:.2} conf {:.2} → {}", syn.line.text, ci, c, rec, prec, conf.get(&(ci as usize)).copied().unwrap_or(-1.0), to.join(" "));
            }
        }
        if rec >= 0.9 && prec >= 0.9 {
            sc.strict += 1;
        }
        let p = conf.get(&(ci as usize)).copied().unwrap_or(0.0);
        sc.confs.push((p, ok));
        if p < 0.5 {
            sc.unsure += 1;
            if !ok {
                sc.unsure_wrong += 1;
            }
        }
    }
}

#[test]
#[ignore]
fn align_accuracy() {
    let Some(samples) = load("user-2026-10-27.handbook.json") else {
        eprintln!("нет backup/user-2026-10-27.handbook.json — пропуск");
        return;
    };
    let mut lib: HashMap<char, Vec<&Sample>> = HashMap::new();
    for s in &samples {
        let mut it = s.ch.chars();
        if let (Some(c), None) = (it.next(), it.next()) {
            if !s.strokes.is_empty() && s.strokes.iter().all(|st| !st.is_empty()) {
                lib.entry(c).or_default().push(s);
            }
        }
    }
    let n_seeds: u64 = std::env::var("ALIGN_SEEDS").ok().and_then(|v| v.parse().ok()).unwrap_or(2);
    let seeds: Vec<u64> = (1..=n_seeds).collect();
    let passes_list: Vec<usize> = std::env::var("ALIGN_PASSES")
        .ok()
        .map(|v| v.split(',').filter_map(|x| x.trim().parse().ok()).collect())
        .unwrap_or_else(|| vec![1, 2, 3]);
    for passes in passes_list {
        let mut by_lang: HashMap<&str, Score> = HashMap::new();
        let mut all = Score::default();
        let started = std::time::Instant::now();
        for &seed in &seeds {
            let mut rng = Rng::new(seed);
            let mut synth: Vec<(&str, Synth)> = Vec::new();
            for &(lang, phrase) in PHRASES {
                for _rep in 0..2 {
                    for ch in chunks(phrase, 26) {
                        synth.push((lang, write(&ch, &lib, &mut rng)));
                    }
                }
            }
            let lines: Vec<WrittenLine> = synth.iter().map(|s| s.1.line.clone()).collect();
            // For trying the check screen: the lines as «Проверка разрезки» saves them.
            if let (Ok(path), 1) = (std::env::var("ALIGN_DUMP"), seed) {
                let saved: Vec<serde_json::Value> = lines
                    .iter()
                    .map(|l| serde_json::json!({ "text": l.text, "strokes": l.strokes, "pointerType": "pen" }))
                    .collect();
                std::fs::write(path, serde_json::to_string(&saved).unwrap()).unwrap();
            }
            let res = align_lines(&lines, passes);
            for ((lang, syn), r) in synth.iter().zip(&res) {
                let conf: HashMap<usize, f64> = r.letters.iter().map(|l| (l.index, l.confidence)).collect();
                score(syn, &r.labels, &conf, by_lang.entry(lang).or_default(), false);
                score(syn, &r.labels, &conf, &mut all, true);
                if seed == 1 && passes == 3 && std::env::var("ALIGN_SHOW").is_ok() {
                    let cut: Vec<String> = r.letters.iter().map(|l| format!("{}{:.0}", l.ch, l.confidence * 9.0)).collect();
                    eprintln!("  {} → {}", syn.line.text, cut.join(" "));
                }
            }
        }
        let pct = |a: usize, b: usize| 100.0 * a as f64 / b.max(1) as f64;
        eprintln!(
            "проходов {passes}: верно {:.1}% (строго {:.1}%) из {} букв, {:.1} с; неуверенных {:.1}%, среди них ошибок {:.0}%, ошибок вне неуверенных {}",
            pct(all.right, all.total),
            pct(all.strict, all.total),
            all.total,
            started.elapsed().as_secs_f64(),
            pct(all.unsure, all.total),
            pct(all.unsure_wrong, all.unsure),
            (all.total - all.right) - all.unsure_wrong,
        );
        // If the writer checks the least sure letters: how many errors are caught.
        let mut confs = all.confs.clone();
        confs.sort_by(|a, b| a.0.total_cmp(&b.0));
        let errors = confs.iter().filter(|c| !c.1).count();
        let mut line = String::from("  проверить самые неуверенные:");
        for share in [0.05, 0.1, 0.15, 0.2] {
            let k = (confs.len() as f64 * share).round() as usize;
            let caught = confs[..k].iter().filter(|c| !c.1).count();
            line += &format!(" {:.0}% букв → ловит {}/{} ошибок;", share * 100.0, caught, errors);
        }
        eprintln!("{line}");
        for lang in ["ru", "uk", "en"] {
            let s = &by_lang[lang];
            eprintln!("  {lang}: {:.1}%", pct(s.right, s.total));
        }
        let mut wrong: Vec<(char, usize)> = all.wrong.into_iter().collect();
        wrong.sort_by(|a, b| b.1.cmp(&a.1));
        let list: Vec<String> = wrong.iter().take(20).map(|(c, n)| format!("{c}:{n}")).collect();
        eprintln!("  чаще ошибки: {}", list.join(" "));
    }
}
