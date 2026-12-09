//! Board position: piece placement, side to move, castling, en passant,
//! move counters. Generates legal moves and plays them.

use crate::attacks::{self, Bits, KING, KNIGHT};
use crate::types::{bit, file_of, flags, parse_square, rank_of, square_name, Color, Error, Kind, Move, Piece, Square};
use crate::zobrist::KEYS;

pub const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/// Longest FEN accepted. Real FENs are under 90 characters.
pub const MAX_FEN_LEN: usize = 128;

/// Castling right bits.
pub mod castle {
    pub const WHITE_KING: u8 = 1;
    pub const WHITE_QUEEN: u8 = 2;
    pub const BLACK_KING: u8 = 4;
    pub const BLACK_QUEEN: u8 = 8;
}

/// Castling rights kept after a move touches a square (king or rook moved or captured).
const CASTLE_KEEP: [u8; 64] = {
    let mut keep = [15u8; 64];
    keep[0] = 15 & !castle::WHITE_QUEEN; // a1
    keep[4] = 15 & !(castle::WHITE_KING | castle::WHITE_QUEEN); // e1
    keep[7] = 15 & !castle::WHITE_KING; // h1
    keep[56] = 15 & !castle::BLACK_QUEEN; // a8
    keep[60] = 15 & !(castle::BLACK_KING | castle::BLACK_QUEEN); // e8
    keep[63] = 15 & !castle::BLACK_KING; // h8
    keep
};

const PROMOTIONS: [Kind; 4] = [Kind::Queen, Kind::Rook, Kind::Bishop, Kind::Knight];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Position {
    by_kind: [[u64; 6]; 2],
    by_color: [u64; 2],
    board: [Option<Piece>; 64],
    side: Color,
    castling: u8,
    /// Kept only when an en passant capture is legal, as FIDE counts it for repetition.
    en_passant: Option<Square>,
    halfmove: u32,
    fullmove: u32,
    key: u64,
}

impl Default for Position {
    fn default() -> Self {
        Position::from_fen(START_FEN).expect("start position is valid")
    }
}

impl Position {
    fn empty() -> Position {
        Position {
            by_kind: [[0; 6]; 2],
            by_color: [0; 2],
            board: [None; 64],
            side: Color::White,
            castling: 0,
            en_passant: None,
            halfmove: 0,
            fullmove: 1,
            key: 0,
        }
    }

    // ---- accessors ----

    pub fn side(&self) -> Color {
        self.side
    }

    pub fn castling(&self) -> u8 {
        self.castling
    }

    pub fn en_passant(&self) -> Option<Square> {
        self.en_passant
    }

    pub fn halfmove(&self) -> u32 {
        self.halfmove
    }

    pub fn fullmove(&self) -> u32 {
        self.fullmove
    }

    /// Zobrist key: equal keys mean the same position for repetition purposes.
    pub fn key(&self) -> u64 {
        self.key
    }

    pub fn piece_at(&self, s: Square) -> Option<Piece> {
        self.board[s as usize]
    }

    pub fn pieces(&self, color: Color, kind: Kind) -> u64 {
        self.by_kind[color.index()][kind.index()]
    }

    pub fn color_bb(&self, color: Color) -> u64 {
        self.by_color[color.index()]
    }

    pub fn occupied(&self) -> u64 {
        self.by_color[0] | self.by_color[1]
    }

    pub fn king_square(&self, color: Color) -> Square {
        self.pieces(color, Kind::King).trailing_zeros() as Square
    }

    // ---- board editing (keeps the key in sync) ----

    fn put(&mut self, s: Square, piece: Piece) {
        let b = bit(s);
        self.by_kind[piece.color.index()][piece.kind.index()] |= b;
        self.by_color[piece.color.index()] |= b;
        self.board[s as usize] = Some(piece);
        self.key ^= KEYS.pieces[piece.color.index()][piece.kind.index()][s as usize];
    }

    fn remove(&mut self, s: Square) -> Option<Piece> {
        let piece = self.board[s as usize].take()?;
        let b = bit(s);
        self.by_kind[piece.color.index()][piece.kind.index()] &= !b;
        self.by_color[piece.color.index()] &= !b;
        self.key ^= KEYS.pieces[piece.color.index()][piece.kind.index()][s as usize];
        Some(piece)
    }

