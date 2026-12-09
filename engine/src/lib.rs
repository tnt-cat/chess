pub mod position;
pub mod search;

use position::Position;

#[derive(Clone, Default)]
pub struct Game {
    pub board: Position,
    /// Position keys preceding the current board, oldest first.
    pub history: Vec<u64>,
}

impl Game {
    pub fn parse(args: &[&str]) -> Result<Self, String> {
        let split = args.iter().position(|&s| s == "moves").unwrap_or(args.len());
        let board = match &args[..split] {
            ["startpos"] => Position::default(),
            ["fen", fields @ ..] if fields.len() == 6 => Position::from_fen(&fields.join(" "))?,
            _ => return Err("expected startpos or a six-field FEN".into()),
        };
        let mut game = Self { board, history: Vec::new() };
        for &text in args.iter().skip(split + 1) {
            let mv = game.board.moves().into_iter().find(|m| m.to_string() == text)
                .ok_or_else(|| format!("illegal move {text}"))?;
            game.history.push(game.board.key());
            game.board = game.board.play(mv);
        }
        Ok(game)
    }
}

pub fn perft(board: &Position, depth: u8) -> u64 {
    if depth == 0 { return 1; }
    let moves = board.moves();
    if depth == 1 { return moves.len() as u64; }
    moves.into_iter().map(|m| perft(&board.play(m), depth - 1)).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::{search, Limits, MATE};

    fn parse(s: &str) -> Game {
        Game::parse(&s.split_whitespace().collect::<Vec<_>>()).unwrap()
    }

    #[test]
    fn reference_counts() {
        assert_eq!(perft(&Position::default(), 3), 8902);
        let kiwi = parse("fen r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
        assert_eq!(perft(&kiwi.board, 2), 2039);
        assert_eq!(perft(&kiwi.board, 3), 97862);
    }

    #[test]
    fn special_moves() {
        parse("startpos moves e2e4 a7a6 e4e5 d7d5 e5d6");
        parse("fen 7k/P7/8/8/8/8/8/4K3 w - - 0 1 moves a7a8n");
        parse("fen r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1 moves e1g1 e8c8");
        assert!(Game::parse(&["startpos","moves","e2e5"]).is_err());
    }

    #[test]
    fn finds_mate() {
        let g = parse("fen 7k/5Q2/6K1/8/8/8/8/8 w - - 0 1");
        let r = search(&g.board, &g.history, Limits { depth: 3, nodes: 20000 }, &|| false, |_| {});
        assert_eq!(r.score, MATE - 1);
        let end = g.board.play(r.pv[0]);
        assert!(end.in_check() && end.moves().is_empty());
    }

    #[test]
    fn repetition() {
        let g = parse("startpos moves g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8");
        let r = search(&g.board, &g.history, Limits { depth: 2, nodes: 1000 }, &|| false, |_| {});
        assert_eq!(r.score, 0);
        assert!(r.pv.is_empty());
    }

    #[test]
    fn reproducible_node_budget() {
        let g = Game::default();
        let run = || search(&g.board, &[], Limits { depth: 8, nodes: 500 }, &|| false, |_| {});
        let (a,b) = (run(),run());
        assert_eq!(a.nodes,500);
        assert_eq!(a.pv,b.pv);
        assert_eq!(a.score,b.score);
    }
}
