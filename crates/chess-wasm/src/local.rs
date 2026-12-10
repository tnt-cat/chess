//! The site's server API inside the browser (feature `lab`, file chess_lab.wasm), for hosting
//! without our server (Cloudflare): the page calls the same paths as on the server and gets
//! the same JSON. Runs in a Web Worker (web/core/lab-worker.js).
//!
//! Commands (first line), answers are JSON with `"ok"`:
//! - `clock\n<ms since 1970>` — the current time (Rust has no clock in the browser);
//! - `lab_open\n{"files":{name:text}, "puzzles":{name:text}, "evals"?:{name:text}}` — opens Evolution Core and Sandbox
//!   from the files saved in IndexedDB and the puzzle set;
//! - `lab_tick\n<units>` → `{"busy", "jobs":[[key, job]…], "done":{kind: n}}` — runs a little of the generation or
//!   Sandbox queue; with helpers, `jobs` are games and puzzles for them, `done` counts finished units;
//! - `lab_helpers\n<n>` — `n` helper workers play the games (0 or 1: none, the lab plays itself);
//! - `lab_answer\n[[key, result]…]` → `{"taken"}` — the helpers' results;
//! - `job_run\n<job>` → `{"result"}` — a helper plays one job (no lab needed);
//! - `lab_changed` → `{"files":[[name, text]…]}` — files to save to IndexedDB;
//! - `api\n<METHOD>\n<path>\n<JSON body>` → `{"status", "body"}` — `/api/ready`, `/api/move`,
//!   `/api/analyse`, `/api/lab…`, `/api/sandbox…` as described in docs/api/.
//!
//! Differences from the server, all on the visitor's own device: the lab can be controlled
//! (it is the visitor's own lab); review uses our engine instead of Stockfish; searches stop
//! by nodes and depth only (no clock).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use chess_core::position::MAX_FEN_LEN;
use chess_core::types::Error;
use chess_core::{Color, Game, Position};
use chess_engine::eval::Evaluator;
use chess_engine::{bot_level, Bot, Limits, Score, Searcher};
use chess_evolution::api;
use chess_evolution::arenas;
use chess_evolution::clock;
use chess_evolution::lab::Lab;
use chess_evolution::remote;
use chess_evolution::store::MemoryStore;

/// Same as the server.
const MAX_API_PLIES: usize = 1200;
const MAX_API_BYTES: usize = api::MAX_BODY + 1024;
/// Saved lab files and puzzles; a long-used lab grows with its generations.
const MAX_OPEN_BYTES: usize = 512 * 1024 * 1024;
/// Helpers' answers of one round (up to 32 helpers × 3 jobs, each answer at most remote::MAX_RESULT_BYTES).
const MAX_ANSWER_BYTES: usize = 100 * remote::MAX_RESULT_BYTES;
/// One job: a position and a few moves, two sets of genes.
const MAX_JOB_BYTES: usize = 16 * 1024;
/// Our engine's review: nodes per position.
pub const ANALYSIS_NODES: u64 = 150_000;

thread_local! {
    static LAB: RefCell<Option<(Arc<Lab>, Arc<MemoryStore>)>> = const { RefCell::new(None) };
}

fn lab() -> Option<Arc<Lab>> {
    LAB.with(|l| l.borrow().as_ref().map(|(lab, _)| lab.clone()))
}

