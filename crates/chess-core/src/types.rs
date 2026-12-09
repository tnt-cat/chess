//! Basic chess types: colors, piece kinds, squares and moves.

use std::fmt;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum Color {
    White = 0,
    Black = 1,
}

impl Color {
    pub const fn other(self) -> Color {
        match self {
            Color::White => Color::Black,
            Color::Black => Color::White,
        }
    }

    pub const fn index(self) -> usize {
        self as usize
    }

    /// `w` or `b`, as in FEN.
    pub const fn letter(self) -> char {
        match self {
            Color::White => 'w',
            Color::Black => 'b',
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
pub enum Kind {
    Pawn = 0,
    Knight = 1,
    Bishop = 2,
    Rook = 3,
    Queen = 4,
    King = 5,
}

impl Kind {
    pub const ALL: [Kind; 6] = [Kind::Pawn, Kind::Knight, Kind::Bishop, Kind::Rook, Kind::Queen, Kind::King];

    pub const fn index(self) -> usize {
        self as usize
    }

    /// Lowercase letter: `p n b r q k`.
    pub const fn letter(self) -> char {
        b"pnbrqk"[self as usize] as char
    }

    /// Accepts either case.
    pub fn from_letter(c: char) -> Option<Kind> {
        match c.to_ascii_lowercase() {
            'p' => Some(Kind::Pawn),
            'n' => Some(Kind::Knight),
            'b' => Some(Kind::Bishop),
            'r' => Some(Kind::Rook),
            'q' => Some(Kind::Queen),
            'k' => Some(Kind::King),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub struct Piece {
    pub color: Color,
    pub kind: Kind,
}

impl Piece {
    pub const fn new(color: Color, kind: Kind) -> Piece {
        Piece { color, kind }
    }

    /// FEN letter: uppercase for White.
    pub fn fen_char(self) -> char {
        let c = self.kind.letter();
        match self.color {
            Color::White => c.to_ascii_uppercase(),
            Color::Black => c,
        }
    }

    pub fn from_fen_char(c: char) -> Option<Piece> {
        let kind = Kind::from_letter(c)?;
        let color = if c.is_ascii_uppercase() { Color::White } else { Color::Black };
        Some(Piece { color, kind })
    }
}

/// Square index: 0 = a1, 7 = h1, 56 = a8, 63 = h8.
pub type Square = u8;

pub const fn file_of(s: Square) -> u8 {
    s & 7
}

pub const fn rank_of(s: Square) -> u8 {
    s >> 3
}

pub const fn bit(s: Square) -> u64 {
    1u64 << s
}

pub fn square_name(s: Square) -> String {
    let mut name = String::with_capacity(2);
    name.push((b'a' + file_of(s)) as char);
    name.push((b'1' + rank_of(s)) as char);
    name
}

pub fn parse_square(text: &str) -> Option<Square> {
    match text.as_bytes() {
        [f @ b'a'..=b'h', r @ b'1'..=b'8'] => Some((r - b'1') * 8 + (f - b'a')),
        _ => None,
    }
}

/// Move flag bits.
pub mod flags {
    pub const CAPTURE: u8 = 1;
    pub const EN_PASSANT: u8 = 2;
    pub const DOUBLE_PUSH: u8 = 4;
    pub const KING_CASTLE: u8 = 8;
    pub const QUEEN_CASTLE: u8 = 16;
    pub const PROMOTION: u8 = 32;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub struct Move {
    pub from: Square,
    pub to: Square,
    pub piece: Kind,
    pub captured: Option<Kind>,
    pub promotion: Option<Kind>,
    pub flags: u8,
}

impl Move {
    pub const fn is_capture(&self) -> bool {
        self.captured.is_some()
    }

    pub const fn has(&self, flag: u8) -> bool {
        self.flags & flag != 0
    }

    pub const fn is_castle(&self) -> bool {
        self.has(flags::KING_CASTLE) || self.has(flags::QUEEN_CASTLE)
    }

    /// Long algebraic notation used by UCI: `e2e4`, `e7e8q`.
    pub fn uci(&self) -> String {
        let mut text = square_name(self.from);
        text.push_str(&square_name(self.to));
        if let Some(kind) = self.promotion {
            text.push(kind.letter());
        }
        text
    }

    /// Flag letters understood by the interface:
    /// `n` normal (also with a quiet promotion: `np`), `c` capture, `b` double pawn push, `e` en passant,
    /// `p` promotion, `k` king side castle, `q` queen side castle.
    pub fn flag_letters(&self) -> String {
        let mut text = String::new();
        if self.flags & (flags::CAPTURE | flags::DOUBLE_PUSH | flags::EN_PASSANT | flags::KING_CASTLE | flags::QUEEN_CASTLE) == 0 {
            text.push('n');
        }
        if self.has(flags::CAPTURE) && !self.has(flags::EN_PASSANT) {
            text.push('c');
        }
        if self.has(flags::DOUBLE_PUSH) {
            text.push('b');
        }
        if self.has(flags::EN_PASSANT) {
            text.push('e');
        }
        if self.has(flags::PROMOTION) {
            text.push('p');
        }
        if self.has(flags::KING_CASTLE) {
            text.push('k');
        }
        if self.has(flags::QUEEN_CASTLE) {
            text.push('q');
        }
        text
    }
}

impl fmt::Display for Move {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.uci())
    }
}

/// Error for any rejected input: malformed FEN, illegal move, bad PGN.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error(pub String);

impl Error {
    pub fn new(message: impl Into<String>) -> Error {
        Error(message.into())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn squares_round_trip() {
        for s in 0..64u8 {
            assert_eq!(parse_square(&square_name(s)), Some(s));
        }
        assert_eq!(parse_square("e4"), Some(28));
        for bad in ["", "e", "i1", "a9", "a0", "e44", "E4"] {
            assert_eq!(parse_square(bad), None, "{bad}");
        }
    }
}
