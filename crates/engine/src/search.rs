//! Alpha-beta search: iterative deepening, principal variation search,
//! quiescence, transposition table, killer and history move ordering,
//! check extension, repetition and fifty-move draws.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::clock::Instant;

use chess_core::{Game, Move, Position};

use crate::eval::{value, Evaluator};

pub const MATE: i32 = 32_000;
const MATE_BOUND: i32 = MATE - 1_000;
const INF: i32 = 32_500;
pub const MAX_PLY: usize = 96;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Score {
    /// Centipawns from the side to move's point of view.
    Cp(i32),
    /// Mate in this many moves; negative when the side to move gets mated.
    Mate(i32),
}

impl Score {
    fn from_internal(score: i32) -> Score {
        if score > MATE_BOUND {
            Score::Mate((MATE - score + 1) / 2)
        } else if score < -MATE_BOUND {
            Score::Mate(-(MATE + score + 1) / 2)
        } else {
            Score::Cp(score)
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub depth: u32,
    pub nodes: u64,
    pub time: Option<Duration>,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { depth: MAX_PLY as u32 - 8, nodes: u64::MAX, time: None }
    }
}

#[derive(Clone, Debug)]
pub struct Info {
    pub depth: u32,
    pub score: Score,
    pub nodes: u64,
    pub elapsed: Duration,
    pub pv: Vec<Move>,
}

#[derive(Clone, Debug)]
pub struct Outcome {
    pub best: Move,
    pub score: Score,
    pub depth: u32,
    pub nodes: u64,
    pub pv: Vec<Move>,
}

const EXACT: u8 = 0;
const LOWER: u8 = 1;
const UPPER: u8 = 2;

#[derive(Clone, Copy, Default)]
struct Entry {
    key: u64,
    mv: Option<Move>,
    score: i32,
    depth: i16,
    bound: u8,
}

pub struct Searcher {
    table: Vec<Entry>,
    killers: [[Option<Move>; 2]; MAX_PLY],
    history: Box<[[i32; 64]; 64]>,
    pv: Vec<Vec<Move>>,
    path: Vec<u64>,
    nodes: u64,
    stopped: bool,
    start: Instant,
    limits: Limits,
    eval: Arc<Evaluator>,
}

impl Searcher {
    /// `table_mb`: transposition table size in megabytes (at least one entry).
    pub fn new(table_mb: usize) -> Searcher {
        Searcher::with_evaluator(table_mb, Arc::new(Evaluator::default()))
    }

    /// A searcher that judges positions with `eval` (an Evolution Core bot's genes).
    pub fn with_evaluator(table_mb: usize, eval: Arc<Evaluator>) -> Searcher {
        let entries = (table_mb.max(1) * 1024 * 1024 / std::mem::size_of::<Entry>()).next_power_of_two() / 2;
        Searcher {
            table: vec![Entry::default(); entries.max(1024)],
            killers: [[None; 2]; MAX_PLY],
            history: Box::new([[0; 64]; 64]),
            pv: vec![Vec::new(); MAX_PLY + 1],
            path: Vec::new(),
            nodes: 0,
            stopped: false,
            start: Instant::now(),
            limits: Limits::default(),
            eval,
        }
    }

    /// Forgets everything learned from earlier searches (new game).
    pub fn clear(&mut self) {
        self.table.iter_mut().for_each(|e| *e = Entry::default());
        self.killers = [[None; 2]; MAX_PLY];
        self.history.iter_mut().for_each(|row| row.fill(0));
    }

    /// Searches the current position of `game`. Returns `None` when there are no
    /// legal moves. Stops at the limits or when `stop` becomes true; always
    /// returns a legal move if one exists.
    pub fn search(&mut self, game: &Game, limits: Limits, stop: &AtomicBool, mut on_info: impl FnMut(&Info)) -> Option<Outcome> {
        let root = game.current().clone();
        let root_moves = root.legal_moves();
        let first = *root_moves.first()?;
        self.path = game.repetition_keys();
        self.nodes = 0;
        self.stopped = false;
        self.start = Instant::now();
        self.limits = limits;
        self.killers = [[None; 2]; MAX_PLY];

        let mut outcome: Option<Outcome> = None;
        let max_depth = limits.depth.clamp(1, MAX_PLY as u32 - 8);
        for depth in 1..=max_depth {
            let score = self.negamax(&root, depth as i32, -INF, INF, 0, stop);
            if self.stopped && outcome.is_some() {
                break; // the unfinished iteration is less reliable than the last finished one
            }
            let pv = self.pv[0].clone();
            let Some(&best) = pv.first() else { break };
            let info = Info { depth, score: Score::from_internal(score), nodes: self.nodes, elapsed: self.start.elapsed(), pv };
            on_info(&info);
            outcome = Some(Outcome { best, score: info.score, depth, nodes: self.nodes, pv: info.pv });
            if self.stopped {
                break;
            }
            // A found mate will not get shorter with more depth beyond this.
            if score.abs() > MATE_BOUND && (MATE - score.abs()) < depth as i32 {
                break;
            }
            // The next iteration usually takes longer than all previous ones together.
            if let Some(time) = limits.time {
                if self.start.elapsed() * 2 > time {
                    break;
                }
            }
        }
        Some(outcome.unwrap_or(Outcome {
            best: first,
            score: Score::Cp(self.eval.evaluate(&root)),
            depth: 0,
            nodes: self.nodes,
            pv: vec![first],
        }))
    }

