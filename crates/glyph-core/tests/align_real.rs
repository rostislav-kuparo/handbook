//! Cutting REAL written lines: files saved by «Почерк → Проверка разрезки →
//! Сохранить строки в файл», put into `backup/` (gitignored).
//!
//! Each line carries the cut the writer judged and the letters they marked as
//! wrong. Letters judged right are ground truth: the bench checks that the
//! aligner still cuts them the same way; letters judged wrong should now be
//! cut differently (whether better is for the writer to see). Also: how many
//! of the wrong letters the aligner itself calls unsure.
//!
//! Run: cargo test -p glyph-core --release --test align_real -- --ignored --nocapture

use glyph_core::align::{align_lines, WrittenLine};
use glyph_core::InkPoint;
use serde::Deserialize;

#[derive(Deserialize)]
struct Judged {
    labels: Vec<Vec<i32>>,
    wrong: Vec<usize>,
}

#[derive(Deserialize)]
struct Saved {
    text: String,
    strokes: Vec<Vec<InkPoint>>,
    judged: Option<Judged>,
}

#[derive(Deserialize)]
struct File {
    lines: Vec<Saved>,
}

/// Fraction of letter i's points (in `a`) that `b` also gives to i, and the other way round.
fn agreement(a: &[Vec<i32>], b: &[Vec<i32>], i: i32) -> f64 {
    let (mut both, mut in_a, mut in_b) = (0usize, 0usize, 0usize);
    for (sa, sb) in a.iter().zip(b) {
        for (&x, &y) in sa.iter().zip(sb) {
            in_a += (x == i) as usize;
            in_b += (y == i) as usize;
            both += (x == i && y == i) as usize;
        }
    }
    if in_a == 0 || in_b == 0 {
        return 0.0;
    }
    (both as f64 / in_a as f64).min(both as f64 / in_b as f64)
}

#[test]
#[ignore]
fn align_real_lines() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../backup");
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let mut saved: Vec<Saved> = Vec::new();
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !(name.contains("written-lines") || name.starts_with("Строки для разрезки")) || !name.ends_with(".json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
        match serde_json::from_str::<File>(&text) {
            Ok(f) => {
                eprintln!("{name}: строк {}", f.lines.len());
                saved.extend(f.lines);
            }
            Err(err) => eprintln!("{name}: не читается ({err})"),
        }
    }
    if saved.is_empty() {
        eprintln!("в backup/ нет файлов «Строки для разрезки …json» — пропуск");
        return;
    }
    let lines: Vec<WrittenLine> = saved.iter().map(|s| WrittenLine { text: s.text.clone(), strokes: s.strokes.clone() }).collect();
    let passes: usize = std::env::var("ALIGN_PASSES").ok().and_then(|v| v.parse().ok()).unwrap_or(5);
    let started = std::time::Instant::now();
    let res = align_lines(&lines, passes);
    eprintln!("проходов {passes}, {:.1} с", started.elapsed().as_secs_f64());

    let (mut judged_right, mut still_right) = (0usize, 0usize);
    let (mut judged_wrong, mut now_different, mut wrong_unsure) = (0usize, 0usize, 0usize);
    let (mut right_unsure, mut failed) = (0usize, 0usize);
    for (s, r) in saved.iter().zip(&res) {
        if !r.ok {
            failed += 1;
            eprintln!("  не разрезана: «{}»", s.text);
            continue;
        }
        if std::env::var("ALIGN_SHOW").is_ok() {
            let cut: Vec<String> = r.letters.iter().map(|l| format!("{}{:.0}", l.ch, l.confidence * 9.0)).collect();
            eprintln!("  {} → {}", s.text, cut.join(" "));
        }
        let Some(j) = &s.judged else { continue };
        for l in &r.letters {
            let i = l.index as i32;
            let unsure = l.confidence < 0.3;
            if j.wrong.contains(&l.index) {
                judged_wrong += 1;
                if agreement(&j.labels, &r.labels, i) < 0.8 {
                    now_different += 1;
                }
                if unsure {
                    wrong_unsure += 1;
                }
            } else {
                judged_right += 1;
                if agreement(&j.labels, &r.labels, i) >= 0.8 {
                    still_right += 1;
                }
                if unsure {
                    right_unsure += 1;
                }
            }
        }
    }
    let pct = |a: usize, b: usize| 100.0 * a as f64 / b.max(1) as f64;
    let total = judged_right + judged_wrong;
    eprintln!("оценено букв: {total}; ошибок по отметкам: {judged_wrong} ({:.1}%)", pct(judged_wrong, total));
    eprintln!("  верные по отметкам режутся так же: {still_right}/{judged_right} ({:.1}%)", pct(still_right, judged_right));
    eprintln!("  отмеченные ошибки режутся иначе: {now_different}/{judged_wrong}");
    eprintln!(
        "  неуверенными названы: ошибок {wrong_unsure}/{judged_wrong}, верных {right_unsure}/{judged_right}; не разрезано строк: {failed}"
    );
}
