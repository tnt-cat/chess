//! Hand-written evaluation: material, piece placement, pawn structure,
//! mobility, rooks on open files. Tapered between middlegame and endgame.
//! This is the classical baseline the trained network will be compared with.
//!
//! The numbers are `Weights`: the default ones are the engine's own; Evolution Core
//! bots carry their own copies (their "genes") and search with an `Evaluator` built from them.

use chess_core::attacks::{self, Bits};
use chess_core::types::{file_of, rank_of, Color, Kind, Square};
use chess_core::Position;

const MG_VALUE: [i32; 6] = [100, 320, 330, 500, 950, 0];
const PHASE_WEIGHT: [i32; 6] = [0, 1, 1, 2, 4, 0];
const MAX_PHASE: i32 = 24;
const PASSED_BONUS: [i32; 8] = [0, 5, 10, 20, 35, 60, 100, 0];
const FILE_A: u64 = 0x0101_0101_0101_0101;

/// Tunable evaluation numbers. Piece order: pawn, knight, bishop, rook, queen (king has no value).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Weights {
    /// Material, middlegame and endgame, centipawns.
    pub mg_value: [i32; 5],
    pub eg_value: [i32; 5],
    /// Piece placement tables scaled in percent (100 = default), pawn..king.
    pub placement: [i32; 6],
    /// Mobility per attacked square, in tenths of a centipawn: knight, bishop, rook, queen.
    pub mobility: [i32; 4],
    /// Rook on a file without own pawns: open (no pawns) / half-open (enemy pawns).
    pub rook_open: i32,
    pub rook_half_open: i32,
    /// Bishop pair, middlegame and endgame.
    pub bishop_pair: [i32; 2],
    /// Doubled and isolated pawn penalties (positive numbers), middlegame and endgame.
    pub doubled: [i32; 2],
    pub isolated: [i32; 2],
    /// Passed pawn bonus scaled in percent (100 = default).
    pub passed: i32,
    /// Bonus for the side to move.
    pub tempo: i32,
}

impl Weights {
    /// The engine's own numbers (the ones it had before genes existed).
    pub const DEFAULT: Weights = Weights {
        mg_value: [100, 320, 330, 500, 950],
        eg_value: [120, 300, 320, 540, 950],
        placement: [100; 6],
        mobility: [40, 30, 20, 10],
        rook_open: 20,
        rook_half_open: 10,
        bishop_pair: [30, 50],
        doubled: [5, 10],
        isolated: [12, 12],
        passed: 100,
        tempo: 10,
    };
}

impl Default for Weights {
    fn default() -> Self {
        Weights::DEFAULT
    }
}

/// Middle-game and end-game score of every piece on every square, by color and piece.
type Tables = [[[(i32, i32); 64]; 6]; 2];

/// An evaluation built from `Weights`, with its piece-square tables computed once.
#[derive(Clone)]
pub struct Evaluator {
    weights: Weights,
    tables: Box<Tables>,
}

impl Evaluator {
    pub fn new(weights: Weights) -> Evaluator {
        let kinds = [Kind::Pawn, Kind::Knight, Kind::Bishop, Kind::Rook, Kind::Queen, Kind::King];
        let mut tables = Box::new([[[(0, 0); 64]; 6]; 2]);
        for (k, kind) in kinds.into_iter().enumerate() {
            let (mv, ev) = if k < 5 { (weights.mg_value[k], weights.eg_value[k]) } else { (0, 0) };
            let scale = weights.placement[k];
            for s in 0..64u8 {
                let (mg, eg) = placement(kind, s);
                let entry = (mg * scale / 100 + mv, eg * scale / 100 + ev);
                tables[0][k][s as usize] = entry;
                tables[1][k][(s ^ 56) as usize] = entry;
            }
        }
        Evaluator { weights, tables }
    }

    pub fn weights(&self) -> &Weights {
        &self.weights
    }