    fn check_limits(&mut self, stop: &AtomicBool) -> bool {
        if self.stopped {
            return true;
        }
        if self.nodes >= self.limits.nodes {
            self.stopped = true;
        } else if self.nodes % 1024 == 0 {
            if stop.load(Ordering::Relaxed) || self.limits.time.is_some_and(|t| self.start.elapsed() >= t) {
                self.stopped = true;
            }
        }
        self.stopped
    }

    fn is_repetition(&self, key: u64, halfmove: u32) -> bool {
        self.path.iter().rev().take(halfmove as usize).any(|&k| k == key)
    }

    fn negamax(&mut self, p: &Position, depth: i32, mut alpha: i32, mut beta: i32, ply: usize, stop: &AtomicBool) -> i32 {
        self.pv[ply].clear();
        if self.check_limits(stop) {
            return 0;
        }
        self.nodes += 1;
        let key = p.key();
        if ply > 0 {
            if p.halfmove() >= 100 || self.is_repetition(key, p.halfmove()) || p.insufficient_material() {
                return 0;
            }
            alpha = alpha.max(-MATE + ply as i32);
            beta = beta.min(MATE - ply as i32 - 1);
            if alpha >= beta {
                return alpha;
            }
        }
        let in_check = p.in_check();
        let depth = if in_check { depth + 1 } else { depth };
        if depth <= 0 {
            return self.quiesce(p, alpha, beta, ply, stop);
        }
        if ply >= MAX_PLY - 2 {
            return self.eval.evaluate(p);
        }

        let index = key as usize & (self.table.len() - 1);
        let entry = self.table[index];
        let tt_move = if entry.key == key { entry.mv } else { None };
        if ply > 0 && entry.key == key && entry.depth as i32 >= depth {
            let score = from_table(entry.score, ply);
            match entry.bound {
                EXACT => return score,
                LOWER if score >= beta => return score,
                UPPER if score <= alpha => return score,
                _ => {}
            }
        }

        let mut moves = p.legal_moves();
        if moves.is_empty() {
            return if in_check { -MATE + ply as i32 } else { 0 };
        }
        self.order(&mut moves, tt_move, ply);

        let original_alpha = alpha;
        let mut best_score = -INF;
        let mut best_move = None;
        self.path.push(key);
        for (i, &mv) in moves.iter().enumerate() {
            let child = p.play(mv);
            let score = if i == 0 {
                -self.negamax(&child, depth - 1, -beta, -alpha, ply + 1, stop)
            } else {
                let s = -self.negamax(&child, depth - 1, -alpha - 1, -alpha, ply + 1, stop);
                if s > alpha && s < beta {
                    -self.negamax(&child, depth - 1, -beta, -alpha, ply + 1, stop)
                } else {
                    s
                }
            };
            if self.stopped {
                self.path.pop();
                return 0;
            }
            if score > best_score {
                best_score = score;
                best_move = Some(mv);
                if score > alpha {
                    alpha = score;
                    self.update_pv(ply, mv);
                    if alpha >= beta {
                        if !mv.is_capture() && mv.promotion.is_none() {
                            let killers = &mut self.killers[ply];
                            if killers[0] != Some(mv) {
                                killers[1] = killers[0];
                                killers[0] = Some(mv);
                            }
                            let h = &mut self.history[mv.from as usize][mv.to as usize];
                            *h = (*h + depth * depth).min(1 << 20);
                        }
                        break;
                    }
                }
            }
        }
        self.path.pop();

        let bound = if best_score >= beta {
            LOWER
        } else if best_score > original_alpha {
            EXACT
        } else {
            UPPER
        };
        self.table[index] = Entry { key, mv: best_move, score: to_table(best_score, ply), depth: depth as i16, bound };
        best_score
    }

