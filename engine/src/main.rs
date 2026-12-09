use std::io::{self, BufRead};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::thread;
use std::time::{Duration, Instant};
use chess_engine::{Game, search::{search, Limits, MATE}};

struct Job {
    stop: Arc<AtomicBool>,
    discard: Arc<AtomicBool>,
    handle: thread::JoinHandle<()>,
}

fn finish(job: &mut Option<Job>, discard: bool) {
    if let Some(j) = job.take() {
        j.discard.store(discard, Ordering::Relaxed);
        j.stop.store(true, Ordering::Relaxed);
        let _ = j.handle.join();
    }
}

fn number(args: &[&str], name: &str) -> Option<u64> {
    args.windows(2).find(|w| w[0] == name)?.get(1)?.parse().ok()
}

fn start(game: Game, args: &[&str]) -> Job {
    let (time, inc) = if game.board.white() { ("wtime", "winc") } else { ("btime", "binc") };
    let budget = number(args, "movetime").or_else(|| number(args, time).map(|left| {
        (left / 32 + number(args, inc).unwrap_or(0) / 2).min(left / 3).max(1)
    })).map(Duration::from_millis);
    let limits = Limits {
        depth: number(args, "depth").unwrap_or(64).clamp(1, 64) as u8,
        nodes: number(args, "nodes").unwrap_or(u64::MAX),
    };
    let stop = Arc::new(AtomicBool::new(false));
    let discard = Arc::new(AtomicBool::new(false));
    let (cancel, silent) = (stop.clone(), discard.clone());
    let handle = thread::spawn(move || {
        let clock = Instant::now();
        let stopped = || cancel.load(Ordering::Relaxed) || budget.is_some_and(|b| clock.elapsed() >= b);
        let result = search(&game.board, &game.history, limits, &stopped, |r| {
            let score = if r.score.abs() >= MATE - 96 {
                format!("mate {}", r.score.signum() * ((MATE - r.score.abs() + 1) / 2))
            } else { format!("cp {}", r.score) };
            let pv = r.pv.iter().map(ToString::to_string).collect::<Vec<_>>().join(" ");
            let ms = clock.elapsed().as_millis();
            println!("info depth {} nodes {} time {} nps {} score {} pv {}",
                r.depth, r.nodes, ms, u128::from(r.nodes) * 1000 / ms.max(1), score, pv);
        });
        if !silent.load(Ordering::Relaxed) {
            println!("bestmove {}", result.pv.first().map(ToString::to_string).unwrap_or_else(|| "0000".into()));
        }
    });
    Job { stop, discard, handle }
}

fn main() {
    let mut game = Game::default();
    let mut job = None;
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let fields: Vec<_> = line.split_whitespace().collect();
        match fields.as_slice() {
            ["uci"] => println!("id name Chess Rust 0.1\nid author Chess\nuciok"),
            ["isready"] => println!("readyok"),
            ["legal"] => println!("legal {}", game.board.moves().iter().map(ToString::to_string).collect::<Vec<_>>().join(" ")),
            ["ucinewgame"] => { finish(&mut job, true); game = Game::default(); }
            ["position", args @ ..] => {
                finish(&mut job, true);
                match Game::parse(args) {
                    Ok(next) => game = next,
                    Err(e) => println!("info string Invalid position: {e}"),
                }
            }
            ["go", args @ ..] => { finish(&mut job, true); job = Some(start(game.clone(), args)); }
            ["stop"] => finish(&mut job, false),
            ["quit"] => { finish(&mut job, true); return; }
            _ => {}
        }
    }
    finish(&mut job, false);
}
