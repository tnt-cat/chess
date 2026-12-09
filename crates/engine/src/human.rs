//! Human-like move choice for the weak bot levels.
//!
//! The strong levels play the best move the search finds. A beginner does not: they often
//! overlook the opponent's reply and pick among "good enough" moves. This module scores every
//! legal move with a shallow search, but for some moves (the `oversight` share) it skips the
//! opponent's reply and looks only at the position right after the move — the way a beginner
//! takes a defended piece. Then it picks a move at random, weighted by score: moves close to the
//! best are likely, much worse moves are rare. A fixed seed gives a fixed move (for tests).

use std::sync::atomic::AtomicBool;

use chess_core::{Game, Move};

use crate::eval::evaluate;
use crate::search::{Limits, Score, Searcher};

/// How a weak level plays.
#[derive(Clone, Copy, Debug)]
pub struct Style {
    /// Search depth after our move (1 = look at the opponent's replies).
    pub depth: u32,
    /// Node limit for each candidate move, so the time is bounded on any machine.
    pub nodes: u64,
    /// Share of candidate moves judged without seeing the opponent's reply (0..1).
    pub oversight: f64,
    /// Softmax temperature in centipawns: larger means more random moves.
    pub temperature: f64,
}

/// The chosen move and its score from the bot's point of view (as the bot saw it).
#[derive(Clone, Copy, Debug)]
pub struct Choice {
    pub best: Move,
    pub score: Score,
}

/// Scores are clamped before the softmax so that mates and huge material swings stay comparable.
const CLAMP: i32 = 2_000;

pub fn choose(game: &Game, style: &Style, seed: u64, stop: &AtomicBool) -> Option<Choice> {
    let position = game.current();
    let moves = position.legal_moves();
    if moves.is_empty() {
        return None;
    }
    let mut rng = SplitMix(seed);
    let mut searcher = Searcher::new(1);
    let limits = Limits { depth: style.depth.max(1), nodes: style.nodes.max(1), time: None };

    let mut scored: Vec<(Move, i32)> = Vec::with_capacity(moves.len());
    for &mv in &moves {
        let mut child = game.clone();
        child.play(mv);
        let overlooked = rng.unit() < style.oversight;
        let status = child.status();
        let score = if status.checkmate && !overlooked {
            CLAMP
        } else if status.draw() && !overlooked {
            0
        } else if overlooked || status.game_over() {
            // Only the position right after the move, from our side: no reply is considered.
            -evaluate(child.current())
        } else {
            match searcher.search(&child, limits, stop, |_| {}) {
                Some(outcome) => -to_cp(outcome.score),
                None => -evaluate(child.current()),
            }
        };
        scored.push((mv, score.clamp(-CLAMP, CLAMP)));
    }

    let best = scored.iter().map(|&(_, s)| s).max().unwrap_or(0);
    let temperature = style.temperature.max(1.0);
    let weights: Vec<f64> = scored.iter().map(|&(_, s)| ((s - best) as f64 / temperature).exp()).collect();
    let total: f64 = weights.iter().sum();
    let mut pick = rng.unit() * total;
    let mut index = scored.len() - 1;
    for (i, w) in weights.iter().enumerate() {
        if pick < *w {
            index = i;
            break;
        }
        pick -= w;
    }
    let (best, score) = scored[index];
    Some(Choice { best, score: Score::Cp(score) })
}

fn to_cp(score: Score) -> i32 {
    match score {
        Score::Cp(cp) => cp,
        Score::Mate(n) if n > 0 => CLAMP + 100 - n,
        Score::Mate(n) => -CLAMP - 100 - n,
    }
}

/// Small deterministic random generator (SplitMix64).
struct SplitMix(u64);

impl SplitMix {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform number in [0, 1).
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{bot_level, Bot};

    fn style(level: u8) -> Style {
        match bot_level(level) {
            Some(Bot::Human(s)) => s,
            _ => panic!("level {level} is not a human-like level"),
        }
    }

    fn pick(fen: &str, level: u8, seed: u64) -> String {
        let game = Game::from_uci(fen, &[] as &[&str]).unwrap();
        choose(&game, &style(level), seed, &AtomicBool::new(false)).unwrap().best.uci()
    }

    #[test]
    fn same_seed_same_move_and_always_legal() {
        let fens = [
            "startpos",
            "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
            "8/8/4k3/8/2K5/8/3P4/8 w - - 0 1",
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        ];
        for fen in fens {
            let game = Game::from_uci(fen, &[] as &[&str]).unwrap();
            let legal: Vec<String> = game.current().legal_moves().iter().map(|m| m.uci()).collect();
            for level in [1, 2] {
                for seed in 0..20 {
                    let a = pick(fen, level, seed);
                    assert!(legal.contains(&a), "{a} is not legal in {fen}");
                    assert_eq!(a, pick(fen, level, seed));
                }
            }
        }
    }

    #[test]
    fn beginner_varies_its_moves() {
        let moves: std::collections::HashSet<String> = (0..60).map(|seed| pick("startpos", 1, seed)).collect();
        assert!(moves.len() >= 4, "only {moves:?}");
    }

    #[test]
    fn stronger_level_takes_a_free_queen_more_often() {
        // White can take the undefended black queen on d5 with the knight.
        let fen = "rnb1kbnr/pppp1ppp/8/3q4/8/2N5/PPPP1PPP/R1BQKBNR w KQkq - 0 1";
        let takes = |level| (0..100).filter(|&seed| pick(fen, level, seed) == "c3d5").count();
        let beginner = takes(1);
        let amateur = takes(2);
        assert!(amateur >= 70, "amateur took the queen {amateur}/100");
        assert!(beginner >= 30, "beginner took the queen {beginner}/100");
        assert!(amateur >= beginner, "amateur {amateur} < beginner {beginner}");
    }

    #[test]
    fn beginner_sometimes_misses_mate_in_one_amateur_rarely() {
        let fen = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";
        let mates = |level| (0..100).filter(|&seed| pick(fen, level, seed) == "a1a8").count();
        let amateur = mates(2);
        let beginner = mates(1);
        assert!(amateur >= 80, "amateur mated {amateur}/100");
        assert!(beginner < 100, "beginner never missed mate");
        assert!(beginner >= 40, "beginner mated only {beginner}/100");
    }

    #[test]
    fn stops_on_terminal_positions() {
        let game = Game::from_uci("startpos", &["f2f3", "e7e5", "g2g4", "d8h4"]).unwrap();
        assert!(choose(&game, &style(1), 1, &AtomicBool::new(false)).is_none());
    }
}