    // ---- attacks ----

    /// Is square `s` attacked by any piece of `by`, given the occupancy `occupied`?
    pub fn attacked_with(&self, s: Square, by: Color, occupied: u64) -> bool {
        let su = s as usize;
        let queens = self.pieces(by, Kind::Queen);
        attacks::pawn(by.other(), s) & self.pieces(by, Kind::Pawn) != 0
            || KNIGHT[su] & self.pieces(by, Kind::Knight) != 0
            || KING[su] & self.pieces(by, Kind::King) != 0
            || attacks::bishop(s, occupied) & (self.pieces(by, Kind::Bishop) | queens) != 0
            || attacks::rook(s, occupied) & (self.pieces(by, Kind::Rook) | queens) != 0
    }

    pub fn attacked(&self, s: Square, by: Color) -> bool {
        self.attacked_with(s, by, self.occupied())
    }

    /// Is the side to move in check?
    pub fn in_check(&self) -> bool {
        self.attacked(self.king_square(self.side), self.side.other())
    }

    // ---- FEN ----

    /// Parses and validates a FEN. Accepts 4 to 6 fields (counters default to `0 1`).
    /// Rejects positions that break the rules: missing or extra kings, pawns on the
    /// first or last rank, the side not to move in check, a bad en passant square.
    /// Castling rights that do not match king and rook placement are dropped.
    pub fn from_fen(fen: &str) -> Result<Position, Error> {
        if fen.len() > MAX_FEN_LEN {
            return Err(Error::new("FEN is too long"));
        }
        let fields: Vec<&str> = fen.split_ascii_whitespace().collect();
        if fields.len() < 4 || fields.len() > 6 {
            return Err(Error::new("FEN must have 4 to 6 fields"));
        }
        let mut p = Position::empty();

        let ranks: Vec<&str> = fields[0].split('/').collect();
        if ranks.len() != 8 {
            return Err(Error::new("FEN board must have 8 ranks"));
        }
        for (i, rank_text) in ranks.iter().enumerate() {
            let rank = 7 - i as u8;
            let mut file = 0u8;
            for c in rank_text.chars() {
                if let Some(d) = c.to_digit(10) {
                    if !(1..=8).contains(&d) {
                        return Err(Error::new("bad empty square count in FEN"));
                    }
                    file += d as u8;
                } else {
                    let piece = Piece::from_fen_char(c).ok_or_else(|| Error::new("bad piece letter in FEN"))?;
                    if file >= 8 {
                        return Err(Error::new("FEN rank is too long"));
                    }
                    if piece.kind == Kind::Pawn && (rank == 0 || rank == 7) {
                        return Err(Error::new("pawn on the first or last rank"));
                    }
                    p.put(rank * 8 + file, piece);
                    file += 1;
                }
                if file > 8 {
                    return Err(Error::new("FEN rank is too long"));
                }
            }
            if file != 8 {
                return Err(Error::new("FEN rank must have 8 squares"));
            }
        }
        for color in [Color::White, Color::Black] {
            if p.pieces(color, Kind::King).count_ones() != 1 {
                return Err(Error::new("each side must have exactly one king"));
            }
        }

        p.side = match fields[1] {
            "w" => Color::White,
            "b" => {
                p.key ^= KEYS.side;
                Color::Black
            }
            _ => return Err(Error::new("side to move must be w or b")),
        };
        if p.attacked(p.king_square(p.side.other()), p.side) {
            return Err(Error::new("the side not to move is in check"));
        }

        if fields[2] != "-" {
            for c in fields[2].chars() {
                let right = match c {
                    'K' => castle::WHITE_KING,
                    'Q' => castle::WHITE_QUEEN,
                    'k' => castle::BLACK_KING,
                    'q' => castle::BLACK_QUEEN,
                    _ => return Err(Error::new("bad castling field in FEN")),
                };
                if p.castling & right != 0 {
                    return Err(Error::new("repeated castling right in FEN"));
                }
                p.castling |= right;
            }
        }
        p.castling &= p.possible_castling();
        p.key ^= KEYS.castling[p.castling as usize];

        if fields[3] != "-" {
            let target = parse_square(fields[3]).ok_or_else(|| Error::new("bad en passant square in FEN"))?;
            let (rank, pusher_rank) = match p.side {
                Color::White => (5, 4),
                Color::Black => (2, 3),
            };
            let pusher = file_of(target) + pusher_rank * 8;
            let origin = file_of(target) + if p.side == Color::White { 6 * 8 } else { 8 };
            let them = p.side.other();
            if rank_of(target) != rank
                || p.piece_at(target).is_some()
                || p.piece_at(origin).is_some()
                || p.piece_at(pusher) != Some(Piece::new(them, Kind::Pawn))
            {
                return Err(Error::new("impossible en passant square in FEN"));
            }
            p.set_en_passant_if_legal(target);
        }

        p.halfmove = match fields.get(4) {
            Some(t) => parse_counter(t)?,
            None => 0,
        };
        p.fullmove = match fields.get(5) {
            Some(t) => parse_counter(t)?,
            None => 1,
        };
        if p.fullmove == 0 {
            return Err(Error::new("move number must be at least 1"));
        }
        Ok(p)
    }

