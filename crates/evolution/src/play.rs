//! Playing games and puzzles with fixed node limits (brief §8: the same game on any machine).

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use chess_core::{Color, Game};
use chess_engine::eval::Evaluator;
use chess_engine::{Limits, Searcher};

/// Transposition table per player, small on purpose: many games run side by side.
const TABLE_MB: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    /// Start: "startpos" or a FEN.
    pub start: String,
    /// Moves played from the start before the bots took over (an opening or a puzzle's first move).
    pub prelude: Vec<String>,
    pub moves: Vec<String>,
    /// "1-0", "0-1" or "1/2-1/2".
    pub result: String,
    /// checkmate, stalemate, threefold, fifty-moves, insufficient-material or ply-limit.
    pub reason: String,
}

impl GameRecord {
    /// Points for white: 1, 0.5 or 0.
    pub fn white_points(&self) -> f64 {
        match self.result.as_str() {
            "1-0" => 1.0,
            "0-1" => 0.0,
            _ => 0.5,
        }
    }
}

pub struct Player {
    searcher: Searcher,
}

impl Player {
    pub fn new(eval: Arc<Evaluator>) -> Player {
        Player { searcher: Searcher::with_evaluator(TABLE_MB, eval) }
    }

    pub fn best(&mut self, game: &Game, nodes: u64, stop: &AtomicBool) -> Option<chess_core::Move> {
        let limits = Limits { nodes, time: None, ..Limits::default() };
        self.searcher.search(game, limits, stop, |_| {}).map(|o| o.best)
    }
}

/// Plays one game. `white` and `black` think `nodes` nodes per move. A game longer than
/// `max_plies` (after the prelude) is a draw by ply limit. Returns `None` if stopped or if the
/// start is not a legal position.
pub fn play_game(
    start: &str,
    prelude: &[String],
    white: &Arc<Evaluator>,
    black: &Arc<Evaluator>,
    nodes: u64,
    max_plies: usize,
    stop: &AtomicBool,
) -> Option<GameRecord> {
    let mut game = Game::from_uci(start, prelude).ok()?;
    let mut players = [Player::new(white.clone()), Player::new(black.clone())];
    let mut moves = Vec::new();
    let reason;
    let result;
    loop {
        let status = game.status();
        if status.game_over() {
            let loser = game.current().side();
            (result, reason) = if status.checkmate {
                (if loser == Color::White { "0-1" } else { "1-0" }, "checkmate")
            } else if status.stalemate {
                ("1/2-1/2", "stalemate")
            } else if status.threefold {
                ("1/2-1/2", "threefold")
            } else if status.fifty_moves {
                ("1/2-1/2", "fifty-moves")
            } else {
                ("1/2-1/2", "insufficient-material")
            };
            break;
        }
        if moves.len() >= max_plies {
            (result, reason) = ("1/2-1/2", "ply-limit");
            break;
        }
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        let side = game.current().side().index();
        let mv = players[side].best(&game, nodes, stop)?;
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        moves.push(mv.uci());
        game.play(mv);
    }
    Some(GameRecord {
        start: start.to_string(),
        prelude: prelude.to_vec(),
        moves,
        result: result.to_string(),
        reason: reason.to_string(),
    })
}

/// Solves a puzzle in Lichess form: `moves[0]` is the opponent's move, then the solver's
/// moves alternate with forced replies. A move counts if it is the expected one, or any
/// mate on the last step. Returns `Some(true)` if solved, `None` if stopped or malformed.
pub fn solve_puzzle(fen: &str, line: &[String], eval: &Arc<Evaluator>, nodes: u64, stop: &AtomicBool) -> Option<bool> {
    if line.len() < 2 || line.len() % 2 != 0 {
        return None;
    }
    let mut game = Game::from_uci(fen, &line[..1]).ok()?;
    let mut player = Player::new(eval.clone());
    for step in (1..line.len()).step_by(2) {
        let mv = player.best(&game, nodes, stop)?;
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        let expected = game.current().parse_uci(&line[step]).ok()?;
        let last = step == line.len() - 1;
        if mv != expected {
            if !last {
                return Some(false);
            }
            game.play(mv);
            return Some(game.status().checkmate);
        }
        game.play(mv);
        if !last {
            let reply = game.current().parse_uci(&line[step + 1]).ok()?;
            game.play(reply);
        }
    }
    Some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default() -> Arc<Evaluator> {
        Arc::new(Evaluator::default())
    }

    #[test]
    fn games_are_legal_finished_and_repeatable() {
        let stop = AtomicBool::new(false);
        let opening = crate::openings::moves(0);
        let a = play_game("startpos", &opening, &default(), &default(), 800, 60, &stop).unwrap();
        let b = play_game("startpos", &opening, &default(), &default(), 800, 60, &stop).unwrap();
        assert_eq!(a, b, "node limits make games repeatable");
        let all: Vec<String> = a.prelude.iter().chain(a.moves.iter()).cloned().collect();
        assert!(Game::from_uci("startpos", &all).is_ok());
        assert!(["1-0", "0-1", "1/2-1/2"].contains(&a.result.as_str()));
        assert!(a.moves.len() <= 60);
    }

    #[test]
    fn mate_is_found_and_scored() {
        let stop = AtomicBool::new(false);
        // White mates with Rb8 after black's a8a2.
        let g = play_game("r5k1/5ppp/8/8/8/8/5PPP/1R4K1 b - - 0 1", &["a8a2".into()], &default(), &default(), 5_000, 10, &stop)
            .unwrap();
        assert_eq!((g.result.as_str(), g.reason.as_str(), g.moves.len()), ("1-0", "checkmate", 1));
        let line: Vec<String> = ["a8a2", "b1b8"].map(String::from).to_vec();
        assert_eq!(solve_puzzle("r5k1/5ppp/8/8/8/8/5PPP/1R4K1 b - - 0 1", &line, &default(), 5_000, &stop), Some(true));
        let wrong: Vec<String> = ["a8a2", "g1f1"].map(String::from).to_vec();
        assert_eq!(solve_puzzle("r5k1/5ppp/8/8/8/8/5PPP/1R4K1 b - - 0 1", &wrong, &default(), 5_000, &stop), Some(true),
            "any mate on the last step counts");
        assert_eq!(solve_puzzle("bad fen", &line, &default(), 5_000, &stop), None);
    }

    #[test]
    fn stop_interrupts() {
        let stop = AtomicBool::new(true);
        assert!(play_game("startpos", &[], &default(), &default(), 800, 60, &stop).is_none());
    }
}
