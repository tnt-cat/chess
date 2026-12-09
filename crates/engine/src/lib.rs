//! Chess Engine: the project's own engine. Uses chess-core for the rules.

#![forbid(unsafe_code)]

pub mod eval;
pub mod search;
pub mod uci;

use std::time::Duration;

pub use search::{Info, Limits, Outcome, Score, Searcher};

pub const NAME: &str = "Chess Engine 0.1";

/// Search limits for the bot levels offered on the site: 1 fast, 2 normal, 3 deeper.
pub fn level_limits(level: u8) -> Option<Limits> {
    let (depth, nodes, ms) = match level {
        1 => (2, 2_000, 300),
        2 => (5, 60_000, 1_200),
        3 => (8, 400_000, 3_500),
        _ => return None,
    };
    Some(Limits { depth, nodes, time: Some(Duration::from_millis(ms)) })
}