    pub fn to_fen(&self) -> String {
        let mut fen = String::with_capacity(90);
        for rank in (0..8).rev() {
            let mut empty = 0;
            for file in 0..8 {
                match self.piece_at(rank * 8 + file) {
                    Some(piece) => {
                        if empty > 0 {
                            fen.push(char::from(b'0' + empty));
                            empty = 0;
                        }
                        fen.push(piece.fen_char());
                    }
                    None => empty += 1,
                }
            }
            if empty > 0 {
                fen.push(char::from(b'0' + empty));
            }
            if rank > 0 {
                fen.push('/');
            }
        }
        fen.push(' ');
        fen.push(self.side.letter());
        fen.push(' ');
        if self.castling == 0 {
            fen.push('-');
        }
        for (right, c) in [
            (castle::WHITE_KING, 'K'),
            (castle::WHITE_QUEEN, 'Q'),
            (castle::BLACK_KING, 'k'),
            (castle::BLACK_QUEEN, 'q'),
        ] {
            if self.castling & right != 0 {
                fen.push(c);
            }
        }
        fen.push(' ');
        match self.en_passant {
            Some(s) => fen.push_str(&square_name(s)),
            None => fen.push('-'),
        }
        fen.push_str(&format!(" {} {}", self.halfmove, self.fullmove));
        fen
    }

    /// Castling rights allowed by the current king and rook placement.
    fn possible_castling(&self) -> u8 {
        let has = |s: Square, color, kind| self.piece_at(s) == Some(Piece::new(color, kind));
        let mut rights = 0;
        if has(4, Color::White, Kind::King) {
            if has(7, Color::White, Kind::Rook) {
                rights |= castle::WHITE_KING;
            }
            if has(0, Color::White, Kind::Rook) {
                rights |= castle::WHITE_QUEEN;
            }
        }
        if has(60, Color::Black, Kind::King) {
            if has(63, Color::Black, Kind::Rook) {
                rights |= castle::BLACK_KING;
            }
            if has(56, Color::Black, Kind::Rook) {
                rights |= castle::BLACK_QUEEN;
            }
        }
        rights
    }

    fn set_en_passant_if_legal(&mut self, target: Square) {
        let us = self.side;
        let captured_square = if us == Color::White { target - 8 } else { target + 8 };
        let candidates = attacks::pawn(us.other(), target) & self.pieces(us, Kind::Pawn);
        for from in Bits(candidates) {
            let mv = Move {
                from,
                to: target,
                piece: Kind::Pawn,
                captured: Some(Kind::Pawn),
                promotion: None,
                flags: flags::CAPTURE | flags::EN_PASSANT,
            };
            debug_assert_eq!(self.piece_at(captured_square).map(|p| p.kind), Some(Kind::Pawn));
            if self.is_legal(mv) {
                self.en_passant = Some(target);
                self.key ^= KEYS.en_passant[file_of(target) as usize];
                return;
            }
        }
    }

