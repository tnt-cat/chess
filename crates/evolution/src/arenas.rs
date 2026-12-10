//! Skill arenas (brief §9): every bot of a generation takes the same battery after the tournament.
//!
//! Positions come from the Lichess puzzle set in web/data/puzzles (brief §9, approved v0.4):
//! - task arenas (Tactical, Creativity): the bot must find the puzzle's moves within the node limit;
//! - game arenas (Attack, Defense, Endgame, Opening): the bot plays the solving side of the puzzle
//!   position against a fixed opponent (GENESIS-000, the same limits), score = points.
//! Positional, Conversion and Survival start from positions of the Lichess evaluation database
//! (web/data/evals, scripts/evals): the bot plays the side to move against GENESIS-000 from a balanced
//! quiet middlegame, a won position (must convert) or a worse one (must resist). Such a position is kept
//! as a `Puzzle` with no moves and the theme `eval:<category>`.
//! Human Simulation needs a human-move model; Speed is optional. They are listed as unavailable,
//! never faked.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::rng::Rng;

pub const VERSION: &str = "arenas-v1";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Puzzle {
    pub id: String,
    pub fen: String,
    pub moves: Vec<String>,
    pub rating: i32,
    pub themes: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Tasks,
    Games,
}

pub struct SkillDef {
    pub code: &'static str,
    pub mode: Mode,
    pub themes: &'static [&'static str],
    /// Why the arena cannot run yet; `None` when it can.
    pub missing: Option<&'static str>,
}

pub const SKILLS: [SkillDef; 11] = [
    SkillDef { code: "attack", mode: Mode::Games, themes: &["kingsideAttack", "queensideAttack", "attackingF2F7", "exposedKing"], missing: None },
    SkillDef { code: "defense", mode: Mode::Games, themes: &["defensiveMove"], missing: None },
    SkillDef { code: "positional", mode: Mode::Games, themes: &["eval:positional"], missing: None },
    SkillDef { code: "endgame", mode: Mode::Games, themes: &["endgame"], missing: None },
    SkillDef { code: "opening", mode: Mode::Games, themes: &["opening"], missing: None },
    SkillDef { code: "conversion", mode: Mode::Games, themes: &["eval:conversion"], missing: None },
    SkillDef { code: "survival", mode: Mode::Games, themes: &["eval:survival"], missing: None },
    SkillDef {
        code: "tactical",
        mode: Mode::Tasks,
        themes: &["fork", "pin", "skewer", "discoveredAttack", "doubleCheck", "deflection", "attraction", "mateIn1", "mateIn2", "mateIn3", "mateIn4", "mateIn5"],
        missing: None,
    },
    SkillDef { code: "creativity", mode: Mode::Tasks, themes: &["sacrifice", "quietMove", "clearance", "interference", "intermezzo", "zugzwang"], missing: None },
    SkillDef { code: "human", mode: Mode::Tasks, themes: &[], missing: Some("нужна модель ходов людей (позже)") },
    SkillDef { code: "speed", mode: Mode::Games, themes: &[], missing: Some("необязательная арена, выключена") },
];

/// The arena plan of one generation: which puzzles each skill uses. Same for every bot.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPlan {
    pub code: String,
    pub mode: Mode,
    pub available: bool,
    pub reason: Option<String>,
    pub items: Vec<Puzzle>,
}

/// Loads every puzzle from web/data/puzzles (index.json + rating files) and the evaluated start positions
/// from the folder next to it, web/data/evals. A missing set → nothing from it.
pub fn load_puzzles(dir: &Path) -> Vec<Puzzle> {
    let mut all = read_puzzles(|name| std::fs::read_to_string(dir.join(name)).ok());
    if let Some(evals) = dir.parent().map(|p| p.join("evals")) {
        all.extend(read_evals(|name| std::fs::read_to_string(evals.join(name)).ok()));
    }
    all
}

/// Start positions from web/data/evals (index.json + one file per category), as puzzles with no moves
/// and the theme `eval:<category>`. Only the three known file names are asked for.
pub fn read_evals(read: impl Fn(&str) -> Option<String>) -> Vec<Puzzle> {
    #[derive(Deserialize)]
    struct Entry {
        file: String,
    }
    #[derive(Deserialize)]
    struct Index {
        files: Vec<Entry>,
    }
    #[derive(Deserialize)]
    struct Position {
        id: String,
        fen: String,
    }
    #[derive(Deserialize)]
    struct File {
        category: String,
        positions: Vec<Position>,
    }
    const CATEGORIES: [&str; 3] = ["positional", "conversion", "survival"];
    let Some(text) = read("index.json") else { return Vec::new() };
    let Ok(index) = serde_json::from_str::<Index>(&text) else { return Vec::new() };
    let mut all = Vec::new();
    for e in index.files {
        let Some(category) = CATEGORIES.iter().find(|c| e.file == format!("{c}.json")) else { continue };
        let Some(Ok(f)) = read(&e.file).map(|t| serde_json::from_str::<File>(&t)) else { continue };
        if f.category != *category {
            continue;
        }
        all.extend(f.positions.into_iter().filter(|p| p.id.len() <= 16 && p.fen.len() <= 100).map(|p| Puzzle {
            id: p.id,
            fen: p.fen,
            moves: Vec::new(),
            rating: 0,
            themes: vec![format!("eval:{category}")],
        }));
    }
    all
}

