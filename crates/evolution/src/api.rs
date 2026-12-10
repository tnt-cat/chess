//! Evolution Core and Sandbox requests (docs/api/lab.md), shared by the Rust server and
//! the browser build: both pass the method, the raw path and the body, and send back the
//! status and JSON answered here. One implementation, one set of input checks.
//!
//! Reading is open. Starting, pausing and Sandbox jobs need `control`: on the server only
//! the owner's addresses have it; in the browser the lab runs on the visitor's own device.

use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::genes::Genes;
use crate::lab::{Lab, Settings};

/// Largest request body accepted.
pub const MAX_BODY: usize = 32 * 1024;

pub struct Answer {
    pub status: u16,
    pub body: Value,
}

fn ok(body: Value) -> Answer {
    Answer { status: 200, body }
}

fn fail(status: u16, message: &str) -> Answer {
    Answer { status, body: json!({ "error": message }) }
}

/// Ids are short ASCII words: G1, T-G1, orion-2, S-g15.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// True for paths this module answers.
pub fn handles(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or("");
    ["/api/lab", "/api/sandbox"].iter().any(|p| path == *p || path.strip_prefix(p).is_some_and(|r| r.starts_with('/')))
}

/// Decodes `%XX` escapes; None for broken escapes or text that is not UTF-8.
fn decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = segment.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn parse<T: DeserializeOwned>(body: &[u8]) -> Result<T, Answer> {
    if body.len() > MAX_BODY {
        return Err(fail(413, "request is too large"));
    }
    let body: &[u8] = if body.iter().all(u8::is_ascii_whitespace) { b"{}" } else { body };
    serde_json::from_slice(body).map_err(|e| match e.classify() {
        serde_json::error::Category::Data => fail(422, "bad request fields"),
        _ => fail(400, "request is not JSON"),
    })
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StartRequest {
    size: Option<usize>,
    nodes: Option<u64>,
    lives: Option<u32>,
    match_pairs: Option<u32>,
    arena_tasks: Option<usize>,
    arena_games: Option<usize>,
    tiebreak_pairs: Option<u32>,
    recovery_rounds: Option<u32>,
    recovery_swiss_max: Option<usize>,
    max_plies: Option<usize>,
    arena_plies: Option<usize>,
    /// Generations to run one after another (Evolution Control), 1–20.
    generations: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BotRequest {
    parent: String,
    name: String,
    genes: Option<Genes>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct JobRequest {
    kind: String,
    bots: Vec<String>,
    games_per_pair: u32,
    nodes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SettingsRequest {
    training_allowed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

/// Answers one request. `path` is the raw path (with `%` escapes), `lab` None → 503.
pub fn call(lab: Option<&Arc<Lab>>, method: &str, path: &str, body: &[u8], control: bool) -> Answer {
    let path = path.split('?').next().unwrap_or("");
    let Some(parts) = path.trim_start_matches('/').split('/').map(decode).collect::<Option<Vec<String>>>() else {
        return fail(400, "bad path");
    };
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    let Some(lab) = lab else { return fail(503, "lab unavailable") };
    let get = method.eq_ignore_ascii_case("GET");
    let post = method.eq_ignore_ascii_case("POST");
    let found = |v: Option<Value>| v.map(ok).unwrap_or_else(|| fail(404, "not found"));
    let by_id = |id: &str, view: &dyn Fn(&str) -> Option<Value>| if valid_id(id) { found(view(id)) } else { fail(400, "bad id") };
    let needs_control = post;
    if needs_control && !control {
        return fail(403, "lab control is only available to the owner");
    }
    macro_rules! body {
        ($t:ty) => {
            match parse::<$t>(body) {
                Ok(v) => v,
                Err(answer) => return answer,
            }
        };
    }
    match (get, post, parts.as_slice()) {
        (true, _, ["api", "lab"]) => ok(lab.overview()),
        (true, _, ["api", "lab", "bots"]) => ok(lab.bots()),
        (true, _, ["api", "lab", "generation", id]) => by_id(id, &|id| lab.generation(id)),
        (true, _, ["api", "lab", "tournament", id]) => by_id(id, &|id| lab.tournament(id)),
        (true, _, ["api", "lab", "bot", id]) => by_id(id, &|id| lab.bot(id)),
        (true, _, ["api", "lab", "game", id]) => by_id(id, &|id| lab.game(id)),
        (true, _, ["api", "lab", "hall"]) => ok(lab.hall()),
        (true, _, ["api", "lab", "tree"]) => ok(lab.tree()),
        (true, _, ["api", "lab", "history"]) => ok(lab.history()),
        (true, _, ["api", "lab", "compare", a, b]) => {
            if valid_id(a) && valid_id(b) {
                found(lab.compare(a, b))
            } else {
                fail(400, "bad id")
            }
        }
        (true, _, ["api", "sandbox"]) => ok(lab.sandbox()),
        (_, true, ["api", "lab", "start"]) => {
            let request = body!(StartRequest);
            let d = Settings::default();
            let settings = Settings {
                size: request.size.unwrap_or(d.size),
                nodes: request.nodes.unwrap_or(d.nodes),
                lives: request.lives.unwrap_or(d.lives),
                match_pairs: request.match_pairs.unwrap_or(d.match_pairs),
                arena_tasks: request.arena_tasks.unwrap_or(d.arena_tasks),
                arena_games: request.arena_games.unwrap_or(d.arena_games),
                tiebreak_pairs: request.tiebreak_pairs.unwrap_or(d.tiebreak_pairs),
                recovery_rounds: request.recovery_rounds.unwrap_or(d.recovery_rounds),
                recovery_swiss_max: request.recovery_swiss_max.unwrap_or(d.recovery_swiss_max),
                max_plies: request.max_plies.unwrap_or(d.max_plies),
                arena_plies: request.arena_plies.unwrap_or(d.arena_plies),
            };
            match lab.start_series(Some(settings), request.generations.unwrap_or(1)) {
                Ok(id) => ok(json!({ "generation": id })),
                Err(e) => fail(409, &e.0),
            }
        }
        (_, true, ["api", "lab", "pause"]) => {
            body!(Empty);
            lab.pause();
            ok(json!({ "pausing": true }))
        }
        (_, true, ["api", "sandbox", "bot"]) => {
            let request = body!(BotRequest);
            if !valid_id(&request.parent) || request.name.len() > 200 {
                return fail(400, "bad request");
            }
            match lab.create_sandbox_bot(&request.parent, &request.name, request.genes) {
                Ok(id) => ok(json!({ "id": id })),
                Err(e) => fail(400, &e.0),
            }
        }
        (_, true, ["api", "sandbox", "job"]) => {
            let request = body!(JobRequest);
            if request.bots.len() > 9 || !request.bots.iter().all(|b| valid_id(b)) {
                return fail(400, "bad bots");
            }
            match lab.add_job(&request.kind, &request.bots, request.games_per_pair, request.nodes.unwrap_or(5_000)) {
                Ok(id) => ok(json!({ "id": id })),
                Err(e) => fail(400, &e.0),
            }
        }
        (_, true, ["api", "sandbox", "stop"]) => {
            body!(Empty);
            lab.stop_sandbox();
            ok(json!({ "stopping": true }))
        }
        (_, true, ["api", "sandbox", "settings"]) => {
            let request = body!(SettingsRequest);
            lab.set_training_allowed(request.training_allowed);
            ok(json!({ "trainingAllowed": request.training_allowed }))
        }
        _ => fail(404, "not found"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    use crate::store::MemoryStore;

    fn lab() -> Arc<Lab> {
        Lab::open_with(Arc::new(MemoryStore::new(BTreeMap::new())), Vec::new(), 0).unwrap()
    }

    #[test]
    fn routes_checks_and_errors() {
        let lab = lab();
        let l = Some(&lab);
        assert!(handles("/api/lab") && handles("/api/lab/bots") && handles("/api/sandbox/job") && !handles("/api/labx") && !handles("/api/move"));
        assert_eq!(call(None, "GET", "/api/lab", b"", true).status, 503);
        assert_eq!(call(l, "GET", "/api/lab", b"", false).status, 200);
        assert_eq!(call(l, "GET", "/api/lab/bot/genesis-000", b"", false).status, 200);
        assert_eq!(call(l, "GET", "/api/lab/bot/a%20b", b"", false).status, 400);
        assert_eq!(call(l, "GET", "/api/lab/bot/%zz", b"", false).status, 400);
        assert_eq!(call(l, "GET", "/api/lab/generation/G9", b"", false).status, 404);
        assert_eq!(call(l, "POST", "/api/lab/start", b"{}", false).status, 403);
        assert_eq!(call(l, "POST", "/api/lab/start", br#"{"evil":1}"#, true).status, 422);
        assert_eq!(call(l, "POST", "/api/lab/start", b"{", true).status, 400);
        assert_eq!(call(l, "POST", "/api/lab/start", &vec![b' '; MAX_BODY + 1], true).status, 413);
        assert_eq!(call(l, "DELETE", "/api/lab", b"", true).status, 404);
        let made = call(l, "POST", "/api/sandbox/bot", r#"{"parent":"genesis-000","name":"Тест"}"#.as_bytes(), true);
        assert_eq!(made.status, 200, "{}", made.body);
        assert_eq!(call(l, "POST", "/api/sandbox/bot", br#"{"parent":"genesis-000","name":"<b>"}"#, true).status, 400);
        let started = call(l, "POST", "/api/lab/start", br#"{"size":4,"nodes":500}"#, true);
        assert_eq!(started.body["generation"], "G1");
        assert_eq!(call(l, "POST", "/api/lab/start", b"", true).status, 409, "already running");
        assert_eq!(call(l, "POST", "/api/lab/pause", b"", true).status, 200);
        for path in ["/api/lab/hall", "/api/lab/tree", "/api/lab/history", "/api/lab/compare/genesis-000/genesis-000"] {
            assert_eq!(call(l, "GET", path, b"", false).status, 200, "{path}");
        }
        assert_eq!(call(l, "GET", "/api/lab/compare/genesis-000/nobody", b"", false).status, 404);
        assert_eq!(call(l, "GET", "/api/lab/compare/genesis-000/a%2Fb", b"", false).status, 400);
        assert_eq!(call(l, "GET", "/api/lab/compare/genesis-000", b"", false).status, 404);
        assert_eq!(call(l, "POST", "/api/sandbox/job", br#"{"kind":"league","bots":["genesis-000"],"gamesPerPair":2}"#, true).status, 400);
    }
}