    // ---- move generation ----

    /// All legal moves of the side to move.
    pub fn legal_moves(&self) -> Vec<Move> {
        let mut moves = Vec::with_capacity(48);
        self.pseudo_moves(&mut moves);
        moves.retain(|&mv| self.is_legal(mv));
        moves
    }

    /// Does the side to move have at least one legal move?
    pub fn has_legal_move(&self) -> bool {
        let mut moves = Vec::with_capacity(48);
        self.pseudo_moves(&mut moves);
        moves.into_iter().any(|mv| self.is_legal(mv))
    }

    /// A pseudo-legal move is legal when it does not leave the own king attacked.
    /// Castling transit squares are checked during generation.
    fn is_legal(&self, mv: Move) -> bool {
        let next = self.make(mv);
        !next.attacked(next.king_square(self.side), self.side.other())
    }

    fn pseudo_moves(&self, out: &mut Vec<Move>) {
        let us = self.side;
        let them = us.other();
        let own = self.color_bb(us);
        let enemy = self.color_bb(them);
        let occupied = own | enemy;
        let captured_at = |s: Square| self.piece_at(s).map(|p| p.kind);
        let push = |out: &mut Vec<Move>, from: Square, to: Square, piece: Kind, extra: u8| {
            let captured = captured_at(to);
            let flags = extra | if captured.is_some() { flags::CAPTURE } else { 0 };
            out.push(Move { from, to, piece, captured, promotion: None, flags });
        };

        // Pawns.
        let (forward, start_rank, last_rank): (i8, u8, u8) = match us {
            Color::White => (8, 1, 7),
            Color::Black => (-8, 6, 0),
        };
        let add_pawn = |out: &mut Vec<Move>, from: Square, to: Square, captured: Option<Kind>, extra: u8| {
            let capture_flag = if captured.is_some() { flags::CAPTURE } else { 0 };
            if rank_of(to) == last_rank {
                for kind in PROMOTIONS {
                    out.push(Move {
                        from,
                        to,
                        piece: Kind::Pawn,
                        captured,
                        promotion: Some(kind),
                        flags: extra | capture_flag | flags::PROMOTION,
                    });
                }
            } else {
                out.push(Move { from, to, piece: Kind::Pawn, captured, promotion: None, flags: extra | capture_flag });
            }
        };
        for from in Bits(self.pieces(us, Kind::Pawn)) {
            let one = (from as i8 + forward) as Square;
            if occupied & bit(one) == 0 {
                add_pawn(out, from, one, None, 0);
                let two = (one as i8 + forward) as Square;
                if rank_of(from) == start_rank && occupied & bit(two) == 0 {
                    add_pawn(out, from, two, None, flags::DOUBLE_PUSH);
                }
            }
            for to in Bits(attacks::pawn(us, from) & enemy) {
                add_pawn(out, from, to, captured_at(to), 0);
            }
            if let Some(ep) = self.en_passant {
                if attacks::pawn(us, from) & bit(ep) != 0 {
                    out.push(Move {
                        from,
                        to: ep,
                        piece: Kind::Pawn,
                        captured: Some(Kind::Pawn),
                        promotion: None,
                        flags: flags::CAPTURE | flags::EN_PASSANT,
                    });
                }
            }
        }

        // Pieces.
        for from in Bits(self.pieces(us, Kind::Knight)) {
            for to in Bits(KNIGHT[from as usize] & !own) {
                push(out, from, to, Kind::Knight, 0);
            }
        }
        for from in Bits(self.pieces(us, Kind::Bishop)) {
            for to in Bits(attacks::bishop(from, occupied) & !own) {
                push(out, from, to, Kind::Bishop, 0);
            }
        }
        for from in Bits(self.pieces(us, Kind::Rook)) {
            for to in Bits(attacks::rook(from, occupied) & !own) {
                push(out, from, to, Kind::Rook, 0);
            }
        }
        for from in Bits(self.pieces(us, Kind::Queen)) {
            for to in Bits((attacks::rook(from, occupied) | attacks::bishop(from, occupied)) & !own) {
                push(out, from, to, Kind::Queen, 0);
            }
        }
        let king = self.king_square(us);
        for to in Bits(KING[king as usize] & !own) {
            push(out, king, to, Kind::King, 0);
        }

        // Castling. Rights guarantee king and rook on their home squares.
        let (king_right, queen_right, home) = match us {
            Color::White => (castle::WHITE_KING, castle::WHITE_QUEEN, 4u8),
            Color::Black => (castle::BLACK_KING, castle::BLACK_QUEEN, 60u8),
        };
        if self.castling & (king_right | queen_right) != 0 && !self.attacked(home, them) {
            if self.castling & king_right != 0
                && occupied & (bit(home + 1) | bit(home + 2)) == 0
                && !self.attacked(home + 1, them)
                && !self.attacked(home + 2, them)
            {
                out.push(Move {
                    from: home,
                    to: home + 2,
                    piece: Kind::King,
                    captured: None,
                    promotion: None,
                    flags: flags::KING_CASTLE,
                });
            }
            if self.castling & queen_right != 0
                && occupied & (bit(home - 1) | bit(home - 2) | bit(home - 3)) == 0
                && !self.attacked(home - 1, them)
                && !self.attacked(home - 2, them)
            {
                out.push(Move {
                    from: home,
                    to: home - 2,
                    piece: Kind::King,
                    captured: None,
                    promotion: None,
                    flags: flags::QUEEN_CASTLE,
                });
            }
        }
    }