/// The same from any source of files by name (the browser passes fetched texts).
/// Only plain rating file names listed in index.json are asked for.
pub fn read_puzzles(read: impl Fn(&str) -> Option<String>) -> Vec<Puzzle> {
    #[derive(Deserialize)]
    struct Bucket {
        file: String,
    }
    #[derive(Deserialize)]
    struct Index {
        buckets: Vec<Bucket>,
    }
    #[derive(Deserialize)]
    struct File {
        puzzles: Vec<Puzzle>,
    }
    let Some(text) = read("index.json") else { return Vec::new() };
    let Ok(index) = serde_json::from_str::<Index>(&text) else { return Vec::new() };
    let mut all = Vec::new();
    for b in index.buckets {
        // Only plain rating file names, never paths.
        if !(b.file.len() == 10 && b.file.starts_with('r') && b.file.ends_with(".json") && b.file[1..5].chars().all(|c| c.is_ascii_digit())) {
            continue;
        }
        if let Some(text) = read(&b.file) {
            if let Ok(f) = serde_json::from_str::<File>(&text) {
                all.extend(f.puzzles.into_iter().filter(|p| p.moves.len() >= 2 && p.moves.len() % 2 == 0 && p.moves.len() <= 12));
            }
        }
    }
    all
}

/// Picks `tasks` puzzles for each task arena and `games` for each game arena, rating 1000–2200,
/// deterministically from `seed`, preferring puzzles not used by another skill.
pub fn plan(puzzles: &[Puzzle], seed: u64, tasks: usize, games: usize) -> Vec<SkillPlan> {
    let mut used = HashSet::new();
    let mut plans = Vec::new();
    for (k, def) in SKILLS.iter().enumerate() {
        if let Some(reason) = def.missing {
            plans.push(SkillPlan { code: def.code.into(), mode: def.mode, available: false, reason: Some(reason.into()), items: Vec::new() });
            continue;
        }
        let want = if def.mode == Mode::Tasks { tasks } else { games };
        // Evaluated start positions (no moves) have no rating; puzzles are taken at rating 1000–2200.
        let mut pool: Vec<&Puzzle> = puzzles
            .iter()
            .filter(|p| (p.moves.is_empty() || (1000..2200).contains(&p.rating)) && p.themes.iter().any(|t| def.themes.contains(&t.as_str())))
            .collect();
        pool.sort_by(|a, b| a.id.cmp(&b.id));
        let mut rng = Rng::new(Rng::derive(seed, k as u64 + 1));
        rng.shuffle(&mut pool);
        pool.sort_by_key(|p| used.contains(&p.id)); // stable: unused first, shuffled order kept
        let items: Vec<Puzzle> = pool.into_iter().take(want).cloned().collect();
        for p in &items {
            used.insert(p.id.clone());
        }
        let available = items.len() >= want.min(4).max(1);
        plans.push(SkillPlan {
            code: def.code.into(),
            mode: def.mode,
            available,
            reason: if available {
                None
            } else if def.themes.iter().any(|t| t.starts_with("eval:")) {
                Some("нет выборки оценок позиций Lichess (web/data/evals)".into())
            } else {
                Some("в базе задач мало позиций для этой арены".into())
            },
            items: if available { items } else { Vec::new() },
        });
    }
    plans
}

