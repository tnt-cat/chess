//! Skill arenas (brief §9): every bot of a generation takes the same battery after the tournament.
//!
//! Positions come from the Lichess puzzle set in web/data/puzzles (brief §9, approved v0.4):
//! - task arenas (Tactical, Creativity): the bot must find the puzzle's moves within the node limit;
//! - game arenas (Attack, Defense, Endgame, Opening): the bot plays the solving side of the puzzle
//!   position against a fixed opponent (GENESIS-000, the same limits), score = points.
//! Positional, Conversion and Survival need the Lichess evaluation database (not imported yet);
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
    SkillDef { code: "positional", mode: Mode::Games, themes: &[], missing: Some("нужна база оценок позиций Lichess (ещё не импортирована)") },
    SkillDef { code: "endgame", mode: Mode::Games, themes: &["endgame"], missing: None },
    SkillDef { code: "opening", mode: Mode::Games, themes: &["opening"], missing: None },
    SkillDef { code: "conversion", mode: Mode::Games, themes: &[], missing: Some("нужна база оценок позиций Lichess (ещё не импортирована)") },
    SkillDef { code: "survival", mode: Mode::Games, themes: &[], missing: Some("нужна база оценок позиций Lichess (ещё не импортирована)") },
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

/// Loads every puzzle from web/data/puzzles (index.json + rating files). Missing set → empty.
pub fn load_puzzles(dir: &Path) -> Vec<Puzzle> {
    read_puzzles(|name| std::fs::read_to_string(dir.join(name)).ok())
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
        let mut pool: Vec<&Puzzle> = puzzles
            .iter()
            .filter(|p| (1000..2200).contains(&p.rating) && p.themes.iter().any(|t| def.themes.contains(&t.as_str())))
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
            reason: if available { None } else { Some("в базе задач мало позиций для этой арены".into()) },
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
    fn wilson_interval() {
        let (s, [lo, hi]) = score(10.0, 20);
        assert_eq!(s, 50.0);
        assert!(lo > 25.0 && lo < 35.0 && hi > 65.0 && hi < 75.0);
        assert_eq!(score(0.0, 0).0, 0.0);
        let (s, [_, hi]) = score(20.0, 20);
        assert_eq!((s, hi), (100.0, 100.0));
    }
}