    fn quiesce(&mut self, p: &Position, mut alpha: i32, beta: i32, ply: usize, stop: &AtomicBool) -> i32 {
        self.pv[ply].clear();
        if self.check_limits(stop) {
            return 0;
        }
        self.nodes += 1;
        if ply >= MAX_PLY - 2 {
            return self.eval.evaluate(p);
        }
        let in_check = p.in_check();
        let mut best = -INF;
        if !in_check {
            best = self.eval.evaluate(p);
            if best >= beta {
                return best;
            }
            alpha = alpha.max(best);
        }
        let mut moves = p.legal_moves();
        if moves.is_empty() {
            return if in_check { -MATE + ply as i32 } else { 0 };
        }
        if !in_check {
            moves.retain(|m| m.is_capture() || m.promotion == Some(chess_core::Kind::Queen));
        }
        self.order(&mut moves, None, ply);
        for mv in moves {
            let score = -self.quiesce(&p.play(mv), -beta, -alpha, ply + 1, stop);
            if self.stopped {
                return 0;
            }
            if score > best {
                best = score;
                if score > alpha {
                    alpha = score;
                    self.update_pv(ply, mv);
                    if alpha >= beta {
                        break;
                    }
                }
            }
        }
        best
    }

    fn update_pv(&mut self, ply: usize, mv: Move) {
        let (head, tail) = self.pv.split_at_mut(ply + 1);
        let line = &mut head[ply];
        line.clear();
        line.push(mv);
        line.extend_from_slice(&tail[0]);
    }

    fn order(&self, moves: &mut [Move], tt_move: Option<Move>, ply: usize) {
        let killers = self.killers[ply.min(MAX_PLY - 1)];
        moves.sort_by_cached_key(|&mv| {
            let score = if Some(mv) == tt_move {
                10_000_000
            } else if let Some(victim) = mv.captured {
                1_000_000 + 10 * value(victim) - value(mv.piece)
            } else if mv.promotion == Some(chess_core::Kind::Queen) {
                900_000
            } else if Some(mv) == killers[0] {
                800_000
            } else if Some(mv) == killers[1] {
                790_000
            } else {
                self.history[mv.from as usize][mv.to as usize]
            };
            -score
        });
    }
}

fn to_table(score: i32, ply: usize) -> i32 {
    if score > MATE_BOUND {
        score + ply as i32
    } else if score < -MATE_BOUND {
        score - ply as i32
    } else {
        score
    }
}

fn from_table(score: i32, ply: usize) -> i32 {
    if score > MATE_BOUND {
        score - ply as i32
    } else if score < -MATE_BOUND {
        score + ply as i32
    } else {
        score
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn best(fen: &str, depth: u32) -> Outcome {
        let game = Game::from_uci(fen, &[] as &[&str]).unwrap();
        let limits = Limits { depth, ..Limits::default() };
        Searcher::new(4).search(&game, limits, &AtomicBool::new(false), |_| {}).unwrap()
    }

    #[test]
    fn finds_mate_in_one() {
        let outcome = best("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", 3);
        assert_eq!(outcome.best.uci(), "a1a8");
        assert_eq!(outcome.score, Score::Mate(1));
    }

    #[test]
    fn finds_mate_in_two_with_sacrifice() {
        // 1. Qg8+ Rxg8 2. Nf7# (smothered mate).
        let outcome = best("5r1k/6pp/7N/3Q4/8/8/8/6K1 w - - 0 1", 5);
        assert_eq!(outcome.best.uci(), "d5g8");
        assert_eq!(outcome.score, Score::Mate(2));
    }

    #[test]
    fn sees_being_mated() {
        // Black to move cannot avoid Qg7#.
        let outcome = best("6rk/6pp/8/6N1/8/8/6Q1/6K1 b - - 0 1", 4);
        assert!(matches!(outcome.score, Score::Mate(n) if n < 0) || matches!(outcome.score, Score::Cp(c) if c < -300));
    }

    #[test]
    fn takes_free_queen() {
        let outcome = best("4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1", 4);
        assert_eq!(outcome.best.uci(), "d1d5");
    }

    #[test]
    fn respects_node_limit_and_stop() {
        let game = Game::new(Position::default());
        let limits = Limits { nodes: 5_000, ..Limits::default() };
        let outcome = Searcher::new(1).search(&game, limits, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(outcome.nodes <= 5_001, "{}", outcome.nodes);
        assert!(game.current().legal_moves().contains(&outcome.best));
        let stopped = Searcher::new(1).search(&game, Limits::default(), &AtomicBool::new(true), |_| {}).unwrap();
        assert!(game.current().legal_moves().contains(&stopped.best));
    }

    #[test]
    fn no_move_when_game_is_over() {
        let game = Game::from_uci("startpos", &["f2f3", "e7e5", "g2g4", "d8h4"]).unwrap();
        assert!(Searcher::new(1).search(&game, Limits::default(), &AtomicBool::new(false), |_| {}).is_none());
    }

    #[test]
    fn avoids_threefold_when_winning() {
        // White is a queen up; the game history already repeats, so repeating again is a draw.
        let moves = ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"];
        let game = Game::from_uci("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", &moves).unwrap();
        let limits = Limits { depth: 3, ..Limits::default() };
        let outcome = Searcher::new(4).search(&game, limits, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(matches!(outcome.score, Score::Cp(c) if c > 500), "{:?}", outcome.score);
    }
}
