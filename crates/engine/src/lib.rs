//! Chess Engine: the project's own engine. Uses chess-core for the rules.

#![forbid(unsafe_code)]

pub mod clock;
pub mod eval;
pub mod human;
pub mod search;
pub mod uci;

use std::time::Duration;

pub use human::{Choice, Style};
pub use search::{Info, Limits, Outcome, Score, Searcher};

pub const NAME: &str = "Chess Engine 0.1";

/// Highest bot level offered on the site.
pub const MAX_LEVEL: u8 = 5;

/// How the bot plays at a site level.
#[derive(Clone, Copy, Debug)]
pub enum Bot {
    /// Weak, human-like levels: a random choice among scored moves (see `human`).
    Human(Style),
    /// Strong levels: the best move the search finds within the limits.
    Search(Limits),
}

/// Bot levels on the site: 1 beginner, 2 amateur, 3 experienced, 4 strong, 5 maximum.
/// Levels 1–2 are an experiment, to be calibrated against the owner's games.
pub fn bot_level(level: u8) -> Option<Bot> {
    let human = |depth, nodes, oversight, temperature| Bot::Human(Style { depth, nodes, oversight, temperature });
    let search = |depth, nodes, ms| Bot::Search(Limits { depth, nodes, time: Some(Duration::from_millis(ms)) });
    Some(match level {
        1 => human(1, 3_000, 0.30, 150.0),
        2 => human(2, 6_000, 0.12, 60.0),
        3 => search(2, 2_000, 300),
        4 => search(5, 60_000, 1_200),
        5 => search(8, 400_000, 3_500),
        _ => return None,
    })
}
