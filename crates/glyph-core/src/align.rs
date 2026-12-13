//! Cutting handwritten lines of a KNOWN text into letters.
//!
//! The writer was shown the text, so this is not recognition but alignment:
//! the letters of the text are matched, in order, against the pen trajectory.
//!
//! 1. The line is measured: slant (from the stems), baseline and x-height
//!    (medians of the low and high turning points), then straightened.
//! 2. Strokes written "back" over ink that is already there — dots of і/ї/ё,
//!    the breve of й, crossbars, a second diagonal of х — are set aside and
//!    attached afterwards to the letter they lie over.
//! 3. Cut candidates lie ON the trajectory, not on vertical lines: pen lifts,
//!    valleys near the baseline, rising connectors and level joins at the top.
//! 4. Dynamic programming picks one cut per letter boundary. A letter's cost
//!    comes from its width, its zones (parts above / below the line), the
//!    number of down-strokes and pen lifts inside it; on later passes also
//!    from how much it looks like the same letter in the OTHER lines (each
//!    phrase is written more than once, so every letter has twins).
//! 5. Forward–backward over the same costs gives the probability of every
//!    chosen cut: letters with an unsure cut are the ones to show the writer.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::model::{Anchor, InkPoint};

/// Points of the shape signature of a cut piece.
const FEAT: usize = 16;
/// Weight of the shape distance to the same letter in other lines.
const SHAPE_W: f64 = 10.0;
/// States costlier than the best one at the same character by more than this are dropped.
const BEAM: f64 = 25.0;
/// Shape distance (x-heights) up to which a letter counts as like its twins.
const LIKE_D: f64 = 0.15;
/// Cuts less sure than this are not learned from (when there are sure ones).
const MIN_CONF: f64 = 0.3;
/// Temperature of the cut probabilities (lower = sharper).
const CONF_T: f64 = 0.35;