    // ---- making moves ----

    /// Plays a pseudo-legal move without computing en passant rights of the result.
    fn make(&self, mv: Move) -> Position {
        let mut p = self.clone();
        let us = self.side;
        if let Some(ep) = p.en_passant.take() {
            p.key ^= KEYS.en_passant[file_of(ep) as usize];
        }
        p.key ^= KEYS.castling[p.castling as usize];

        if mv.has(flags::EN_PASSANT) {
            let taken = if us == Color::White { mv.to - 8 } else { mv.to + 8 };
            p.remove(taken);
        } else if mv.captured.is_some() {
            p.remove(mv.to);
        }
        let moving = p.remove(mv.from).expect("a piece stands on the origin square");
        let placed = match mv.promotion {
            Some(kind) => Piece::new(us, kind),
            None => moving,
        };
        p.put(mv.to, placed);
        if mv.has(flags::KING_CASTLE) {
            let rook = p.remove(mv.from + 3).expect("rook for castling");
            p.put(mv.from + 1, rook);
        } else if mv.has(flags::QUEEN_CASTLE) {
            let rook = p.remove(mv.from - 4).expect("rook for castling");
            p.put(mv.from - 1, rook);
        }

        p.castling &= CASTLE_KEEP[mv.from as usize] & CASTLE_KEEP[mv.to as usize];
        p.key ^= KEYS.castling[p.castling as usize];
        p.halfmove = if mv.piece == Kind::Pawn || mv.captured.is_some() { 0 } else { p.halfmove.saturating_add(1) };
        if us == Color::Black {
            p.fullmove = p.fullmove.saturating_add(1);
        }
        p.side = us.other();
        p.key ^= KEYS.side;
        p
    }

    /// Plays a move. The move must come from [`Position::legal_moves`] of this position.
    pub fn play(&self, mv: Move) -> Position {
        let mut p = self.make(mv);
        if mv.has(flags::DOUBLE_PUSH) {
            p.set_en_passant_if_legal((mv.from + mv.to) / 2);
        }
        p
    }

    /// Finds the legal move with the given UCI text (`e2e4`, `e7e8q`).
    pub fn parse_uci(&self, text: &str) -> Result<Move, Error> {
        if text.len() < 4 || text.len() > 5 || !text.is_ascii() {
            return Err(Error::new("bad UCI move"));
        }
        let from = parse_square(&text[0..2]).ok_or_else(|| Error::new("bad UCI move"))?;
        let to = parse_square(&text[2..4]).ok_or_else(|| Error::new("bad UCI move"))?;
        let promotion = match text.as_bytes().get(4) {
            None => None,
            Some(b'q') => Some(Kind::Queen),
            Some(b'r') => Some(Kind::Rook),
            Some(b'b') => Some(Kind::Bishop),
            Some(b'n') => Some(Kind::Knight),
            Some(_) => return Err(Error::new("bad UCI promotion")),
        };
        self.legal_moves()
            .into_iter()
            .find(|m| m.from == from && m.to == to && m.promotion == promotion)
            .ok_or_else(|| Error::new(format!("illegal move {text}")))
    }

