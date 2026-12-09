//! A game: start position, moves played, and the resulting status
//! (check, mate, stalemate, draws by repetition, fifty moves, material).

use crate::position::Position;
use crate::san::{parse_san, to_san};
use crate::types::{Error, Move};

/// Longest game accepted from outside. The longest possible game is under 6000 plies;
/// real games are far shorter.
pub const MAX_PLIES: usize = 6000;

#[derive(Clone, Debug)]
pub struct Game {
    /// `positions[i]` is the position before move `i`; the last one is the current position.
    positions: Vec<Position>,
    moves: Vec<Move>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Status {
    pub check: bool,
    pub checkmate: bool,
    pub stalemate: bool,
    pub insufficient_material: bool,
    /// The current position occurred at least three times.
    pub threefold: bool,
    /// Fifty moves by each side without a capture or pawn move.
    pub fifty_moves: bool,
}

impl Status {
    pub fn draw(&self) -> bool {
        self.stalemate || self.insufficient_material || self.threefold || self.fifty_moves
    }

    pub fn game_over(&self) -> bool {
        self.checkmate || self.draw()
    }
}

impl Game {
    pub fn new(start: Position) -> Game {
        Game { positions: vec![start], moves: Vec::new() }
    }

    /// Builds a game from a start FEN (or `startpos`) and UCI moves.
    pub fn from_uci<S: AsRef<str>>(start: &str, moves: &[S]) -> Result<Game, Error> {
        if moves.len() > MAX_PLIES {
            return Err(Error::new("too many moves"));
        }
        let position = if start == "startpos" { Position::default() } else { Position::from_fen(start)? };
        let mut game = Game::new(position);
        for text in moves {
            let mv = game.current().parse_uci(text.as_ref())?;
            game.play(mv);
        }
        Ok(game)
    }

    pub fn start(&self) -> &Position {
        &self.positions[0]
    }

    pub fn current(&self) -> &Position {
        self.positions.last().expect("a game always has a position")
    }

    pub fn moves(&self) -> &[Move] {
        &self.moves
    }

    pub fn positions(&self) -> &[Position] {
        &self.positions
    }

    /// Plays a move that must be legal in the current position.
    pub fn play(&mut self, mv: Move) {
        let next = self.current().play(mv);
        self.moves.push(mv);
        self.positions.push(next);
    }

    /// Plays a move given in SAN (or UCI) and returns it.
    pub fn play_san(&mut self, text: &str) -> Result<Move, Error> {
        if self.moves.len() >= MAX_PLIES {
            return Err(Error::new("too many moves"));
        }
        let mv = parse_san(self.current(), text)?;
        self.play(mv);
        Ok(mv)
    }

    /// SAN of every move played, with check and mate marks.
    pub fn sans(&self) -> Vec<String> {
        self.moves
            .iter()
            .zip(&self.positions)
            .map(|(&mv, position)| to_san(position, mv, &position.legal_moves()))
            .collect()
    }

    /// How many times the current position has occurred, this time included.
    /// Only positions since the last capture or pawn move can repeat.
    pub fn repetitions(&self) -> usize {
        let current = self.current();
        let window = (current.halfmove() as usize).min(self.positions.len() - 1);
        self.positions[self.positions.len() - 1 - window..].iter().filter(|p| p.key() == current.key()).count()
    }

    /// Keys of positions before the current one that can still repeat, oldest first.
    pub fn repetition_keys(&self) -> Vec<u64> {
        let window = (self.current().halfmove() as usize).min(self.positions.len() - 1);
        let end = self.positions.len() - 1;
        self.positions[end - window..end].iter().map(Position::key).collect()
    }

    pub fn status(&self) -> Status {
        let p = self.current();
        let check = p.in_check();
        let any_move = p.has_legal_move();
        Status {
            check,
            checkmate: check && !any_move,
            stalemate: !check && !any_move,
            insufficient_material: p.insufficient_material(),
            threefold: self.repetitions() >= 3,
            fifty_moves: p.halfmove() >= 100,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(sans: &[&str]) -> Game {
        let mut game = Game::new(Position::default());
        for san in sans {
            game.play_san(san).unwrap();
        }
        game
    }

    #[test]
    fn fools_mate() {
        let game = play(&["f3", "e5", "g4", "Qh4#"]);
        let status = game.status();
        assert!(status.check && status.checkmate && status.game_over());
        assert_eq!(game.sans(), ["f3", "e5", "g4", "Qh4#"]);
    }

    #[test]
    fn threefold_repetition() {
        let shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        let game = play(&shuffle);
        assert_eq!(game.repetitions(), 2);
        assert!(!game.status().threefold);
        let game = play(&[&shuffle[..], &shuffle[..]].concat());
        assert_eq!(game.repetitions(), 3);
        assert!(game.status().threefold && game.status().draw());
    }

    #[test]
    fn stalemate_and_fifty_moves() {
        let game = Game::from_uci("7k/5K2/6Q1/8/8/8/8/8 b - - 0 1", &[] as &[&str]).unwrap();
        assert!(game.status().stalemate);
        let game = Game::from_uci("7k/8/8/8/8/8/8/R5K1 w - - 99 80", &["a1a2"]).unwrap();
        assert!(game.status().fifty_moves);
    }

    #[test]
    fn rejects_illegal_uci() {
        assert!(Game::from_uci("startpos", &["e2e5"]).is_err());
        assert!(Game::from_uci("startpos", &["e2e4", "e2e4"]).is_err());
        assert!(Game::from_uci("not a fen", &[] as &[&str]).is_err());
    }
}
