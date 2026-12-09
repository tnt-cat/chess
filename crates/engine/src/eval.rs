//! Hand-written evaluation: material, piece placement, pawn structure,
//! mobility, rooks on open files. Tapered between middlegame and endgame.
//! This is the classical baseline the trained network will be compared with.

use chess_core::attacks::{self, Bits};
use chess_core::types::{file_of, rank_of, Color, Kind, Square};
use chess_core::Position;

const MG_VALUE: [i32; 6] = [100, 320, 330, 500, 950, 0];
const EG_VALUE: [i32; 6] = [120, 300, 320, 540, 950, 0];
const PHASE_WEIGHT: [i32; 6] = [0, 1, 1, 2, 4, 0];
const MAX_PHASE: i32 = 24;
const PASSED_BONUS: [i32; 8] = [0, 5, 10, 20, 35, 60, 100, 0];
const FILE_A: u64 = 0x0101_0101_0101_0101;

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

const fn build_tables() -> [[[(i32, i32); 64]; 6]; 2] {
    let kinds = [Kind::Pawn, Kind::Knight, Kind::Bishop, Kind::Rook, Kind::Queen, Kind::King];
    let mut tables = [[[(0, 0); 64]; 6]; 2];
    let mut k = 0;
    while k < 6 {
        let mut s = 0u8;
        while s < 64 {
            let (mg, eg) = placement(kinds[k], s);
            tables[0][k][s as usize] = (mg + MG_VALUE[k], eg + EG_VALUE[k]);
            tables[1][k][(s ^ 56) as usize] = (mg + MG_VALUE[k], eg + EG_VALUE[k]);
            s += 1;
        }
        k += 1;
    }
    tables
}

/// `TABLES[color][kind][square]` = material + placement, (middlegame, endgame).
static TABLES: [[[(i32, i32); 64]; 6]; 2] = build_tables();

pub fn value(kind: Kind) -> i32 {
    MG_VALUE[kind.index()]
}

/// Score from the side to move's point of view, in centipawns.
pub fn evaluate(p: &Position) -> i32 {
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
                let (m, e) = TABLES[c][kind.index()][s as usize];
                mg[c] += m;
                eg[c] += e;
                phase += PHASE_WEIGHT[kind.index()];
                let mobility = match kind {
                    Kind::Knight => (attacks::KNIGHT[s as usize] & !own).count_ones() as i32 * 4,
                    Kind::Bishop => (attacks::bishop(s, occupied) & !own).count_ones() as i32 * 3,
                    Kind::Rook => (attacks::rook(s, occupied) & !own).count_ones() as i32 * 2,
                    Kind::Queen => {
                        ((attacks::rook(s, occupied) | attacks::bishop(s, occupied)) & !own).count_ones() as i32
                    }
                    _ => 0,
                };
                mg[c] += mobility;
                eg[c] += mobility;
                if kind == Kind::Rook {
                    let file = FILE_A << file_of(s);
                    if file & own_pawns == 0 {
                        let bonus = if file & enemy_pawns == 0 { 20 } else { 10 };
                        mg[c] += bonus;
                        eg[c] += bonus / 2;
                    }
                }
            }
        }
        if p.pieces(color, Kind::Bishop).count_ones() >= 2 {
            mg[c] += 30;
            eg[c] += 50;
        }
        let (m, e) = pawn_structure(color, own_pawns, enemy_pawns);
        mg[c] += m;
        eg[c] += e;
    }

    let phase = phase.min(MAX_PHASE);
    let white = ((mg[0] - mg[1]) * phase + (eg[0] - eg[1]) * (MAX_PHASE - phase)) / MAX_PHASE;
    let tempo = 10;
    match p.side() {
        Color::White => white + tempo,
        Color::Black => -white + tempo,
    }
}

fn pawn_structure(color: Color, own: u64, enemy: u64) -> (i32, i32) {
    let mut mg = 0;
    let mut eg = 0;
    for s in Bits(own) {
        let file = file_of(s);
        let file_mask = FILE_A << file;
        let neighbours = adjacent_files(file);
        if (own & file_mask).count_ones() > 1 {
            mg -= 5; // counted for each pawn of the doubled pair
            eg -= 10;
        }
        if own & neighbours == 0 {
            mg -= 12;
            eg -= 12;
        }
        if enemy & (file_mask | neighbours) & ahead(color, s) == 0 {
            let relative = if color == Color::White { rank_of(s) } else { 7 - rank_of(s) };
            mg += PASSED_BONUS[relative as usize] / 2;
            eg += PASSED_BONUS[relative as usize];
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
}