/// One written line: the text the writer was shown and the strokes, in the
/// order they were written (font units, y up, the guide's baseline near 0).
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WrittenLine {
    pub text: String,
    pub strokes: Vec<Vec<InkPoint>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignedLetter {
    #[serde(rename = "char")]
    pub ch: String,
    /// Index of the character in the line's text (trimmed).
    pub index: usize,
    pub strokes: Vec<Vec<InkPoint>>,
    pub entry: Option<Anchor>,
    pub exit: Option<Anchor>,
    /// 0..1, how sure the cuts on both sides of the letter are.
    pub confidence: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignedLine {
    pub letters: Vec<AlignedLetter>,
    /// Per input stroke, per point: index of the text character it went to, -1 = none.
    pub labels: Vec<Vec<i32>>,
    pub slant: f64,
    pub baseline: f64,
    pub x_height: f64,
    /// False when the text could not be matched to the ink at all.
    pub ok: bool,
}

/// Cut several lines written by one hand. `passes` ≥ 1: the first pass uses
/// general knowledge of letters only, every further pass also compares each
/// letter with the same letter cut in the other lines.
pub fn align_lines(lines: &[WrittenLine], passes: usize) -> Vec<AlignedLine> {
    let prepared: Vec<Line> = lines.iter().map(Line::new).collect();
    let mut paths: Vec<Option<Path>> = prepared.iter().enumerate().map(|(k, l)| l.align(&Model::Prior, k)).collect();
    for _ in 1..passes.max(1) {
        let learned = Learned::new(&prepared, &paths);
        paths = prepared.iter().enumerate().map(|(k, l)| l.align(&Model::Learned(&learned), k)).collect();
    }
    // A letter is unsure when its cut is unsure OR when it looks unlike the
    // same letter in the other lines (a wrong cut rarely looks like its twins).
    let learned = Learned::new(&prepared, &paths);
    for (k, (l, p)) in prepared.iter().zip(paths.iter_mut()).enumerate() {
        let Some(p) = p else { continue };
        for i in 0..l.chars.len() {
            let c = l.chars[i];
            if is_gap_token(c) {
                continue;
            }
            let s = l.cands[p.cuts[i]].q;
            let e = l.end_of(&l.cands[p.cuts[i + 1]]);
            if e < s + 2 {
                continue;
            }
            let g = l.seg(s, e);
            let d = learned.distance(c, k, &l.feat(s, e, g.xmin)).unwrap_or(0.0);
            let pw = prior(c).w * l.scale;
            let z = ((g.xmax - g.xmin) / l.xh - pw).abs() / (0.3 * pw + 0.15);
            let like = (-(d - LIKE_D).max(0.0) / LIKE_D).exp().min((-(z - 1.0).max(0.0) / 1.0).exp());
            p.conf[i] = p.conf[i].min(like);
        }
    }
    prepared.iter().zip(&paths).map(|(l, p)| l.result(p.as_ref())).collect()
}

// ---------------------------------------------------------------------------
// Knowledge about letters

#[derive(Clone, Copy, PartialEq, Debug)]
enum Z {
    No,
    May,
    Must,
}

#[derive(Clone, Copy, Debug)]
struct Prior {
    /// Width of the cut piece in x-heights.
    w: f64,
    /// Part above the x-height zone (ascender, capital).
    asc: Z,
    /// Part below the baseline (descender).
    desc: Z,
    /// Usual number of down-strokes from the top to the bottom of the
    /// x-height zone; (0, 0) = any.
    down: (u32, u32),
    /// Often written in more than one stroke.
    multi: bool,
    /// Has a mark written separately (dot, breve, crossbar).
    marked: bool,
}

fn prior(c: char) -> Prior {
    use Z::*;
    let p = |w: f64, asc: Z, desc: Z, d0: u32, d1: u32, multi: bool, marked: bool| Prior {
        w,
        asc,
        desc,
        down: (d0, d1),
        multi,
        marked,
    };
    match c {
        'о' | 'o' => p(1.0, No, No, 1, 2, false, false),
        'а' | 'a' => p(1.2, No, No, 1, 3, false, false),
        'б' => p(1.1, Must, No, 1, 2, false, false),
        'в' => p(1.1, May, No, 1, 3, true, false),
        'г' => p(0.9, No, No, 1, 2, false, false),
        'ґ' => p(0.9, May, No, 1, 2, true, false),
        'д' => p(1.2, May, May, 1, 3, false, false),
        'е' | 'e' => p(0.9, No, No, 1, 2, false, false),
        'ё' => p(0.9, May, No, 1, 2, true, true),
        'є' => p(0.9, No, No, 1, 2, true, false),
        'ж' => p(1.7, May, May, 2, 4, true, false),
        'з' => p(1.0, No, Must, 1, 3, false, false),
        'и' => p(1.3, No, No, 2, 3, false, false),
        'й' => p(1.3, May, No, 2, 3, true, true),
        'і' => p(0.6, May, No, 1, 1, true, true),
        'ї' => p(0.7, May, No, 1, 1, true, true),
        'к' => p(1.1, May, No, 1, 3, true, false),
        'л' => p(1.3, No, No, 1, 3, false, false),
        'м' => p(1.6, No, No, 2, 4, false, false),
        'н' => p(1.3, No, No, 2, 3, true, false),
        'п' => p(1.3, No, No, 2, 3, false, false),
        'р' => p(1.1, No, Must, 1, 3, false, false),
        'с' | 'c' => p(0.8, No, No, 1, 1, false, false),
        'т' => p(1.7, May, No, 2, 4, true, false),
        'у' => p(1.1, No, Must, 1, 3, false, false),
        'ф' => p(1.6, May, May, 1, 3, true, false),
        'х' => p(1.2, No, No, 1, 3, true, true),
        'ц' => p(1.4, No, May, 2, 3, false, false),
        'ч' => p(1.2, No, No, 1, 3, false, false),
        'ш' => p(1.9, No, No, 3, 4, false, false),
        'щ' => p(2.0, No, May, 3, 4, false, false),
        'ъ' => p(1.1, May, No, 1, 3, true, false),
        'ы' => p(1.6, No, No, 2, 4, true, false),
        'ь' => p(0.9, No, No, 1, 2, false, false),
        'э' => p(0.9, No, No, 1, 2, false, false),
        'ю' => p(1.6, No, No, 2, 4, true, false),
        'я' => p(1.2, No, No, 1, 3, false, false),
        'b' => p(1.0, Must, No, 1, 2, false, false),
        'd' => p(1.2, Must, No, 1, 3, false, false),
        'f' => p(0.8, Must, May, 1, 2, true, true),
        'g' => p(1.1, No, Must, 1, 3, false, false),
        'h' => p(1.2, Must, No, 2, 3, false, false),
        'i' => p(0.6, May, No, 1, 1, true, true),
        'j' => p(0.7, May, Must, 1, 1, true, true),
        'k' => p(1.1, Must, No, 1, 3, true, false),
        'l' => p(0.6, Must, No, 1, 1, false, false),
        'm' => p(1.8, No, No, 3, 4, false, false),
        'n' => p(1.3, No, No, 2, 3, false, false),
        'p' => p(1.1, May, Must, 1, 3, true, false),
        'q' => p(1.1, No, Must, 1, 3, false, false),
        'r' => p(0.9, No, No, 1, 2, false, false),
        's' => p(0.8, No, No, 1, 2, false, false),
        't' => p(0.7, May, No, 1, 2, true, true),
        'u' => p(1.3, No, No, 2, 3, false, false),
        'v' => p(1.1, No, No, 1, 2, false, false),
        'w' => p(1.6, No, No, 2, 4, false, false),
        'x' => p(1.1, No, No, 1, 3, true, true),
        'y' => p(1.1, No, Must, 1, 3, false, false),
        'z' => p(1.0, No, May, 1, 3, false, false),
        '1' => p(0.7, May, May, 0, 0, true, false),
        '0'..='9' => p(1.0, May, May, 0, 0, true, false),
        ',' => p(0.35, No, May, 0, 0, false, false),
        '.' => p(0.3, No, No, 0, 0, false, false),
        ';' | ':' => p(0.4, No, May, 0, 0, true, false),
        '!' => p(0.4, May, No, 0, 0, true, false),
        '?' => p(0.8, May, No, 0, 0, true, false),
        '-' | '–' | '—' => p(0.8, No, No, 0, 0, false, false),
        '(' | ')' => p(0.5, May, May, 0, 0, false, false),
        c if c.is_uppercase() => {
            let w = match c {
                'М' | 'Ш' | 'Щ' | 'Ж' | 'Ю' | 'Ы' | 'M' | 'W' => 2.0,
                'І' | 'I' | 'J' | 'Ї' => 0.9,
                'Г' | 'Т' | 'T' | 'Ґ' | 'L' | 'F' | 'P' => 1.3,
                _ => 1.6,
            };
            let desc = if matches!(c, 'Д' | 'Ц' | 'Щ' | 'Ф' | 'У' | 'З' | 'Y' | 'J') { May } else { No };
            p(w, May, desc, 0, 0, true, matches!(c, 'Й' | 'Ё' | 'Ї'))
        }
        _ => p(1.0, May, May, 0, 0, true, false),
    }
}

/// Characters that take no ink of their own in the main writing: spaces
/// (a pen lift with a gap) and apostrophes (a mark set between two letters).
fn is_gap_token(c: char) -> bool {
    c.is_whitespace() || matches!(c, '\'' | '’' | 'ʼ' | '`')
}

// ---------------------------------------------------------------------------
// A prepared line

#[derive(Clone, Copy, Debug)]
struct P {
    /// Straightened x (slant removed).
    x: f64,
    y: f64,
    /// Input stroke and point index.
    s: usize,
    i: usize,
    /// Arc length from the start of its stroke.
    arc: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Begin,
    End,
    Lift,
    In,
}

#[derive(Clone, Copy, Debug)]
struct Cand {
    /// Index into the main points: the letter on the right starts here.
    q: usize,
    kind: Kind,
    cost: f64,
    /// For lifts: empty space between the ink so far and the next stroke, in x-heights.
    gap: f64,
    /// Straightened x of the cut.
    x: f64,
}

/// Range minimum / maximum queries in O(1).
struct Rmq {
    lg: Vec<usize>,
    mn: Vec<Vec<f64>>,
    mx: Vec<Vec<f64>>,
}

impl Rmq {
    fn new(v: &[f64]) -> Rmq {
        let n = v.len();
        let mut lg = vec![0; n + 1];
        for i in 2..=n {
            lg[i] = lg[i / 2] + 1;
        }
        let mut mn = vec![v.to_vec()];
        let mut mx = vec![v.to_vec()];
        let mut k = 1;
        while (1usize << k) <= n {
            let half = 1usize << (k - 1);
            let len = n - (1usize << k) + 1;
            let a: Vec<f64> = (0..len).map(|i| mn[k - 1][i].min(mn[k - 1][i + half])).collect();
            let b: Vec<f64> = (0..len).map(|i| mx[k - 1][i].max(mx[k - 1][i + half])).collect();
            mn.push(a);
            mx.push(b);
            k += 1;
        }
        Rmq { lg, mn, mx }
    }

    /// (min, max) over [s, e), e > s.
    fn query(&self, s: usize, e: usize) -> (f64, f64) {
        let k = self.lg[e - s];
        let j = e - (1usize << k);
        (self.mn[k][s].min(self.mn[k][j]), self.mx[k][s].max(self.mx[k][j]))
    }
}

struct Line<'a> {
    chars: Vec<char>,
    src: &'a [Vec<InkPoint>],
    pts: Vec<P>,
    is_start: Vec<bool>,
    /// Arc length along the main points, jumps over pen lifts included.
    cum: Vec<f64>,
    starts_pre: Vec<usize>,
    gap_at: Vec<f64>,
    extras: Vec<usize>,
    cands: Vec<Cand>,
    xr: Rmq,
    yr: Rmq,
    base: f64,
    xh: f64,
    slant: f64,
    /// Expected width of the letters relative to the general table.
    scale: f64,
}

/// The chosen cuts of a line: `cuts[i]` is the candidate before character i
/// (`cuts[n]` the end); gap tokens have `cuts[i] == cuts[i + 1]`.
#[derive(Clone, Debug)]
struct Path {
    cuts: Vec<usize>,
    conf: Vec<f64>,
}

fn percentile(sorted: &[f64], f: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    sorted[((sorted.len() - 1) as f64 * f).round() as usize]
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    Some(v[v.len() / 2])
}

/// Slant of the handwriting (dx per dy): the weighted median direction of the
/// near-vertical pieces of the strokes — stems and downstrokes show the slant.
fn writing_slant(strokes: &[&Vec<InkPoint>], step: f64) -> f64 {
    let mut leans: Vec<(f64, f64)> = Vec::new();
    for s in strokes {
        let Some(mut a) = s.first().copied() else { continue };
        for b in s.iter() {
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            if dx.hypot(dy) < step {
                continue;
            }
            if dy.abs() > dx.abs() * 1.2 {
                leans.push((dx / dy, dy.abs()));
            }
            a = *b;
        }
    }
    if leans.len() < 3 {
        return 0.0;
    }
    leans.sort_by(|p, q| p.0.total_cmp(&q.0));
    let half = leans.iter().map(|l| l.1).sum::<f64>() / 2.0;
    let mut acc = 0.0;
    for l in &leans {
        acc += l.1;
        if acc >= half {
            return l.0.clamp(-0.25, 0.6);
        }
    }
    0.0
}

/// Low and high turning points of the strokes (y values).
fn turning_points(strokes: &[&Vec<InkPoint>], window: f64) -> (Vec<f64>, Vec<f64>) {
    let mut lows = Vec::new();
    let mut highs = Vec::new();
    for s in strokes {
        if s.len() < 5 {
            continue;
        }
        let mut arc = vec![0.0; s.len()];
        for i in 1..s.len() {
            arc[i] = arc[i - 1] + (s[i].x - s[i - 1].x).hypot(s[i].y - s[i - 1].y);
        }
        let total = arc[s.len() - 1];
        for i in 1..s.len() - 1 {
            if arc[i] < window * 0.5 || total - arc[i] < window * 0.5 {
                continue;
            }
            let (mut is_low, mut is_high) = (true, true);
            let mut j = i;
            while j > 0 && arc[i] - arc[j - 1] <= window {
                j -= 1;
                is_low &= s[j].y > s[i].y;
                is_high &= s[j].y < s[i].y;
            }
            let mut j = i;
            while j + 1 < s.len() && arc[j + 1] - arc[i] <= window {
                j += 1;
                is_low &= s[j].y >= s[i].y;
                is_high &= s[j].y <= s[i].y;
            }
            if is_low {
                lows.push(s[i].y);
            }
            if is_high {
                highs.push(s[i].y);
            }
        }
    }
    (lows, highs)
}

/// Running state of `seg_to` for pieces starting at `s`.
struct Acc {
    s: usize,
    q: usize,
    armed: bool,
    down: u32,
    lift_gap: f64,
}

impl Acc {
    fn new(s: usize) -> Acc {
        Acc { s, q: s, armed: false, down: 0, lift_gap: 0.0 }
    }
}

struct Seg {
    xmin: f64,
    xmax: f64,
    ymin: f64,
    ymax: f64,
    lifts: usize,
    lift_gap: f64,
    down: u32,
}

impl<'a> Line<'a> {
    fn new(w: &'a WrittenLine) -> Line<'a> {
        let chars: Vec<char> = w.text.trim().chars().collect();
        let mut order: Vec<usize> = (0..w.strokes.len()).filter(|&k| !w.strokes[k].is_empty()).collect();
        order.sort_by(|&a, &b| w.strokes[a][0].t.total_cmp(&w.strokes[b][0].t));
        let all: Vec<&Vec<InkPoint>> = order.iter().map(|&k| &w.strokes[k]).collect();
        let mut ys: Vec<f64> = all.iter().flat_map(|s| s.iter().map(|p| p.y)).collect();
        ys.sort_by(|a, b| a.total_cmp(b));
        let rough = (percentile(&ys, 0.8) - percentile(&ys, 0.2)).max(1.0);

        let slant = writing_slant(&all, 0.15 * rough);
        let (lows, highs) = turning_points(&all, 0.25 * rough);
        let (base, top) = match (median(lows.clone()), median(highs.clone())) {
            (Some(b), Some(t)) if lows.len() >= 2 && highs.len() >= 2 && t > b => (b, t),
            _ => (percentile(&ys, 0.15), percentile(&ys, 0.75)),
        };
        let xh = (top - base).max(0.3 * (percentile(&ys, 0.95) - percentile(&ys, 0.05))).max(1.0);
        let straight = |p: &InkPoint| p.x - slant * (p.y - base);

        // Main strokes and strokes written back over the ink (marks).
        let mut main: Vec<usize> = Vec::new();
        let mut extras: Vec<usize> = Vec::new();
        let mut rmax = f64::NEG_INFINITY;
        for &k in &order {
            let s = &w.strokes[k];
            let (mut mn, mut mx, mut ymn, mut ymx) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            for p in s {
                let x = straight(p);
                mn = mn.min(x);
                mx = mx.max(x);
                ymn = ymn.min(p.y);
                ymx = ymx.max(p.y);
            }
            let small = mx - mn < 0.35 * xh && ymx - ymn < 0.35 * xh;
            let is_mark = small && ymn > base + 0.8 * xh;
            let center = (mn + mx) / 2.0;
            let is_back = rmax.is_finite() && center < rmax - 0.25 * xh && mx < rmax + 0.2 * xh;
            let tiny = s.len() < 3 && rmax.is_finite();
            if !main.is_empty() && (is_mark || is_back || tiny) {
                extras.push(k);
            } else {
                main.push(k);
                rmax = rmax.max(mx);
            }
        }

        let mut pts: Vec<P> = Vec::new();
        let mut is_start: Vec<bool> = Vec::new();
        let mut gap_at: Vec<f64> = Vec::new();
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        let mut run_max = f64::NEG_INFINITY;
        for &k in &main {
            let s = &w.strokes[k];
            let st = pts.len();
            let smin = s.iter().map(&straight).fold(f64::INFINITY, f64::min);
            let mut arc = 0.0;
            for (i, p) in s.iter().enumerate() {
                if i > 0 {
                    arc += (p.x - s[i - 1].x).hypot(p.y - s[i - 1].y);
                }
                pts.push(P { x: straight(p), y: p.y, s: k, i, arc });
                is_start.push(i == 0);
                gap_at.push(if i == 0 && run_max.is_finite() { (smin - run_max) / xh } else { 0.0 });
            }
            for p in &pts[st..] {
                run_max = run_max.max(p.x);
            }
            ranges.push((st, pts.len()));
        }
        let mut cum = vec![0.0; pts.len()];
        for q in 1..pts.len() {
            let (dx, dy) = (pts[q].x - pts[q - 1].x, pts[q].y - pts[q - 1].y);
            cum[q] = cum[q - 1] + (dx * dx + dy * dy).sqrt();
        }
        let mut starts_pre = vec![0usize; pts.len() + 1];
        for q in 0..pts.len() {
            starts_pre[q + 1] = starts_pre[q] + is_start[q] as usize;
        }

        // Cut candidates.
        let mut cands = vec![Cand { q: 0, kind: Kind::Begin, cost: 0.0, gap: 0.0, x: pts.first().map_or(0.0, |p| p.x) }];
        let mut run_max = f64::NEG_INFINITY;
        for (si, &(st, en)) in ranges.iter().enumerate() {
            if si > 0 {
                let smin = pts[st..en].iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
                cands.push(Cand { q: st, kind: Kind::Lift, cost: 0.0, gap: gap_at[st], x: (smin + run_max) / 2.0 });
            }
            let mut inner: Vec<(usize, f64)> = Vec::new();
            let h = 0.06 * xh;
            let edge = 0.08 * xh;
            let total = pts[en - 1].arc;
            for i in st + 1..en.saturating_sub(1) {
                let a = pts[i].arc;
                if a < edge || total - a < edge {
                    continue;
                }
                let mut jm = i;
                while jm > st && a - pts[jm].arc < h {
                    jm -= 1;
                }
                let mut jp = i;
                while jp + 1 < en && pts[jp].arc - a < h {
                    jp += 1;
                }
                let dx = pts[jp].x - pts[jm].x;
                let dy = pts[jp].y - pts[jm].y;
                let mut valley = true;
                let mut j = i;
                while j > st && a - pts[j - 1].arc <= 2.0 * h {
                    j -= 1;
                    valley &= pts[j].y > pts[i].y;
                }
                let mut j = i;
                while j + 1 < en && pts[j + 1].arc - a <= 2.0 * h {
                    j += 1;
                    valley &= pts[j].y >= pts[i].y;
                }
                let rel = (pts[i].y - base) / xh;
                let cost = if valley && rel < 0.5 {
                    0.1
                } else if dx > 0.0 && dy > 0.0 && dy < 3.0 * dx && rel > -0.1 && rel < 1.05 {
                    0.45
                } else if dx > 0.0 && dy.abs() < 0.6 * dx && rel > 0.45 && rel < 1.2 {
                    0.6
                } else {
                    continue;
                };
                inner.push((i, cost));
            }
            // Keep the best candidates, at least `spacing` apart along the stroke.
            let spacing = 0.07 * xh;
            let mut by_cost = inner.clone();
            by_cost.sort_by(|p, q| p.1.total_cmp(&q.1));
            let mut kept: Vec<(usize, f64)> = Vec::new();
            for (i, c) in by_cost {
                if kept.iter().all(|&(j, _)| (pts[j].arc - pts[i].arc).abs() >= spacing) {
                    kept.push((i, c));
                }
            }
            kept.sort_by_key(|k| k.0);
            for (i, c) in kept {
                cands.push(Cand { q: i, kind: Kind::In, cost: c, gap: 0.0, x: pts[i].x });
            }
            for p in &pts[st..en] {
                run_max = run_max.max(p.x);
            }
        }
        cands.push(Cand { q: pts.len(), kind: Kind::End, cost: 0.0, gap: 0.0, x: pts.last().map_or(0.0, |p| p.x) });
        cands.sort_by_key(|c| (c.q, c.kind != Kind::Lift));

        let xs: Vec<f64> = pts.iter().map(|p| p.x).collect();
        let yv: Vec<f64> = pts.iter().map(|p| p.y).collect();
        let (xr, yr) = (Rmq::new(&xs), Rmq::new(&yv));

        let extent = if pts.is_empty() { 0.0 } else { let (a, b) = xr.query(0, pts.len()); (b - a) / xh };
        let spaces = chars.iter().filter(|c| c.is_whitespace()).count() as f64;
        let letters_w: f64 = chars.iter().filter(|c| !is_gap_token(**c)).map(|&c| prior(c).w).sum();
        let scale = if letters_w > 0.0 { ((extent - spaces * 0.9) / letters_w).clamp(0.4, 2.5) } else { 1.0 };

        Line {
            chars,
            src: &w.strokes,
            pts,
            is_start,
            cum,
            starts_pre,
            gap_at,
            extras,
            cands,
            xr,
            yr,
            base,
            xh,
            slant,
            scale,
        }
    }

    /// End (exclusive) of the piece that stops at candidate `c`: an inner cut
    /// point belongs to both letters.
    fn end_of(&self, c: &Cand) -> usize {
        if c.kind == Kind::In {
            c.q + 1
        } else {
            c.q
        }
    }

    fn seg(&self, s: usize, e: usize) -> Seg {
        let mut acc = Acc::new(s);
        self.seg_to(&mut acc, e)
    }

    /// Features of the piece [acc.s, e), extending the running count of
    /// down-strokes and gaps from where it stopped (ends only grow).
    fn seg_to(&self, acc: &mut Acc, e: usize) -> Seg {
        let s = acc.s;
        let (hi, lo) = (self.base + 0.62 * self.xh, self.base + 0.3 * self.xh);
        while acc.q < e {
            let q = acc.q;
            if self.is_start[q] {
                acc.armed = false;
                if q > s && self.gap_at[q] > 0.4 {
                    acc.lift_gap += (self.gap_at[q] - 0.4) * 6.0;
                }
            }
            let y = self.pts[q].y;
            if y > hi {
                acc.armed = true;
            } else if y < lo && acc.armed {
                acc.down += 1;
                acc.armed = false;
            }
            acc.q += 1;
        }
        let (xmin, xmax) = self.xr.query(s, e);
        let (ymin, ymax) = self.yr.query(s, e);
        let lifts = self.starts_pre[e] - self.starts_pre[s + 1];
        Seg { xmin, xmax, ymin, ymax, lifts, lift_gap: acc.lift_gap, down: acc.down }
    }

    /// Shape signature: the piece resampled to FEAT points, in x-heights,
    /// x from the piece's left edge, y from the baseline.
    fn feat(&self, s: usize, e: usize, xmin: f64) -> [(f64, f64); FEAT] {
        let pts = &self.pts[s..e];
        let arc = &self.cum[s..e];
        let base_arc = arc[0];
        let total = (arc[pts.len() - 1] - base_arc).max(1e-9);
        let mut out = [(0.0, 0.0); FEAT];
        for (k, o) in out.iter_mut().enumerate() {
            let target = base_arc + total * k as f64 / (FEAT - 1) as f64;
            let j = arc.partition_point(|&a| a < target).saturating_sub(1).min(pts.len().saturating_sub(2));
            let j1 = (j + 1).min(pts.len() - 1);
            let len = arc[j1] - arc[j];
            let t = if len > 0.0 { ((target - arc[j]) / len).clamp(0.0, 1.0) } else { 0.0 };
            let x = pts[j].x + (pts[j1].x - pts[j].x) * t;
            let y = pts[j].y + (pts[j1].y - pts[j].y) * t;
            *o = ((x - xmin) / self.xh, (y - self.base) / self.xh);
        }
        out
    }

    fn seg_cost(&self, c: char, s: usize, e: usize, g: &Seg, model: &Model, k: usize) -> f64 {
        let p = prior(c);
        let wx = (g.xmax - g.xmin) / self.xh;
        let (ew, sd) = match model {
            Model::Learned(l) => l.width(c, k, p.w * self.scale),
            Model::Prior => (p.w * self.scale, 0.3 * p.w * self.scale + 0.15),
        };
        let mut cost = (((wx - ew) / sd).powi(2) * 0.5).min(30.0);
        let (asc, desc) = self.zones(g);
        let zone = |z: Z, s: f64| match z {
            Z::No => 3.0 * s,
            Z::May => 0.0,
            Z::Must => 3.0 * (1.0 - s),
        };
        let learned = match model {
            Model::Learned(l) => l.habits(c, k, asc, desc, g.down),
            Model::Prior => None,
        };
        if let Some(h) = learned {
            cost += h;
        } else {
            cost += zone(p.asc, asc) + zone(p.desc, desc);
            if p.down != (0, 0) {
                let (lo, hi) = p.down;
                if g.down < lo {
                    cost += (lo - g.down) as f64 * 0.7;
                } else if g.down > hi {
                    cost += (g.down - hi) as f64 * 0.7;
                }
            }
        }
        cost += g.lifts as f64 * if p.multi { 0.1 } else { 0.8 } + g.lift_gap;
        if let Model::Learned(l) = model {
            cost += l.shape_cost(c, k, &self.feat(s, e, g.xmin));
        }
        cost
    }

    /// How far the piece reaches above the x-height zone and below the line, 0..1 each.
    fn zones(&self, g: &Seg) -> (f64, f64) {
        let asc = ((g.ymax - (self.base + 1.35 * self.xh)) / (0.25 * self.xh)).clamp(0.0, 1.0);
        let desc = (((self.base - 0.35 * self.xh) - g.ymin) / (0.25 * self.xh)).clamp(0.0, 1.0);
        (asc, desc)
    }

    fn gap_token_cost(&self, c: char, cand: &Cand) -> Option<f64> {
        match cand.kind {
            Kind::Lift if c.is_whitespace() => Some(if cand.gap < 0.45 { 2.0 + (0.45 - cand.gap) * 10.0 } else { 0.0 }),
            Kind::Lift => Some(0.3),
            Kind::In => Some(6.0),
            _ => None,
        }
    }

    fn max_width(&self, c: char, model: &Model, k: usize) -> f64 {
        let p = prior(c);
        let ew = match model {
            Model::Learned(l) => l.width(c, k, p.w * self.scale).0,
            Model::Prior => p.w * self.scale,
        };
        2.2 * ew + 0.6
    }

    fn align(&self, model: &Model, k: usize) -> Option<Path> {
        let n = self.chars.len();
        let nc = self.cands.len();
        if n == 0 || self.pts.len() < 2 {
            return None;
        }
        let end = nc - 1;
        let inf = f64::INFINITY;
        let mut vit = vec![vec![inf; nc]; n + 1];
        let mut back = vec![vec![usize::MAX; nc]; n + 1];
        let mut trans: Vec<(usize, usize, usize, f64)> = Vec::new();
        vit[0][0] = 0.0;
        // Where each character should start, by the general widths: a letter
        // far from its expected place is not tried at all.
        let (lx, rx) = self.xr.query(0, self.pts.len());
        let extent = (rx - lx) / self.xh;
        let mut expect = Vec::with_capacity(n + 1);
        let mut acc = 0.0;
        for &c in &self.chars {
            expect.push(acc);
            acc += if c.is_whitespace() { 0.9 } else if is_gap_token(c) { 0.0 } else { prior(c).w * self.scale };
        }
        let band = 0.3 * extent + 2.0;
        for i in 0..n {
            let ch = self.chars[i];
            let last = i + 1 == n;
            // Beam: drop states far worse than the best one at this character.
            let best = vit[i].iter().copied().fold(inf, f64::min);
            for a in 0..nc {
                if !vit[i][a].is_finite() {
                    continue;
                }
                if vit[i][a] > best + BEAM || ((self.cands[a].x - lx) / self.xh - expect[i]).abs() > band {
                    continue;
                }
                let ca = self.cands[a];
                if ca.kind == Kind::End {
                    continue;
                }
                if is_gap_token(ch) {
                    if let Some(cost) = self.gap_token_cost(ch, &ca) {
                        trans.push((i, a, a, cost));
                        if vit[i][a] + cost < vit[i + 1][a] {
                            vit[i + 1][a] = vit[i][a] + cost;
                            back[i + 1][a] = a;
                        }
                    }
                    continue;
                }
                let s = ca.q;
                let max_w = self.max_width(ch, model, k) * if last { 4.0 } else { 1.0 };
                let mut acc = Acc::new(s);
                for b in a + 1..nc {
                    let cb = self.cands[b];
                    let e = self.end_of(&cb);
                    if e < s + 2 {
                        continue;
                    }
                    let (xmin, xmax) = self.xr.query(s, e);
                    if (xmax - xmin) / self.xh > max_w {
                        break;
                    }
                    if (cb.kind == Kind::End) != last {
                        continue;
                    }
                    let g = self.seg_to(&mut acc, e);
                    let mut cost = self.seg_cost(ch, s, e, &g, model, k) + cb.cost;
                    if cb.kind == Kind::Lift && !last && !is_gap_token(self.chars[i + 1]) && cb.gap > 0.55 {
                        cost += (cb.gap - 0.55) * 6.0;
                    }
                    trans.push((i, a, b, cost));
                    if vit[i][a] + cost < vit[i + 1][b] {
                        vit[i + 1][b] = vit[i][a] + cost;
                        back[i + 1][b] = a;
                    }
                }
            }
        }
        if !vit[n][end].is_finite() {
            return None;
        }
        let mut cuts = vec![0; n + 1];
        cuts[n] = end;
        for i in (0..n).rev() {
            cuts[i] = back[i + 1][cuts[i + 1]];
        }

        // Forward–backward: probability of each chosen cut.
        let softmin = |x: f64, y: f64| {
            if !x.is_finite() {
                return y;
            }
            if !y.is_finite() {
                return x;
            }
            x.min(y) - (-(x - y).abs()).exp().ln_1p()
        };
        let mut alpha = vec![vec![inf; nc]; n + 1];
        alpha[0][0] = 0.0;
        for &(i, a, b, c) in &trans {
            alpha[i + 1][b] = softmin(alpha[i + 1][b], alpha[i][a] + c / CONF_T);
        }
        let mut beta = vec![vec![inf; nc]; n + 1];
        beta[n][end] = 0.0;
        for &(i, a, b, c) in trans.iter().rev() {
            beta[i][a] = softmin(beta[i][a], c / CONF_T + beta[i + 1][b]);
        }
        let z = alpha[n][end];
        // Probability that boundary i lies near the chosen cut (cuts a few
        // points apart along the same connector are the same cut).
        let near = 0.2 * self.xh;
        let post = |i: usize, c: usize| {
            let x = self.cands[c].x;
            let mut p = 0.0;
            for (d, cand) in self.cands.iter().enumerate() {
                if (cand.x - x).abs() <= near && alpha[i][d].is_finite() && beta[i][d].is_finite() {
                    p += (z - alpha[i][d] - beta[i][d]).exp();
                }
            }
            p.clamp(0.0, 1.0)
        };
        let conf = (0..n).map(|i| post(i, cuts[i]).min(post(i + 1, cuts[i + 1]))).collect();
        Some(Path { cuts, conf })
    }

    fn result(&self, path: Option<&Path>) -> AlignedLine {
        let mut labels: Vec<Vec<i32>> = self.src.iter().map(|s| vec![-1; s.len()]).collect();
        let mut out = AlignedLine { slant: self.slant, baseline: self.base, x_height: self.xh, ..Default::default() };
        let Some(path) = path else {
            out.labels = labels;
            return out;
        };
        let n = self.chars.len();
        // Main ink.
        let mut ranges: Vec<Option<(usize, usize)>> = vec![None; n];
        for i in 0..n {
            if is_gap_token(self.chars[i]) {
                continue;
            }
            let s = self.cands[path.cuts[i]].q;
            let e = self.end_of(&self.cands[path.cuts[i + 1]]);
            ranges[i] = Some((s, e));
            for p in &self.pts[s..e] {
                labels[p.s][p.i] = i as i32;
            }
        }
        // Marks go to the letter they lie over (or to an apostrophe between letters).
        let mut extra_of: Vec<Vec<usize>> = vec![Vec::new(); n];
        for &k in &self.extras {
            let s = &self.src[k];
            let (mut mn, mut mx) = (f64::INFINITY, f64::NEG_INFINITY);
            for p in s {
                let x = p.x - self.slant * (p.y - self.base);
                mn = mn.min(x);
                mx = mx.max(x);
            }
            let cx = (mn + mx) / 2.0;
            let mut best: Option<(f64, usize)> = None;
            for i in 0..n {
                let d = if let Some((a, b)) = ranges[i] {
                    let (xmin, xmax) = self.xr.query(a, b);
                    let m = 0.05 * self.xh;
                    let d = if cx >= xmin - m && cx <= xmax + m { 0.0 } else { (cx - xmin).abs().min((cx - xmax).abs()) / self.xh };
                    d - if prior(self.chars[i]).marked { 0.15 } else { 0.0 }
                } else if is_gap_token(self.chars[i]) && !self.chars[i].is_whitespace() {
                    (cx - self.cands[path.cuts[i]].x).abs() / self.xh - 0.2
                } else {
                    continue;
                };
                if best.is_none_or(|(bd, _)| d < bd) {
                    best = Some((d, i));
                }
            }
            if let Some((_, i)) = best {
                extra_of[i].push(k);
                for l in labels[k].iter_mut() {
                    *l = i as i32;
                }
            }
        }
        for i in 0..n {
            if ranges[i].is_none() && extra_of[i].is_empty() {
                continue;
            }
            let mut strokes: Vec<Vec<InkPoint>> = Vec::new();
            let mut entry = None;
            let mut exit = None;
            if let Some((s, e)) = ranges[i] {
                let mut cur: Option<usize> = None;
                for p in &self.pts[s..e] {
                    if cur != Some(p.s) {
                        strokes.push(Vec::new());
                        cur = Some(p.s);
                    }
                    strokes.last_mut().unwrap().push(self.src[p.s][p.i]);
                }
                let cs = &self.cands[path.cuts[i]];
                let ce = &self.cands[path.cuts[i + 1]];
                let first = strokes.first().and_then(|s| s.first()).copied();
                let lastp = strokes.last().and_then(|s| s.last()).copied();
                entry = first.map(|p| Anchor { x: p.x, y: p.y, connect: cs.kind == Kind::In });
                exit = lastp.map(|p| Anchor { x: p.x, y: p.y, connect: ce.kind == Kind::In });
            }
            for &k in &extra_of[i] {
                strokes.push(self.src[k].clone());
            }
            out.letters.push(AlignedLetter {
                ch: self.chars[i].to_string(),
                index: i,
                strokes,
                entry,
                exit,
                confidence: path.conf[i],
            });
        }
        out.labels = labels;
        out.ok = true;
        out
    }
}

// ---------------------------------------------------------------------------
// Models

enum Model<'m> {
    Prior,
    Learned(&'m Learned),
}

struct Inst {
    conf: f64,
    line: usize,
    w: f64,
    feat: [(f64, f64); FEAT],
    asc: f64,
    desc: f64,
    down: u32,
}

/// The writer's own letters, cut on the previous pass.
struct Learned {
    by: HashMap<char, Vec<Inst>>,
}

impl Learned {
    fn new(lines: &[Line], paths: &[Option<Path>]) -> Learned {
        let mut by: HashMap<char, Vec<Inst>> = HashMap::new();
        for (k, (l, p)) in lines.iter().zip(paths).enumerate() {
            let Some(p) = p else { continue };
            for (i, &c) in l.chars.iter().enumerate() {
                if is_gap_token(c) {
                    continue;
                }
                let s = l.cands[p.cuts[i]].q;
                let e = l.end_of(&l.cands[p.cuts[i + 1]]);
                if e < s + 2 {
                    continue;
                }
                let g = l.seg(s, e);
                let (asc, desc) = l.zones(&g);
                by.entry(c).or_default().push(Inst {
                    conf: p.conf[i],
                    line: k,
                    w: (g.xmax - g.xmin) / l.xh,
                    feat: l.feat(s, e, g.xmin),
                    asc,
                    desc,
                    down: g.down,
                });
            }
        }
        // Learn from the sure cuts; a letter cut unsurely everywhere keeps all of them.
        for v in by.values_mut() {
            if v.iter().filter(|i| i.conf >= MIN_CONF).count() >= 2 {
                v.retain(|i| i.conf >= MIN_CONF);
            }
        }
        Learned { by }
    }

    /// Expected width and its spread for a letter of line `k`, from the same
    /// letter in other lines, pulled towards the general table.
    fn width(&self, c: char, k: usize, prior_w: f64) -> (f64, f64) {
        let Some(v) = self.by.get(&c) else { return (prior_w, 0.3 * prior_w + 0.15) };
        let (mut n, mut sum) = (0.0, 0.0);
        for i in v.iter().filter(|i| i.line != k) {
            n += 1.0;
            sum += i.w;
        }
        if n == 0.0 {
            return (prior_w, 0.3 * prior_w + 0.15);
        }
        let mean = (sum + prior_w) / (n + 1.0);
        let var = v.iter().filter(|i| i.line != k).map(|i| (i.w - mean).powi(2)).sum::<f64>() / n;
        (mean, var.sqrt().max(0.15 * mean) + 0.1)
    }

    /// Zones and down-strokes compared with the same letter in other lines
    /// (None while there are fewer than two of them).
    fn habits(&self, c: char, k: usize, asc: f64, desc: f64, down: u32) -> Option<f64> {
        let (mut n, mut ea, mut ed, mut dd) = (0.0, 0.0, 0.0, f64::INFINITY);
        for i in self.by.get(&c)?.iter().filter(|i| i.line != k) {
            n += 1.0;
            ea += i.asc;
            ed += i.desc;
            dd = dd.min((i.down as f64 - down as f64).abs());
        }
        if n < 2.0 {
            return None;
        }
        Some(3.0 * ((asc - ea / n).abs() + (desc - ed / n).abs()) + 0.7 * dd)
    }

    fn shape_cost(&self, c: char, k: usize, f: &[(f64, f64); FEAT]) -> f64 {
        self.distance(c, k, f).map_or(0.0, |d| SHAPE_W * d)
    }

    /// Mean distance to the two closest instances of the letter in other lines.
    fn distance(&self, c: char, k: usize, f: &[(f64, f64); FEAT]) -> Option<f64> {
        // The two smallest distances, without sorting.
        let (mut b1, mut b2) = (f64::INFINITY, f64::INFINITY);
        for i in self.by.get(&c)?.iter().filter(|i| i.line != k) {
            let mut d = 0.0;
            for (a, b) in i.feat.iter().zip(f) {
                let (dx, dy) = (a.0 - b.0, a.1 - b.1);
                d += (dx * dx + dy * dy).sqrt();
            }
            d /= FEAT as f64;
            if d < b1 {
                b2 = b1;
                b1 = d;
            } else if d < b2 {
                b2 = d;
            }
        }
        if !b1.is_finite() {
            return None;
        }
        Some(if b2.is_finite() { (b1 + b2) / 2.0 } else { b1 })
    }
}
