//! Attack tables. Leaper attacks are precomputed; sliding attacks use rays
//! cut at the first blocker.

use crate::types::{Color, Square};

const fn leaper(deltas: &[(i8, i8)]) -> [u64; 64] {
    let mut table = [0u64; 64];
    let mut s = 0;
    while s < 64 {
        let file = (s % 8) as i8;
        let rank = (s / 8) as i8;
        let mut i = 0;
        while i < deltas.len() {
            let f = file + deltas[i].0;
            let r = rank + deltas[i].1;
            if f >= 0 && f < 8 && r >= 0 && r < 8 {
                table[s] |= 1u64 << (r * 8 + f);
            }
            i += 1;
        }
        s += 1;
    }
    table
}

pub static KNIGHT: [u64; 64] =
    leaper(&[(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)]);
pub static KING: [u64; 64] =
    leaper(&[(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]);
/// `PAWN[color][s]`: squares attacked by a pawn of `color` standing on `s`.
pub static PAWN: [[u64; 64]; 2] = [leaper(&[(-1, 1), (1, 1)]), leaper(&[(-1, -1), (1, -1)])];

/// Directions: N, NE, E, SE, S, SW, W, NW.
const DIRECTIONS: [(i8, i8); 8] = [(0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1)];

const fn build_rays() -> [[u64; 64]; 8] {
    let mut rays = [[0u64; 64]; 8];
    let mut d = 0;
    while d < 8 {
        let mut s = 0;
        while s < 64 {
            let mut f = (s % 8) as i8 + DIRECTIONS[d].0;
            let mut r = (s / 8) as i8 + DIRECTIONS[d].1;
            while f >= 0 && f < 8 && r >= 0 && r < 8 {
                rays[d][s] |= 1u64 << (r * 8 + f);
                f += DIRECTIONS[d].0;
                r += DIRECTIONS[d].1;
            }
            s += 1;
        }
        d += 1;
    }
    rays
}

static RAYS: [[u64; 64]; 8] = build_rays();

#[inline]
fn ray(direction: usize, s: Square, occupied: u64) -> u64 {
    let ray = RAYS[direction][s as usize];
    let blockers = ray & occupied;
    if blockers == 0 {
        return ray;
    }
    // N, NE, E and NW go towards higher square indices.
    let first = if matches!(direction, 0 | 1 | 2 | 7) {
        blockers.trailing_zeros()
    } else {
        63 - blockers.leading_zeros()
    };
    ray ^ RAYS[direction][first as usize]
}

#[inline]
pub fn rook(s: Square, occupied: u64) -> u64 {
    ray(0, s, occupied) | ray(2, s, occupied) | ray(4, s, occupied) | ray(6, s, occupied)
}

#[inline]
pub fn bishop(s: Square, occupied: u64) -> u64 {
    ray(1, s, occupied) | ray(3, s, occupied) | ray(5, s, occupied) | ray(7, s, occupied)
}

#[inline]
pub fn pawn(color: Color, s: Square) -> u64 {
    PAWN[color.index()][s as usize]
}

/// Iterates over the set bits of a bitboard, lowest first.
pub struct Bits(pub u64);

impl Iterator for Bits {
    type Item = Square;

    #[inline]
    fn next(&mut self) -> Option<Square> {
        if self.0 == 0 {
            return None;
        }
        let s = self.0.trailing_zeros() as Square;
        self.0 &= self.0 - 1;
        Some(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::parse_square;

    fn sq(name: &str) -> Square {
        parse_square(name).unwrap()
    }

    #[test]
    fn leapers() {
        assert_eq!(KNIGHT[sq("a1") as usize].count_ones(), 2);
        assert_eq!(KNIGHT[sq("d4") as usize].count_ones(), 8);
        assert_eq!(KING[sq("h8") as usize].count_ones(), 3);
        assert_eq!(PAWN[0][sq("e2") as usize], 1 << sq("d3") | 1 << sq("f3"));
        assert_eq!(PAWN[1][sq("a7") as usize], 1 << sq("b6"));
    }

    #[test]
    fn sliders_stop_at_blockers() {
        let occupied = 1u64 << sq("d6") | 1u64 << sq("f4");
        let attacks = rook(sq("d4"), occupied);
        assert!(attacks & (1 << sq("d6")) != 0);
        assert!(attacks & (1 << sq("d7")) == 0);
        assert!(attacks & (1 << sq("f4")) != 0);
        assert!(attacks & (1 << sq("g4")) == 0);
        assert_eq!(attacks.count_ones(), 2 + 3 + 2 + 3);
        assert_eq!(bishop(sq("a1"), 0).count_ones(), 7);
    }
}