/// Answers the commands of this module; None for the others (rules commands).
pub fn dispatch(command: &str, body: &str) -> Option<Result<String, Error>> {
    let answer = match command {
        "clock" => {
            clock::set_now_ms(body.trim().parse().map_err(|_| Error::new("bad time")).ok()?);
            Ok(json!({"ok": true}))
        }
        "lab_open" => open(body),
        "lab_tick" => {
            let units = body.trim().parse::<usize>().unwrap_or(1).clamp(1, 64);
            Ok(match lab() {
                Some(lab) => {
                    let busy = lab.tick(units);
                    json!({"ok": true, "busy": busy, "jobs": lab.take_jobs(), "done": lab.take_done()})
                }
                None => json!({"ok": true, "busy": false, "jobs": [], "done": {}}),
            })
        }
        "lab_helpers" => {
            let n = body.trim().parse::<usize>().unwrap_or(0);
            if let Some(lab) = lab() {
                lab.set_helpers(n);
            }
            Ok(json!({"ok": true}))
        }
        "lab_answer" => {
            if body.len() > MAX_ANSWER_BYTES {
                return Some(Err(Error::new("answer is too large")));
            }
            let results: Vec<(String, Value)> = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return Some(Err(Error::new("bad answer"))),
            };
            Ok(json!({"ok": true, "taken": lab().map(|lab| lab.answer_jobs(results)).unwrap_or(0)}))
        }
        "job_run" => {
            if body.len() > MAX_JOB_BYTES {
                return Some(Err(Error::new("job is too large")));
            }
            match serde_json::from_str::<remote::Job>(body) {
                Ok(job) => Ok(json!({"ok": true, "result": job.run(&AtomicBool::new(false))})),
                Err(_) => Err(Error::new("bad job")),
            }
        }
        "lab_changed" => {
            let files = LAB.with(|l| l.borrow().as_ref().map(|(_, store)| store.take_changed())).unwrap_or_default();
            Ok(json!({"ok": true, "files": files}))
        }
        "api" => request(body),
        _ => return None,
    };
    Some(answer.map(|v| v.to_string()))
}

fn open(body: &str) -> Result<Value, Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Open {
        files: BTreeMap<String, String>,
        puzzles: BTreeMap<String, String>,
        /// web/data/evals files (start positions of three arenas); absent → those arenas say so.
        #[serde(default)]
        evals: BTreeMap<String, String>,
    }
    if body.len() > MAX_OPEN_BYTES {
        return Err(Error::new("saved lab is too large"));
    }
    let request: Open = serde_json::from_str(body).map_err(|_| Error::new("bad lab files"))?;
    let mut puzzles = arenas::read_puzzles(|name| request.puzzles.get(name).cloned());
    puzzles.extend(arenas::read_evals(|name| request.evals.get(name).cloned()));
    let store = Arc::new(MemoryStore::new(request.files));
    let lab = Lab::open_with(store.clone(), puzzles, 0).map_err(|e| Error::new(format!("lab: {e}")))?;
    let count = lab.puzzle_count();
    LAB.with(|l| *l.borrow_mut() = Some((lab, store)));
    Ok(json!({"ok": true, "puzzles": count}))
}

fn request(body: &str) -> Result<Value, Error> {
    if body.len() > MAX_API_BYTES {
        return Ok(answer(413, json!({"error": "request is too large"})));
    }
    let mut lines = body.splitn(3, '\n');
    let method = lines.next().unwrap_or("");
    let path = lines.next().unwrap_or("");
    let data = lines.next().unwrap_or("");
    let path_only = path.split('?').next().unwrap_or("");
    let post = method.eq_ignore_ascii_case("POST");
    Ok(match path_only {
        "/api/ready" => answer(200, json!({"engine": chess_engine::NAME, "analysis": true, "local": true, "lab": lab().is_some()})),
        "/api/move" if post => bot_move(data),
        "/api/analyse" if post => analyse(data),
        _ if api::handles(path_only) => {
            let a = api::call(lab().as_ref(), method, path, data.as_bytes(), true);
            answer(a.status, a.body)
        }
        _ => answer(404, json!({"error": "not found"})),
    })
}

fn answer(status: u16, body: Value) -> Value {
    json!({"ok": true, "status": status, "body": body})
}

fn error(status: u16, message: &str) -> Value {
    answer(status, json!({"error": message}))
}

/// Builds a game from untrusted input, with size limits before any parsing work (as the server).
fn load_game(start: Option<&str>, moves: &[String]) -> Result<Game, Value> {
    if moves.len() > MAX_API_PLIES || moves.iter().any(|m| m.len() > 5) {
        return Err(error(400, "too many or malformed moves"));
    }
    let start = start.unwrap_or("startpos");
    if start.len() > MAX_FEN_LEN {
        return Err(error(400, "malformed position"));
    }
    Game::from_uci(start, moves).map_err(|_| error(422, "illegal position or move"))
}

