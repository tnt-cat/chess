//! UCI executable: `chess-engine` reads UCI commands from standard input.

use std::io::{stdin, stdout};
use std::sync::{Arc, Mutex};

fn main() {
    chess_engine::uci::run(stdin().lock(), Arc::new(Mutex::new(stdout())));
}
