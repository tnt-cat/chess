//! UCI protocol front end, so the engine can play in arenas and GUIs.

use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use chess_core::{perft, Game, Position};

use crate::search::{Info, Limits, Score, Searcher};

type Output = Arc<Mutex<dyn Write + Send>>;

const MAX_LINE: usize = 64 * 1024;

fn say(out: &Output, line: &str) {
    if let Ok(mut out) = out.lock() {
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

struct State {
    game: Option<Game>,
    searcher: Option<Searcher>,
    running: Option<JoinHandle<Searcher>>,
    stop: Arc<AtomicBool>,
}

impl State {
    fn finish(&mut self) {
        if let Some(handle) = self.running.take() {
            self.stop.store(true, Ordering::Relaxed);
            self.searcher = handle.join().ok();
        }
        self.searcher.get_or_insert_with(|| Searcher::new(16));
    }
}

/// Reads UCI commands until `quit` or end of input.
pub fn run(input: impl BufRead, out: Output) {
    let mut state = State {
        game: Some(Game::new(Position::default())),
        searcher: Some(Searcher::new(16)),
        running: None,
        stop: Arc::new(AtomicBool::new(false)),
    };
    for line in input.lines() {
        let Ok(line) = line else { break };
        if line.len() > MAX_LINE {
            say(&out, "info string line too long, ignored");
            continue;
        }
        let tokens: Vec<&str> = line.split_whitespace().collect();
        match tokens.first().copied() {
            Some("uci") => {
                say(&out, &format!("id name {}", crate::NAME));
                say(&out, "id author Chess project");
                say(&out, "option name Hash type spin default 16 min 1 max 1024");
                say(&out, "uciok");
            }
            Some("isready") => say(&out, "readyok"),
            Some("ucinewgame") => {
                state.finish();
                if let Some(s) = state.searcher.as_mut() {
                    s.clear();
                }
                state.game = Some(Game::new(Position::default()));
            }
            Some("setoption") => {
                state.finish();
                if let ["setoption", "name", name, "value", value] = tokens.as_slice() {
                    if name.eq_ignore_ascii_case("hash") {
                        match value.parse::<usize>() {
                            Ok(mb) if (1..=1024).contains(&mb) => state.searcher = Some(Searcher::new(mb)),
                            _ => say(&out, "info string Hash must be 1 to 1024"),
                        }
                    }
                }
            }
            Some("position") => {
                state.finish();
                state.game = match parse_position(&tokens[1..]) {
                    Ok(game) => Some(game),
                    Err(e) => {
                        say(&out, &format!("info string invalid position: {e}"));
                        None
                    }
                };
            }
            Some("go") => {
                state.finish();
                let Some(game) = state.game.clone() else {
                    say(&out, "bestmove 0000");
                    continue;
                };
                let limits = parse_go(&tokens[1..], &game);
                let mut searcher = state.searcher.take().unwrap_or_else(|| Searcher::new(16));
                state.stop = Arc::new(AtomicBool::new(false));
                let stop = state.stop.clone();
                let out = out.clone();
                state.running = Some(std::thread::spawn(move || {
                    let outcome = searcher.search(&game, limits, &stop, |info| say(&out, &info_line(info)));
                    match outcome {
                        Some(o) => say(&out, &format!("bestmove {}", o.best)),
                        None => say(&out, "bestmove 0000"),
                    }
                    searcher
                }));
            }
            Some("stop") => state.finish(),
            Some("quit") => break,
            Some("perft") => {
                state.finish();
                let depth = tokens.get(1).and_then(|d| d.parse::<u32>().ok()).unwrap_or(1).min(7);
                if let Some(game) = &state.game {
                    say(&out, &format!("perft {depth} {}", perft(game.current(), depth)));
                }
            }
            Some("d") => {
                if let Some(game) = &state.game {
                    say(&out, &format!("info string fen {}", game.current().to_fen()));
                }
            }
            _ => {} // UCI: unknown commands are ignored
        }
    }
    state.finish();
}

fn parse_position(tokens: &[&str]) -> Result<Game, chess_core::Error> {
    let moves_at = tokens.iter().position(|&t| t == "moves").unwrap_or(tokens.len());
    let start = match &tokens[..moves_at] {
        ["startpos"] => "startpos".to_string(),
        ["fen", fields @ ..] if (4..=6).contains(&fields.len()) => fields.join(" "),
        _ => return Err(chess_core::Error::new("expected startpos or fen")),
    };
    let moves = tokens.get(moves_at + 1..).unwrap_or(&[]);
    Game::from_uci(&start, moves)
}

fn parse_go(tokens: &[&str], game: &Game) -> Limits {
    let mut limits = Limits::default();
    let value = |name: &str| -> Option<u64> {
        tokens.iter().position(|&t| t == name).and_then(|i| tokens.get(i + 1)).and_then(|v| v.parse().ok())
    };
    if let Some(depth) = value("depth") {
        limits.depth = depth.clamp(1, 80) as u32;
    }
    if let Some(nodes) = value("nodes") {
        limits.nodes = nodes.max(1);
    }
    if let Some(ms) = value("movetime") {
        limits.time = Some(Duration::from_millis(ms.max(1)));
    } else if !tokens.contains(&"infinite") {
        let white = game.current().side() == chess_core::Color::White;
        let (time, inc) = if white { (value("wtime"), value("winc")) } else { (value("btime"), value("binc")) };
        if let Some(time) = time {
            let inc = inc.unwrap_or(0);
            let moves_to_go = value("movestogo").unwrap_or(25).clamp(1, 50);
            let budget = time / moves_to_go + inc * 3 / 4;
            let ceiling = (time / 2).saturating_sub(50).max(10);
            limits.time = Some(Duration::from_millis(budget.min(ceiling).max(10)));
        }
    }
    limits
}

fn info_line(info: &Info) -> String {
    let score = match info.score {
        Score::Cp(cp) => format!("cp {cp}"),
        Score::Mate(n) => format!("mate {n}"),
    };
    let ms = info.elapsed.as_millis().max(1) as u64;
    let pv: Vec<String> = info.pv.iter().map(|m| m.uci()).collect();
    format!(
        "info depth {} score {score} nodes {} time {ms} nps {} pv {}",
        info.depth,
        info.nodes,
        info.nodes * 1000 / ms,
        pv.join(" ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(commands: &str) -> String {
        let buffer = Arc::new(Mutex::new(Vec::<u8>::new()));
        run(commands.as_bytes(), buffer.clone());
        let bytes = buffer.lock().unwrap().clone();
        String::from_utf8(bytes).unwrap()
    }

    #[test]
    fn handshake_and_bestmove() {
        let output = session("uci\nisready\nposition startpos moves e2e4\ngo nodes 2000\nisready\nquit\n");
        assert!(output.contains("uciok"));
        assert!(output.contains("readyok"));
        let best = output.lines().find_map(|l| l.strip_prefix("bestmove ")).unwrap();
        let game = Game::from_uci("startpos", &["e2e4", best]);
        assert!(game.is_ok(), "{best}");
    }

    #[test]
    fn rejects_bad_positions() {
        let output = session("position fen 8/8/8/8/8/8/8/8 w - - 0 1\ngo depth 1\nposition startpos moves e2e5\nquit\n");
        assert!(output.contains("info string invalid position"));
        assert!(output.contains("bestmove 0000"));
    }

    #[test]
    fn perft_command() {
        assert!(session("position startpos\nperft 3\n").contains("perft 3 8902"));
    }

    #[test]
    fn stop_ends_infinite_search() {
        let output = session("position startpos\ngo infinite\nstop\nquit\n");
        assert!(output.contains("bestmove "));
    }
}
