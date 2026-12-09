//! Standard algebraic notation: writing and reading moves like `Nbd7`, `exd6`, `e8=Q+`, `O-O`.

use crate::position::Position;
use crate::types::{file_of, parse_square, rank_of, square_name, Error, Kind, Move};

/// SAN of a legal move, with `+` or `#`. `legal` must be the legal moves of `position`.
pub fn to_san(position: &Position, mv: Move, legal: &[Move]) -> String {
    let mut san = san_without_suffix(mv, legal);
    let next = position.play(mv);
    if next.in_check() {
        san.push(if next.has_legal_move() { '+' } else { '#' });
    }
    san
}

fn san_without_suffix(mv: Move, legal: &[Move]) -> String {
    if mv.has(crate::types::flags::KING_CASTLE) {
        return "O-O".into();
    }
    if mv.has(crate::types::flags::QUEEN_CASTLE) {
        return "O-O-O".into();
    }
    let mut san = String::with_capacity(8);
    if mv.piece == Kind::Pawn {
        if mv.is_capture() {
            san.push((b'a' + file_of(mv.from)) as char);
        }
    } else {
        san.push(mv.piece.letter().to_ascii_uppercase());
        let rivals: Vec<&Move> =
            legal.iter().filter(|m| m.piece == mv.piece && m.to == mv.to && m.from != mv.from).collect();
        if !rivals.is_empty() {
            let same_file = rivals.iter().any(|m| file_of(m.from) == file_of(mv.from));
            let same_rank = rivals.iter().any(|m| rank_of(m.from) == rank_of(mv.from));
            let from = square_name(mv.from);
            if !same_file {
                san.push_str(&from[..1]);
            } else if !same_rank {
                san.push_str(&from[1..]);
            } else {
                san.push_str(&from);
            }
        }
    }
    if mv.is_capture() {
        san.push('x');
    }
    san.push_str(&square_name(mv.to));
    if let Some(kind) = mv.promotion {
        san.push('=');
        san.push(kind.letter().to_ascii_uppercase());
    }
    san
}

/// Reads a move in SAN. Tolerates common variations: missing or extra check
/// marks, annotations (`!`, `?`), `0-0` for castling, `e8Q` without `=`,
/// redundant disambiguation, `e.p.`. Also accepts UCI (`e2e4`).
pub fn parse_san(position: &Position, text: &str) -> Result<Move, Error> {
    let bad = || Error::new(format!("illegal or unreadable move {}", text.chars().take(16).collect::<String>()));
    if text.len() > 16 || !text.is_ascii() {
        return Err(bad());
    }
    let mut t: String = text.trim_end_matches(['+', '#', '!', '?']).to_string();
    if let Some(stripped) = t.strip_suffix("e.p.") {
        t = stripped.trim_end().to_string();
    }
    let legal = position.legal_moves();

    let castle = t.replace('0', "O");
    if castle == "O-O" || castle == "O-O-O" {
        let flag = if castle == "O-O" {
            crate::types::flags::KING_CASTLE
        } else {
            crate::types::flags::QUEEN_CASTLE
        };
        return legal.into_iter().find(|m| m.has(flag)).ok_or_else(bad);
    }

    let bytes = t.as_bytes();
    let (piece, mut rest) = match bytes.first() {
        Some(&c @ (b'N' | b'B' | b'R' | b'Q' | b'K')) => (Kind::from_letter(c as char).unwrap(), &t[1..]),
        Some(b'P') => (Kind::Pawn, &t[1..]),
        Some(_) => (Kind::Pawn, &t[..]),
        None => return Err(bad()),
    };

    // Promotion suffix: `=Q` or `Q`.
    let mut promotion = None;
    if let Some(last) = rest.chars().last() {
        if let Some(kind @ (Kind::Queen | Kind::Rook | Kind::Bishop | Kind::Knight)) =
            Kind::from_letter(last).filter(|_| last.is_ascii_uppercase() || piece == Kind::Pawn)
        {
            if rest.len() >= 3 && rest.as_bytes()[rest.len() - 2].is_ascii_digit() || rest.ends_with(&format!("={last}"))
            {
                promotion = Some(kind);
                rest = rest[..rest.len() - 1].trim_end_matches('=');
            }
        }
    }

    if rest.len() < 2 {
        return Err(bad());
    }
    let to = parse_square(&rest[rest.len() - 2..]).ok_or_else(bad)?;
    let mut from_file = None;
    let mut from_rank = None;
    let mut capture = false;
    let mut middle = &rest[..rest.len() - 2];
    if let Some(stripped) = middle.strip_suffix(['x', ':', '-']) {
        capture = !middle.ends_with('-');
        middle = stripped;
    }
    for c in middle.chars() {
        match c {
            'a'..='h' if from_file.is_none() && from_rank.is_none() => from_file = Some(c as u8 - b'a'),
            '1'..='8' if from_rank.is_none() => from_rank = Some(c as u8 - b'1'),
            _ => return try_uci(position, text).ok_or_else(bad),
        }
    }

    let matches: Vec<Move> = legal
        .into_iter()
        .filter(|m| {
            m.piece == piece
                && m.to == to
                && m.promotion == promotion
                && from_file.map_or(true, |f| file_of(m.from) == f)
                && from_rank.map_or(true, |r| rank_of(m.from) == r)
                && (!capture || m.is_capture())
        })
        .collect();
    match matches.as_slice() {
        [mv] => Ok(*mv),
        [] => try_uci(position, text).ok_or_else(bad),
        _ => Err(Error::new(format!("ambiguous move {text}"))),
    }
}