    /// Score from the side to move's point of view, in centipawns.
    pub fn evaluate(&self, p: &Position) -> i32 {
        evaluate_with(self, p)
    }
}

impl Default for Evaluator {
    fn default() -> Self {
        Evaluator::new(Weights::DEFAULT)
    }
}

/// Distance-to-edge, 0 on the border, 3 in the center.
const fn edge(x: u8) -> i32 {
    let x = x as i32;
    if x < 7 - x {
        x
    } else {
        7 - x
    }
}

/// Placement bonus for a piece of `kind` on square `s` seen from its owner
/// (rank 0 is the owner's back rank). Returns (middlegame, endgame).
const fn placement(kind: Kind, s: u8) -> (i32, i32) {
    let file = s & 7;
    let rank = s >> 3;
    let center = edge(file) + edge(rank);
    match kind {
        Kind::Pawn => {
            let advance = rank as i32 - 1;
            let central = if edge(file) >= 2 && (rank == 3 || rank == 4) { 15 } else { 0 };
            (advance * 5 + central, advance * 12)
        }
        Kind::Knight => (center * 8 - 25, center * 6 - 20),
        Kind::Bishop => (center * 4 - 10, center * 4 - 10),
        Kind::Rook => ((if rank == 6 { 20 } else { 0 }) + (if edge(file) >= 2 { 5 } else { 0 }), 0),
        Kind::Queen => (center * 2 - 5, center * 4 - 10),
        Kind::King => {
            let shelter = [20, 30, 10, 0, 0, 10, 30, 20];
            let mg = if rank == 0 { shelter[file as usize] } else { -10 * if rank < 4 { rank as i32 } else { 4 } };
            (mg, center * 10 - 30)
        }
    }
}

static DEFAULT: std::sync::LazyLock<Evaluator> = std::sync::LazyLock::new(Evaluator::default);

pub fn value(kind: Kind) -> i32 {
    MG_VALUE[kind.index()]
}

/// Score from the side to move's point of view, in centipawns, with the default weights.
pub fn evaluate(p: &Position) -> i32 {
    DEFAULT.evaluate(p)
}

fn evaluate_with(ev: &Evaluator, p: &Position) -> i32 {
    let w = &ev.weights;
    let mut mg = [0i32; 2];
    let mut eg = [0i32; 2];
    let mut phase = 0;
    let occupied = p.occupied();

    for color in [Color::White, Color::Black] {
        let c = color.index();
        let own = p.color_bb(color);
        let own_pawns = p.pieces(color, Kind::Pawn);
        let enemy_pawns = p.pieces(color.other(), Kind::Pawn);
        for kind in Kind::ALL {
            for s in Bits(p.pieces(color, kind)) {
                let (m, e) = ev.tables[c][kind.index()][s as usize];
                mg[c] += m;
                eg[c] += e;
                phase += PHASE_WEIGHT[kind.index()];
                let mobility = match kind {
                    Kind::Knight => (attacks::KNIGHT[s as usize] & !own).count_ones() as i32 * w.mobility[0],
                    Kind::Bishop => (attacks::bishop(s, occupied) & !own).count_ones() as i32 * w.mobility[1],
                    Kind::Rook => (attacks::rook(s, occupied) & !own).count_ones() as i32 * w.mobility[2],
                    Kind::Queen => {
                        ((attacks::rook(s, occupied) | attacks::bishop(s, occupied)) & !own).count_ones() as i32
                            * w.mobility[3]
                    }
                    _ => 0,
                } / 10;
                mg[c] += mobility;
                eg[c] += mobility;
                if kind == Kind::Rook {
                    let file = FILE_A << file_of(s);
                    if file & own_pawns == 0 {
                        let bonus = if file & enemy_pawns == 0 { w.rook_open } else { w.rook_half_open };
                        mg[c] += bonus;
                        eg[c] += bonus / 2;
                    }
                }
            }
        }
        if p.pieces(color, Kind::Bishop).count_ones() >= 2 {
            mg[c] += w.bishop_pair[0];
            eg[c] += w.bishop_pair[1];
        }
        let (m, e) = pawn_structure(w, color, own_pawns, enemy_pawns);
        mg[c] += m;
        eg[c] += e;
    }

    let phase = phase.min(MAX_PHASE);
    let white = ((mg[0] - mg[1]) * phase + (eg[0] - eg[1]) * (MAX_PHASE - phase)) / MAX_PHASE;
    let tempo = w.tempo;
    match p.side() {
        Color::White => white + tempo,
        Color::Black => -white + tempo,
    }
}

