//! Chess rules for the whole project: the engine, the server and the browser
//! (through WebAssembly) all use this crate, so there is one implementation
//! of the rules.

#![forbid(unsafe_code)]

pub mod attacks;
pub mod game;
pub mod pgn;
pub mod position;
pub mod san;
pub mod types;
pub mod zobrist;

pub use game::{Game, Status, MAX_PLIES};
pub use position::{perft, Position, START_FEN};
pub use types::{Color, Error, Kind, Move, Piece, Square};
