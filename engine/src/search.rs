//! Positive scores favour the player to move.
use crate::position::{Move, Position};
use std::collections::HashMap;

pub const MATE: i32 = 30_000;
const INF: i32 = 32_000;
const MAX_PLY: usize = 96;

#[derive(Clone, Debug, Default)]
pub struct ResultLine {
    pub depth: u8,
    pub nodes: u64,
    pub score: i32,
    pub pv: Vec<Move>,
}

#[derive(Clone, Copy)]
pub struct Limits {
    pub depth: u8,
    pub nodes: u64,
}

#[derive(Clone, Copy)]
enum Bound { Exact, Lower, Upper }

#[derive(Clone)]
struct Entry {
    depth: u8,
    score: i32,
    bound: Bound,
    best: Move,
}

struct Search<'a> {
    limit: Limits,
    nodes: u64,
    stopped: &'a dyn Fn() -> bool,
    table: HashMap<u64, Entry>,
    history: Vec<u64>,
}

fn pack(score: i32, ply: i32) -> i32 {
    if score.abs() >= MATE - MAX_PLY as i32 { score + score.signum() * ply } else { score }
}
fn unpack(score: i32, ply: i32) -> i32 {
    if score.abs() >= MATE - MAX_PLY as i32 { score - score.signum() * ply } else { score }
}

impl Search<'_> {
    fn visit(&mut self, board: &Position, depth: u8, ply: usize, quiet: u8,
             mut alpha: i32, beta: i32) -> Option<(i32, Vec<Move>)> {
        if self.nodes >= self.limit.nodes || (self.stopped)() { return None; }
        self.nodes += 1;
        let check = board.in_check();
        let mut moves = board.moves();
        if moves.is_empty() {
            return Some((if check { -MATE + ply as i32 } else { 0 }, vec![]));
        }
        let key = board.key();
        let repeats = self.history.iter().rev().take(board.halfmove() as usize)
            .filter(|&&k| k == key).count();
        if repeats >= 2 || board.halfmove() >= 100 || board.insufficient() {
            return Some((0, vec![]));
        }
        if ply >= MAX_PLY || (depth == 0 && quiet >= 8 && !check) {
            return Some((board.evaluate(), vec![]));
        }
        let original_alpha = alpha;
        let mut best = -INF;
        let mut line = Vec::new();
        if depth == 0 && !check {
            best = board.evaluate();
            if best >= beta { return Some((best, line)); }
            alpha = alpha.max(best);
            moves.retain(|&m| board.tactical(m));
        }
        // Include reversible history so a cached draw cannot leak into another line.
        let tt_key = self.history.iter().rev().take(board.halfmove() as usize)
            .fold(key ^ u64::from(board.halfmove()), |h, &k| h.rotate_left(11) ^ k);
        let cached = self.table.get(&tt_key);
        if let Some(e) = cached {
            let score = unpack(e.score, ply as i32);
            if ply > 0 && depth > 0 && e.depth >= depth && moves.contains(&e.best)
                && match e.bound {
                    Bound::Exact => true,
                    Bound::Lower => score >= beta,
                    Bound::Upper => score <= alpha,
                } {
                return Some((score, vec![e.best]));
            }
        }
        let first = cached.map(|e| e.best);
        moves.sort_by_cached_key(|&m| if Some(m) == first { -1_000_000 } else { -board.priority(m) });
        self.history.push(key);
        for mv in moves {
            let child = board.play(mv);
            let result = self.visit(&child, depth.saturating_sub(1), ply + 1,
                if depth == 0 { quiet + 1 } else { 0 }, -beta, -alpha);
            let Some((opponent, continuation)) = result else {
                self.history.pop();
                return None;
            };
            let score = -opponent;
            if score > best {
                best = score;
                line.clear();
                line.push(mv);
                line.extend(continuation);
            }
            alpha = alpha.max(score);
            if alpha >= beta { break; }
        }
        self.history.pop();
        if depth > 0 && !line.is_empty() {
            let bound = if best <= original_alpha { Bound::Upper }
                else if best >= beta { Bound::Lower } else { Bound::Exact };
            if self.table.len() >= 65_536 { self.table.clear(); }
            self.table.insert(tt_key, Entry { depth, score: pack(best, ply as i32), bound, best: line[0] });
        }
        Some((best, line))
    }
}

pub fn search(board: &Position, history: &[u64], limit: Limits, stopped: &dyn Fn() -> bool,
              mut report: impl FnMut(&ResultLine)) -> ResultLine {
    let mut search = Search { limit, nodes: 0, stopped, table: HashMap::new(), history: history.to_vec() };
    let mut result = ResultLine { pv: board.moves().into_iter().take(1).collect(), ..Default::default() };
    for depth in 1..=limit.depth.min(64) {
        let Some((score, pv)) = search.visit(board, depth, 0, 0, -INF, INF) else { break };
        result = ResultLine { depth, nodes: search.nodes, score, pv };
        report(&result);
        if score.abs() >= MATE - MAX_PLY as i32 || result.pv.is_empty() { break; }
    }
    result.nodes = search.nodes;
    result
}