fn pawn_structure(w: &Weights, color: Color, own: u64, enemy: u64) -> (i32, i32) {
    let mut mg = 0;
    let mut eg = 0;
    for s in Bits(own) {
        let file = file_of(s);
        let file_mask = FILE_A << file;
        let neighbours = adjacent_files(file);
        if (own & file_mask).count_ones() > 1 {
            mg -= w.doubled[0]; // counted for each pawn of the doubled pair
            eg -= w.doubled[1];
        }
        if own & neighbours == 0 {
            mg -= w.isolated[0];
            eg -= w.isolated[1];
        }
        if enemy & (file_mask | neighbours) & ahead(color, s) == 0 {
            let relative = if color == Color::White { rank_of(s) } else { 7 - rank_of(s) };
            mg += PASSED_BONUS[relative as usize] * w.passed / 200;
            eg += PASSED_BONUS[relative as usize] * w.passed / 100;
        }
    }
    (mg, eg)
}

fn adjacent_files(file: u8) -> u64 {
    let mut mask = 0;
    if file > 0 {
        mask |= FILE_A << (file - 1);
    }
    if file < 7 {
        mask |= FILE_A << (file + 1);
    }
    mask
}

/// Squares on ranks ahead of `s` from `color`'s point of view.
fn ahead(color: Color, s: Square) -> u64 {
    let rank = rank_of(s) as u32;
    match color {
        Color::White if rank < 7 => !0u64 << ((rank + 1) * 8),
        Color::Black if rank > 0 => (1u64 << (rank * 8)) - 1,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn symmetric_positions_are_equal() {
        // The side to move gets only the tempo bonus in symmetric positions.
        for fen in [chess_core::START_FEN, "r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 4 4"] {
            assert_eq!(evaluate(&Position::from_fen(fen).unwrap()), 10, "{fen}");
        }
        let white = Position::from_fen("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1").unwrap();
        let black = Position::from_fen("4k3/4p3/8/8/8/8/8/4K3 b - - 0 1").unwrap();
        assert_eq!(evaluate(&white), evaluate(&black));
    }

    #[test]
    fn material_matters() {
        let up_queen = Position::from_fen("4k3/8/8/8/8/8/8/3QK3 w - - 0 1").unwrap();
        assert!(evaluate(&up_queen) > 800);
        let down_queen = Position::from_fen("3qk3/8/8/8/8/8/8/4K3 w - - 0 1").unwrap();
        assert!(evaluate(&down_queen) < -800);
    }

    #[test]
    fn weights_change_the_score() {
        let p = Position::from_fen("r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 4 4").unwrap();
        assert_eq!(Evaluator::default().evaluate(&p), evaluate(&p));
        let lazy = Evaluator::new(Weights { tempo: 0, ..Weights::DEFAULT });
        assert_eq!(lazy.evaluate(&p), evaluate(&p) - 10);
        let up = Position::from_fen("4k3/8/8/8/8/8/8/3QK3 w - - 0 1").unwrap();
        let cheap = Evaluator::new(Weights { mg_value: [100, 320, 330, 500, 500], eg_value: [120, 300, 320, 540, 500], ..Weights::DEFAULT });
        assert!(cheap.evaluate(&up) < evaluate(&up) - 300);
    }
}