fn try_uci(position: &Position, text: &str) -> Option<Move> {
    position.parse_uci(text).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn san_list(fen: &str) -> Vec<String> {
        let p = Position::from_fen(fen).unwrap();
        let legal = p.legal_moves();
        let mut list: Vec<String> = legal.iter().map(|&m| to_san(&p, m, &legal)).collect();
        list.sort();
        list
    }

    #[test]
    fn writes_disambiguation_and_suffixes() {
        // Knights on b1 and f3 both reach d2; rooks on a1 and a5 both reach a3.
        let list = san_list("4k3/8/8/R7/8/8/8/RN2KN2 w - - 0 1");
        assert!(list.contains(&"Nbd2".to_string()));
        assert!(list.contains(&"Nfd2".to_string()));
        assert!(list.contains(&"R1a3".to_string()));
        assert!(list.contains(&"R5a3".to_string()));
        // Mate and check.
        let p = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
        let legal = p.legal_moves();
        let mate = legal.iter().find(|m| m.uci() == "a1a8").unwrap();
        assert_eq!(to_san(&p, *mate, &legal), "Ra8#");
        // Promotion with capture and check.
        let p = Position::from_fen("1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1").unwrap();
        let legal = p.legal_moves();
        let mv = legal.iter().find(|m| m.uci() == "a7b8q").unwrap();
        assert_eq!(to_san(&p, *mv, &legal), "axb8=Q+");
        // Disambiguation by full square: queens on a1, a3 and c1 can all reach b2.
        let list = san_list("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1");
        assert!(list.contains(&"Qa1b2".to_string()), "{list:?}");
    }

    #[test]
    fn reads_variants() {
        let p = Position::default();
        for (text, uci) in [("e4", "e2e4"), ("Nf3", "g1f3"), ("Ng1f3", "g1f3"), ("Nf3!?", "g1f3"), ("e2e4", "e2e4"), ("Pe4", "e2e4")] {
            assert_eq!(parse_san(&p, text).unwrap().uci(), uci, "{text}");
        }
        let p = Position::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
        assert_eq!(parse_san(&p, "O-O").unwrap().uci(), "e1g1");
        assert_eq!(parse_san(&p, "0-0-0").unwrap().uci(), "e1c1");
        let p = Position::from_fen("1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1").unwrap();
        assert_eq!(parse_san(&p, "axb8=Q+").unwrap().uci(), "a7b8q");
        assert_eq!(parse_san(&p, "axb8N").unwrap().uci(), "a7b8n");
        assert_eq!(parse_san(&p, "a8=R").unwrap().uci(), "a7a8r");
        let p = Position::from_fen("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3").unwrap();
        assert_eq!(parse_san(&p, "exf6 e.p.").unwrap().uci(), "e5f6");
        // The b-pawn and the bishop are different pieces.
        let p = Position::from_fen("4k3/8/8/8/8/2p5/1P6/4KB2 w - - 0 1").unwrap();
        assert_eq!(parse_san(&p, "bxc3").unwrap().uci(), "b2c3");
    }

    #[test]
    fn rejects_bad_moves() {
        let p = Position::default();
        for text in ["", "e5", "Nf4", "O-O", "Ke2", "e8=Q", "xx", "Qh5", "e4e5", "ж", "Nf3Nf3Nf3Nf3Nf3Nf3"] {
            assert!(parse_san(&p, text).is_err(), "{text}");
        }
        // Ambiguous: two knights reach d2.
        let p = Position::from_fen("4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1").unwrap();
        assert!(parse_san(&p, "Nd2").is_err());
        // Promotion piece is required.
        let p = Position::from_fen("4k3/P7/8/8/8/8/8/4K3 w - - 0 1").unwrap();
        assert!(parse_san(&p, "a8").is_err());
    }
}