/// A side-to-move score from White's point of view.
fn white_score(score: Score, position: &Position) -> (Option<i32>, Option<i32>) {
    let sign = if position.side() == Color::White { 1 } else { -1 };
    match score {
        Score::Cp(cp) => (Some(cp * sign), None),
        Score::Mate(n) => (None, Some(n * sign)),
    }
}

fn bot_move(data: &str) -> Value {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct MoveRequest {
        start: Option<String>,
        moves: Vec<String>,
        level: Option<u8>,
        bot: Option<String>,
    }
    let Ok(request) = serde_json::from_str::<MoveRequest>(data) else { return error(400, "bad request") };
    enum Player {
        Level(Bot),
        Genes(Arc<Evaluator>, u64),
    }
    let player = match (&request.level, &request.bot) {
        (Some(level), None) => match bot_level(*level) {
            Some(bot) => Player::Level(bot),
            None => return error(400, "level must be from 1 to 5"),
        },
        (None, Some(id)) => {
            let Some(lab) = lab() else { return error(503, "lab unavailable") };
            let Some(genes) = api::valid_id(id).then(|| lab.genes_of(id)).flatten() else { return error(400, "no such bot") };
            Player::Genes(Arc::new(Evaluator::new(genes.weights())), lab.node_limit())
        }
        _ => return error(400, "give level or bot"),
    };
    let game = match load_game(request.start.as_deref(), &request.moves) {
        Ok(game) => game,
        Err(e) => return e,
    };
    if game.status().game_over() {
        return error(409, "game is over");
    }
    let stop = AtomicBool::new(false);
    let position = game.current().clone();
    let seed = clock::now_ms() ^ (request.moves.len() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let found = match player {
        Player::Level(Bot::Search(limits)) => Searcher::new(2).search(&game, limits, &stop, |_| {}).map(|o| (o.best, o.score, o.depth, o.nodes)),
        Player::Level(Bot::Human(style)) => chess_engine::human::choose(&game, &style, seed, &stop).map(|c| (c.best, c.score, style.depth, 0)),
        Player::Genes(eval, nodes) => Searcher::with_evaluator(2, eval)
            .search(&game, Limits { nodes, ..Limits::default() }, &stop, |_| {})
            .map(|o| (o.best, o.score, o.depth, o.nodes)),
    };
    let Some((best, score, depth, nodes)) = found else { return error(500, "engine failed") };
    let legal = position.legal_moves();
    let (cp, mate) = white_score(score, &position);
    answer(
        200,
        json!({
            "move": best.uci(),
            "san": chess_core::san::to_san(&position, best, &legal),
            "score": {"cp": cp, "mate": mate},
            "depth": depth,
            "nodes": nodes,
        }),
    )
}

/// Review of one position with our engine (the server uses Stockfish). No win/draw/loss
/// model: `wdl` is null, the page turns the score into chances itself.
fn analyse(data: &str) -> Value {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct AnalyseRequest {
        start: Option<String>,
        moves: Vec<String>,
    }
    let Ok(request) = serde_json::from_str::<AnalyseRequest>(data) else { return error(400, "bad request") };
    let game = match load_game(request.start.as_deref(), &request.moves) {
        Ok(game) => game,
        Err(e) => return e,
    };
    if game.status().game_over() {
        return error(409, "game is over");
    }
    let stop = AtomicBool::new(false);
    let position = game.current().clone();
    let Some(outcome) = Searcher::new(8).search(&game, Limits { nodes: ANALYSIS_NODES, ..Limits::default() }, &stop, |_| {}) else {
        return error(500, "engine failed");
    };
    let mut p = position.clone();
    let mut sans = Vec::new();
    let mut ucis = Vec::new();
    for &mv in &outcome.pv {
        let legal = p.legal_moves();
        if !legal.contains(&mv) {
            break;
        }
        sans.push(chess_core::san::to_san(&p, mv, &legal));
        ucis.push(mv.uci());
        p = p.play(mv);
    }
    let (cp, mate) = white_score(outcome.score, &position);
    let line = json!({"san": sans.join(" "), "pv": ucis, "cp": cp, "mate": mate, "wdl": null, "depth": outcome.depth});
    answer(
        200,
        json!({
            "engine": format!("{} (в браузере)", chess_engine::NAME),
            "nodes": ANALYSIS_NODES,
            "depth": outcome.depth,
            "cp": cp,
            "mate": mate,
            "wdl": null,
            "pv": ucis,
            "lines": [line],
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(request: &str) -> Value {
        serde_json::from_str(&crate::handle(request)).unwrap()
    }

    #[test]
    fn server_api_in_the_browser() {
        let ready = call("api\nGET\n/api/ready\n");
        assert_eq!(ready["body"]["local"], true);
        let mv = call("api\nPOST\n/api/move\n{\"moves\":[\"e2e4\"],\"level\":3}");
        assert_eq!(mv["status"], 200, "{mv}");
        let reply: String = mv["body"]["move"].as_str().unwrap().into();
        assert!(Game::from_uci("startpos", &["e2e4".to_string(), reply]).is_ok());
        assert_eq!(call("api\nPOST\n/api/move\n{\"moves\":[\"e2e5\"],\"level\":3}")["status"], 422);
        assert_eq!(call("api\nPOST\n/api/move\n{\"moves\":[],\"level\":9}")["status"], 400);
        assert_eq!(call("api\nPOST\n/api/move\n{\"moves\":[],\"bot\":\"genesis-000\"}")["status"], 503, "lab not opened yet");
        let review = call("api\nPOST\n/api/analyse\n{\"moves\":[\"f2f3\",\"e7e5\",\"g2g4\"]}");
        assert_eq!(review["body"]["mate"], -1, "Qh4# is found: {review}");
        assert_eq!(review["body"]["lines"][0]["san"].as_str().unwrap().split(' ').next(), Some("Qh4#"));
        assert_eq!(call("api\nGET\n/api/nothing\n")["status"], 404);
        assert!(call("api\nPOST\n/api/move\n{\"moves\":[]}")["status"] == 400);

        // The lab from saved files and puzzles, then a tiny generation by ticks.
        assert_eq!(call("clock\n1796850126000")["ok"], true);
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/data/puzzles");
        let mut puzzles = serde_json::Map::new();
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            puzzles.insert(path.file_name().unwrap().to_str().unwrap().into(), std::fs::read_to_string(&path).unwrap().into());
        }
        let opened = call(&format!("lab_open\n{}", json!({"files": {}, "puzzles": puzzles})));
        assert!(opened["puzzles"].as_u64().unwrap() > 1000, "{opened}");
        let started = call("api\nPOST\n/api/lab/start\n{\"size\":4,\"nodes\":400}");
        assert_eq!(started["body"]["generation"], "G1", "{started}");
        assert_eq!(call("lab_tick\n1")["busy"], true);
        let changed = call("lab_changed");
        assert!(changed["files"].as_array().unwrap().iter().any(|f| f[0] == "G1.json"));
        let mv = call("api\nPOST\n/api/move\n{\"moves\":[],\"bot\":\"genesis-000\"}");
        assert_eq!(mv["status"], 200, "{mv}");
        let overview = call("api\nGET\n/api/lab\n");
        assert_eq!(overview["body"]["running"], true);
        assert_eq!(overview["body"]["generations"][0]["id"], "G1");
        // Helpers: the tick hands out games, a helper plays one, the answer is taken.
        assert_eq!(call("lab_helpers\n2")["ok"], true);
        let tick = call("lab_tick\n1");
        let jobs = tick["jobs"].as_array().unwrap();
        assert!(!jobs.is_empty(), "{tick}");
        let played = call(&format!("job_run\n{}", jobs[0][1]));
        assert!(played["result"]["moves"].is_array(), "{played}");
        let answer = call(&format!("lab_answer\n{}", json!([[jobs[0][0], played["result"]]])));
        assert_eq!(answer["taken"], 1);
        assert!(call("job_run\n{\"kind\":\"game\"}")["error"].is_string());
        assert!(call("lab_answer\nnope")["error"].is_string());
        assert_eq!(call("api\nPOST\n/api/lab/pause\n{}")["status"], 200);
        assert_eq!(call("lab_tick\n1")["busy"], false);
        assert!(call(&format!("lab_open\n{}", "x".repeat(10)))["error"].is_string());
    }
}