    /// Only kings, or a king with a single minor piece, or kings with bishops
    /// all standing on squares of one color: no sequence of legal moves can mate.
    pub fn insufficient_material(&self) -> bool {
        let heavy = |kind| self.pieces(Color::White, kind) | self.pieces(Color::Black, kind);
        if heavy(Kind::Pawn) | heavy(Kind::Rook) | heavy(Kind::Queen) != 0 {
            return false;
        }
        let knights = heavy(Kind::Knight);
        let bishops = heavy(Kind::Bishop);
        let minors = (knights | bishops).count_ones();
        if minors <= 1 {
            return true;
        }
        const LIGHT: u64 = 0x55AA_55AA_55AA_55AA;
        knights == 0 && (bishops & LIGHT == 0 || bishops & !LIGHT == 0)
    }
}

fn parse_counter(text: &str) -> Result<u32, Error> {
    if text.is_empty() || text.len() > 6 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::new("bad move counter in FEN"));
    }
    text.parse().map_err(|_| Error::new("bad move counter in FEN"))
}

/// Counts leaf nodes of the legal move tree: the standard move generator test.
pub fn perft(position: &Position, depth: u32) -> u64 {
    if depth == 0 {
        return 1;
    }
    let moves = position.legal_moves();
    if depth == 1 {
        return moves.len() as u64;
    }
    moves.into_iter().map(|mv| perft(&position.play(mv), depth - 1)).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KIWIPETE: &str = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";

    /// Reference counts from the Chess Programming Wiki "Perft Results" page.
    #[test]
    fn perft_reference_positions() {
        let cases: [(&str, &[u64]); 6] = [
            (START_FEN, &[20, 400, 8_902, 197_281]),
            (KIWIPETE, &[48, 2_039, 97_862]),
            ("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", &[14, 191, 2_812, 43_238]),
            ("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", &[6, 264, 9_467]),
            ("rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", &[44, 1_486, 62_379]),
            ("r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", &[46, 2_079, 89_890]),
        ];
        for (fen, counts) in cases {
            let p = Position::from_fen(fen).unwrap();
            for (depth, &expected) in counts.iter().enumerate() {
                assert_eq!(perft(&p, depth as u32 + 1), expected, "{fen} depth {}", depth + 1);
            }
        }
    }

    #[test]
    #[ignore = "slow: run with --ignored in release mode"]
    fn perft_deep() {
        assert_eq!(perft(&Position::default(), 5), 4_865_609);
        assert_eq!(perft(&Position::from_fen(KIWIPETE).unwrap(), 4), 4_085_603);
        assert_eq!(perft(&Position::from_fen("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1").unwrap(), 6), 11_030_083);
    }

    #[test]
    fn fen_round_trip() {
        for fen in [
            START_FEN,
            KIWIPETE,
            "8/8/8/8/8/8/6k1/4K3 b - - 37 80",
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
        ] {
            assert_eq!(Position::from_fen(fen).unwrap().to_fen(), fen);
        }
        // Counters are optional.
        assert_eq!(Position::from_fen("8/8/8/8/8/8/6k1/4K3 w - -").unwrap().to_fen(), "8/8/8/8/8/8/6k1/4K3 w - - 0 1");
    }

    #[test]
    fn en_passant_square_kept_only_when_capture_is_legal() {
        // No black pawn can capture on e3.
        let p = Position::from_fen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1").unwrap();
        assert_eq!(p.en_passant(), None);
        assert_eq!(p, Position::from_fen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1").unwrap());
        // The capturing pawn is pinned along the rank.
        let pinned = Position::from_fen("8/8/8/KPp4r/8/8/8/7k w - c6 0 2").unwrap();
        assert_eq!(pinned.en_passant(), None);
        // A legal capture keeps the square.
        let open = Position::from_fen("8/8/8/1Pp4r/8/8/K7/7k w - c6 0 2").unwrap();
        assert_eq!(open.en_passant(), Some(parse_square("c6").unwrap()));
        assert!(open.legal_moves().iter().any(|m| m.has(flags::EN_PASSANT)));
    }

    #[test]
    fn rejects_invalid_fen() {
        for fen in [
            "",
            "8/8/8/8/8/8/8/8 w - - 0 1",                                   // no kings
            "kk6/8/8/8/8/8/8/K7 w - - 0 1",                                // two black kings
            "k7/8/8/8/8/8/8/K6P w - - 0 1",                                // pawn on first rank
            "k7/1Q6/8/8/8/8/8/K7 w - - 0 1",                               // black in check, white to move
            "k7/8/8/8/8/8/8/K7 x - - 0 1",                                 // bad side
            "k7/8/8/8/8/8/8/K7 w KK - 0 1",                                // repeated right
            "k7/8/8/8/8/8/8/K7 w - e3 0 1",                                // impossible en passant
            "k7/8/8/8/8/8/8/K7 w - - -1 1",                                // bad counter
            "k7/8/8/8/8/8/8/K7 w - - 0 0",                                 // move zero
            "k7/8/8/8/8/8/8/K8 w - - 0 1",                                 // rank too long
            "k7/8/8/8/8/8/8 w - - 0 1",                                    // 7 ranks
            "k7/8/8/8/8/8/8/K7 w - - 0 1 extra",                           // 7 fields
            "k7/8/8/8/8/8/8/K6X w - - 0 1",                                // bad letter
            "k7/8/8/8/8/8/8/K07 w - - 0 1",                                // zero count
        ] {
            assert!(Position::from_fen(fen).is_err(), "{fen}");
        }
    }

    #[test]
    fn castling_rights_follow_pieces() {
        // Rights without the rook on h1 are dropped.
        let p = Position::from_fen("r3k2r/8/8/8/8/8/8/R3K3 w KQkq - 0 1").unwrap();
        assert_eq!(p.castling(), castle::WHITE_QUEEN | castle::BLACK_KING | castle::BLACK_QUEEN);
        // Moving the king loses both rights.
        let mv = p.parse_uci("e1e2").unwrap();
        assert_eq!(p.play(mv).castling(), castle::BLACK_KING | castle::BLACK_QUEEN);
        // Capturing a rook removes the opponent's right.
        let p = Position::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
        let mv = p.parse_uci("a1a8").unwrap();
        assert_eq!(p.play(mv).castling(), castle::WHITE_KING | castle::BLACK_KING);
    }

    #[test]
    fn insufficient_material() {
        let cases = [
            ("k7/8/8/8/8/8/8/K7 w - - 0 1", true),
            ("k7/8/8/8/8/8/8/KN6 w - - 0 1", true),
            ("k7/8/8/8/8/8/8/KB6 w - - 0 1", true),
            ("kb6/8/8/8/8/8/8/KB6 w - - 0 1", false), // b8 dark, b1 light
            ("k1b5/8/8/8/8/8/8/KB6 w - - 0 1", true), // c8 light, b1 light
            ("k7/8/8/8/8/8/8/KNN5 w - - 0 1", false),
            ("k7/8/8/8/8/8/P7/K7 w - - 0 1", false),
        ];
        for (fen, expected) in cases {
            assert_eq!(Position::from_fen(fen).unwrap().insufficient_material(), expected, "{fen}");
        }
    }

    #[test]
    fn key_matches_fresh_parse() {
        let mut p = Position::default();
        for uci in ["e2e4", "c7c5", "g1f3", "d7d6", "f1b5", "c8d7", "e1g1", "b8c6", "b5c6", "d7c6", "f3e5"] {
            let mv = p.parse_uci(uci).unwrap();
            p = p.play(mv);
            assert_eq!(p.key(), Position::from_fen(&p.to_fen()).unwrap().key(), "after {uci}");
        }
    }
}