/// Score 0–100 with a 95% Wilson interval, from `points` out of `n`.
pub fn score(points: f64, n: usize) -> (f64, [f64; 2]) {
    if n == 0 {
        return (0.0, [0.0, 100.0]);
    }
    let n = n as f64;
    let p = points / n;
    let z = 1.96f64;
    let denom = 1.0 + z * z / n;
    let centre = (p + z * z / (2.0 * n)) / denom;
    let half = z * ((p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt()) / denom;
    let r = |x: f64| (x * 1000.0).round() / 10.0;
    (r(p), [r((centre - half).max(0.0)), r((centre + half).min(1.0))])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn puzzle(id: &str, rating: i32, theme: &str) -> Puzzle {
        Puzzle { id: id.into(), fen: "x".into(), moves: vec!["a".into(), "b".into()], rating, themes: vec![theme.into()] }
    }

    #[test]
    fn plan_is_deterministic_and_honest_about_missing_arenas() {
        let mut all = Vec::new();
        for i in 0..40 {
            all.push(puzzle(&format!("f{i}"), 1200, "fork"));
            all.push(puzzle(&format!("e{i}"), 1500, "endgame"));
        }
        all.push(puzzle("low", 600, "fork"));
        let a = plan(&all, 1, 10, 4);
        let b = plan(&all, 1, 10, 4);
        let ids = |p: &[SkillPlan]| p.iter().map(|s| s.items.iter().map(|x| x.id.clone()).collect::<Vec<_>>()).collect::<Vec<_>>();
        assert_eq!(ids(&a), ids(&b));
        let get = |code: &str| a.iter().find(|s| s.code == code).unwrap();
        assert!(get("tactical").available && get("tactical").items.len() == 10);
        assert!(get("tactical").items.iter().all(|p| p.id != "low"));
        assert!(get("endgame").available && get("endgame").items.len() == 4);
        assert!(!get("positional").available && get("positional").reason.is_some());
        assert!(!get("attack").available, "no attack puzzles in this set");
        assert_eq!(a.len(), 11);
    }

    #[test]
    fn evaluated_positions_are_read_by_known_names_only() {
        let files = std::collections::HashMap::from([
            ("index.json", r#"{"files":[{"file":"positional.json"},{"file":"../secret.json"},{"file":"survival.json"}]}"#.to_string()),
            ("positional.json", r#"{"category":"positional","positions":[{"id":"Eabc","fen":"8/8/8/8/8/8/8/K6k w - - 0 1","cp":0}]}"#.to_string()),
            ("survival.json", r#"{"category":"conversion","positions":[{"id":"Ex","fen":"x"}]}"#.to_string()),
            ("../secret.json", r#"{"category":"positional","positions":[{"id":"S","fen":"x"}]}"#.to_string()),
        ]);
        let all = read_evals(|name| files.get(name).cloned());
        assert_eq!(all.len(), 1, "a wrong name or a category that does not match its file is skipped");
        assert!(all[0].moves.is_empty() && all[0].themes == ["eval:positional"]);
        let mut pool = all.clone();
        for i in 0..12 {
            pool.push(Puzzle { id: format!("E{i}"), fen: "x".into(), moves: vec![], rating: 0, themes: vec!["eval:positional".into()] });
        }
        let get = |plans: &[SkillPlan], code: &str| plans.iter().find(|s| s.code == code).cloned().unwrap();
        let plans = plan(&pool, 7, 10, 10);
        assert!(get(&plans, "positional").available && get(&plans, "positional").items.len() == 10);
        assert!(get(&plans, "conversion").reason.as_deref().unwrap().contains("web/data/evals"));
    }

    /// The set in the repository (when there is one): every category is present, and the Lichess
    /// evaluation agrees in sign with our own engine in most won and lost positions (it is White's view,
    /// turned to the side to move by select.py's categories).
    #[test]
    fn evaluated_positions_in_the_repository_agree_with_our_engine() {
        use chess_engine::{Limits, Score, Searcher};
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/data/evals");
        let all = read_evals(|name| std::fs::read_to_string(dir.join(name)).ok());
        if all.is_empty() {
            eprintln!("no web/data/evals yet: skipped");
            return;
        }
        let stop = std::sync::atomic::AtomicBool::new(false);
        for (category, sign) in [("eval:conversion", 1), ("eval:survival", -1), ("eval:positional", 0)] {
            let set: Vec<&Puzzle> = all.iter().filter(|p| p.themes[0] == category).collect();
            assert!(set.len() >= 50, "{category}: {}", set.len());
            if sign == 0 {
                continue;
            }
            let mut agree = 0;
            let sample: Vec<&&Puzzle> = set.iter().take(40).collect();
            for p in &sample {
                let game = chess_core::Game::from_uci(&p.fen, &[] as &[String]).expect("checked by scripts/evals/check.cjs");
                let out = Searcher::new(4).search(&game, Limits { nodes: 20_000, time: None, ..Limits::default() }, &stop, |_| {}).unwrap();
                let ours = match out.score {
                    Score::Cp(cp) => cp.signum(),
                    Score::Mate(m) => m.signum(),
                };
                if ours == sign {
                    agree += 1;
                }
            }
            eprintln!("{category}: our engine agrees in {agree} of {}", sample.len());
            assert!(agree * 10 >= sample.len() * 7, "{category}: our engine agrees in {agree} of {}", sample.len());
        }
    }

    #[test]
    fn wilson_interval() {
        let (s, [lo, hi]) = score(10.0, 20);
        assert_eq!(s, 50.0);
        assert!(lo > 25.0 && lo < 35.0 && hi > 65.0 && hi < 75.0);
        assert_eq!(score(0.0, 0).0, 0.0);
        let (s, [_, hi]) = score(20.0, 20);
        assert_eq!((s, hi), (100.0, 100.0));
    }
}
