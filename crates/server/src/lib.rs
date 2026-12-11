//! Chess web server.
//!
//! Security model:
//! - Serves only the `web/` directory; hidden files and paths outside it are refused.
//! - Accepts only requests addressed to configured host names (blocks DNS rebinding).
//! - State-changing requests must come from the site's own pages (Origin check).
//! - Every input is size-limited and validated by chess-core before use.
//! - Engine and analyzer work is bounded in time, nodes and concurrency.
//! - Strict security headers on every response (CSP without inline scripts).

#![forbid(unsafe_code)]

pub mod analysis;
mod lab_api;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::Semaphore;
use tower_http::services::ServeDir;

use chess_core::{Game, Position};
use chess_engine::eval::Evaluator;
use chess_engine::{bot_level, Bot, Limits, Score, Searcher};
use chess_evolution::lab::Lab;
use std::hash::BuildHasher;

use analysis::{Analyzer, AnalyzerError};

/// Longest game the API accepts.
pub const MAX_API_PLIES: usize = 1200;
const BODY_LIMIT: usize = 32 * 1024;
const ENGINE_SLOTS: usize = 2;
const ENGINE_WAIT: Duration = Duration::from_secs(3);
const ANALYSIS_WAIT: Duration = Duration::from_secs(15);
const ANALYSIS_LIMIT: Duration = Duration::from_secs(20);
const REQUEST_LIMIT: Duration = Duration::from_secs(30);

const CSP: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; \
style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; \
manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub struct Config {
    pub web_dir: PathBuf,
    /// Accepted `Host` header values, such as `127.0.0.1:3210`.
    pub allowed_hosts: Vec<String>,
    pub stockfish: Option<PathBuf>,
    pub analysis_nodes: u64,
    /// Evolution Core and Sandbox (None: the lab is off).
    pub lab: Option<Arc<Lab>>,
    /// Hosts allowed to start and stop lab runs (this computer, the private Codespaces address).
    pub control_hosts: Vec<String>,
}

struct AppState {
    allowed_hosts: Vec<String>,
    engine_slots: Arc<Semaphore>,
    analyzer: Option<Analyzer>,
    lab: Option<Arc<Lab>>,
    control_hosts: Vec<String>,
}

pub fn router(config: Config) -> Router {
    let state = Arc::new(AppState {
        allowed_hosts: config.allowed_hosts,
        engine_slots: Arc::new(Semaphore::new(ENGINE_SLOTS)),
        analyzer: config.stockfish.map(|path| Analyzer::new(path, config.analysis_nodes)),
        lab: config.lab,
        control_hosts: config.control_hosts,
    });
    let api = Router::new()
        .route("/api/ready", get(ready))
        .route("/api/move", post(bot_move))
        .route("/api/analyse", post(analyse))
        .merge(lab_api::routes())
        .fallback(|| async { error(StatusCode::NOT_FOUND, "not found") })
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(state.clone());
    let files = ServeDir::new(config.web_dir).append_index_html_on_directories(true);
    Router::new()
        .merge(api)
        .fallback_service(files)
        .layer(middleware::from_fn_with_state(state, guard))
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// Checks Host, Origin and path; adds security headers; bounds request time.
async fn guard(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let mut response = match check(&state, request.method(), request.uri().path(), request.headers()) {
        Err(status) => error(status, "forbidden"),
        Ok(()) => {
            let api = request.uri().path().starts_with("/api/");
            match tokio::time::timeout(REQUEST_LIMIT, next.run(request)).await {
                Ok(mut response) => {
                    let cache = if api { "no-store" } else { "no-cache" };
                    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
                    response
                }
                Err(_) => error(StatusCode::GATEWAY_TIMEOUT, "timeout"),
            }
        }
    };
    let headers = response.headers_mut();
    for (name, value) in [
        (header::CONTENT_SECURITY_POLICY, CSP),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::HeaderName::from_static("cross-origin-opener-policy"), "same-origin"),
        (header::HeaderName::from_static("cross-origin-resource-policy"), "same-origin"),
        (
            header::HeaderName::from_static("permissions-policy"),
            "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

fn check(state: &AppState, method: &Method, path: &str, headers: &HeaderMap) -> Result<(), StatusCode> {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    if !state.allowed_hosts.iter().any(|allowed| allowed.eq_ignore_ascii_case(host)) {
        return Err(StatusCode::FORBIDDEN);
    }
    let lower = path.to_ascii_lowercase();
    if lower.contains("/.") || lower.contains("/%2e") || lower.contains('\\') || lower.contains("%5c") {
        return Err(StatusCode::NOT_FOUND);
    }
    if method != Method::GET && method != Method::HEAD {
        let origin = headers.get(header::ORIGIN).and_then(|h| h.to_str().ok()).unwrap_or("");
        let same_origin = origin.eq_ignore_ascii_case(&format!("http://{host}"))
            || origin.eq_ignore_ascii_case(&format!("https://{host}"));
        let fetch_site = headers.get("sec-fetch-site").and_then(|h| h.to_str().ok());
        if !same_origin || fetch_site.is_some_and(|s| s != "same-origin") {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    Ok(())
}

async fn ready(State(state): State<Arc<AppState>>) -> Json<serde_json::Value> {
    Json(json!({ "engine": chess_engine::NAME, "analysis": state.analyzer.is_some() }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveRequest {
    start: Option<String>,
    moves: Vec<String>,
    /// Site level 1–5, or…
    level: Option<u8>,
    /// …an Evolution Core / Sandbox bot id: it plays with its genes and the lab's node limit.
    bot: Option<String>,
}

/// How the server picks a move for a request.
enum Player {
    Level(Bot),
    Genes(Arc<Evaluator>, Limits),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnalyseRequest {
    start: Option<String>,
    moves: Vec<String>,
}

/// Builds a game from untrusted input, with size limits before any parsing work.
fn load_game(start: Option<&str>, moves: &[String]) -> Result<Game, Response> {
    if moves.len() > MAX_API_PLIES || moves.iter().any(|m| m.len() > 5) {
        return Err(error(StatusCode::BAD_REQUEST, "too many or malformed moves"));
    }
    let start = start.unwrap_or("startpos");
    if start.len() > chess_core::position::MAX_FEN_LEN {
        return Err(error(StatusCode::BAD_REQUEST, "malformed position"));
    }
    Game::from_uci(start, moves).map_err(|_| error(StatusCode::UNPROCESSABLE_ENTITY, "illegal position or move"))
}

/// Sets the stop flag when dropped, so an abandoned request stops its search.
struct StopOnDrop(Arc<AtomicBool>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
struct ScoreJson {
    cp: Option<i32>,
    mate: Option<i32>,
}

/// Converts a side-to-move score to White's point of view.
fn white_score(score: Score, position: &Position) -> ScoreJson {
    let sign = if position.side() == chess_core::Color::White { 1 } else { -1 };
    match score {
        Score::Cp(cp) => ScoreJson { cp: Some(cp * sign), mate: None },
        Score::Mate(n) => ScoreJson { cp: None, mate: Some(n * sign) },
    }
}

async fn bot_move(State(state): State<Arc<AppState>>, Json(request): Json<MoveRequest>) -> Response {
    let player = match (&request.level, &request.bot) {
        (Some(level), None) => match bot_level(*level) {
            Some(bot) => Player::Level(bot),
            None => return error(StatusCode::BAD_REQUEST, "level must be from 1 to 5"),
        },
        (None, Some(id)) => {
            let Some(lab) = &state.lab else { return error(StatusCode::SERVICE_UNAVAILABLE, "lab unavailable") };
            let valid = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
            let Some(genes) = valid.then(|| lab.genes_of(id)).flatten() else {
                return error(StatusCode::BAD_REQUEST, "no such bot");
            };
            let limits = Limits { nodes: lab.node_limit(), time: Some(Duration::from_secs(2)), ..Limits::default() };
            Player::Genes(Arc::new(Evaluator::new(genes.weights())), limits)
        }
        _ => return error(StatusCode::BAD_REQUEST, "give level or bot"),
    };
    let game = match load_game(request.start.as_deref(), &request.moves) {
        Ok(game) => game,
        Err(response) => return response,
    };
    if game.status().game_over() {
        return error(StatusCode::CONFLICT, "game is over");
    }
    let permit = match tokio::time::timeout(ENGINE_WAIT, state.engine_slots.clone().acquire_owned()).await {
        Ok(Ok(permit)) => permit,
        _ => return error(StatusCode::TOO_MANY_REQUESTS, "engine is busy"),
    };
    let stop = Arc::new(AtomicBool::new(false));
    let _stop_guard = StopOnDrop(stop.clone());
    let position = game.current().clone();
    // A fresh random seed per request, from the standard library (no extra dependency).
    let seed = std::collections::hash_map::RandomState::new().hash_one(request.moves.len());
    let search = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        match player {
            Player::Level(Bot::Search(limits)) => {
                Searcher::new(2).search(&game, limits, &stop, |_| {}).map(|o| (o.best, o.score, o.depth, o.nodes))
            }
            Player::Level(Bot::Human(style)) => {
                chess_engine::human::choose(&game, &style, seed, &stop).map(|c| (c.best, c.score, style.depth, 0))
            }
            Player::Genes(eval, limits) => Searcher::with_evaluator(2, eval)
                .search(&game, limits, &stop, |_| {})
                .map(|o| (o.best, o.score, o.depth, o.nodes)),
        }
    });
    match search.await {
        Ok(Some((best, score, depth, nodes))) => {
            let legal = position.legal_moves();
            let san = chess_core::san::to_san(&position, best, &legal);
            Json(json!({
                "move": best.uci(),
                "san": san,
                "score": white_score(score, &position),
                "depth": depth,
                "nodes": nodes,
            }))
            .into_response()
        }
        _ => error(StatusCode::INTERNAL_SERVER_ERROR, "engine failed"),
    }
}

async fn analyse(State(state): State<Arc<AppState>>, Json(request): Json<AnalyseRequest>) -> Response {
    let Some(analyzer) = &state.analyzer else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "analysis unavailable");
    };
    let game = match load_game(request.start.as_deref(), &request.moves) {
        Ok(game) => game,
        Err(response) => return response,
    };
    if game.status().game_over() {
        return error(StatusCode::CONFLICT, "game is over");
    }
    let report = match analyzer.analyse(&game, ANALYSIS_WAIT, ANALYSIS_LIMIT).await {
        Ok(report) => report,
        Err(AnalyzerError::Busy) => return error(StatusCode::SERVICE_UNAVAILABLE, "analyzer is busy"),
        Err(AnalyzerError::Failed) => return error(StatusCode::BAD_GATEWAY, "analyzer failed"),
    };
    let position = game.current();
    let white = position.side() == chess_core::Color::White;
    let sign = if white { 1 } else { -1 };
    let lines: Vec<serde_json::Value> = report
        .lines
        .iter()
        .map(|line| {
            // Keep only the legal prefix of the variation and write it in SAN.
            let mut p = position.clone();
            let mut sans = Vec::new();
            let mut ucis = Vec::new();
            for text in &line.pv {
                let legal = p.legal_moves();
                let Some(&mv) = legal.iter().find(|m| m.uci() == *text) else { break };
                sans.push(chess_core::san::to_san(&p, mv, &legal));
                ucis.push(mv.uci());
                p = p.play(mv);
            }
            let wdl = line.wdl.map(|[w, d, l]| if white { [w, d, l] } else { [l, d, w] });
            json!({
                "san": sans.join(" "),
                "pv": ucis,
                "cp": line.cp.map(|v| v * sign),
                "mate": line.mate.map(|v| v * sign),
                "wdl": wdl,
                "depth": line.depth,
            })
        })
        .collect();
    let best = &lines[0];
    Json(json!({
        "engine": report.engine,
        "nodes": report.nodes,
        "depth": best["depth"],
        "cp": best["cp"],
        "mate": best["mate"],
        "wdl": best["wdl"],
        "pv": best["pv"],
        "lines": lines,
    }))
    .into_response()
}

#[cfg(test)]
mod static_site_tests {
    /// The static copy of the site (Cloudflare, scripts/site/_headers) sends the same policy, plus only
    /// Cloudflare Turnstile (the «not a robot» check of registration, which exists only there).
    #[test]
    fn static_hosting_headers_match_the_server() {
        let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts/site/_headers")).unwrap();
        let csp = text.lines().find_map(|l| l.trim().strip_prefix("Content-Security-Policy: ")).unwrap();
        let turnstile = "https://challenges.cloudflare.com";
        let expected = super::CSP
            .replacen("script-src 'self' 'wasm-unsafe-eval';", &format!("script-src 'self' 'wasm-unsafe-eval' {turnstile};"), 1)
            .replacen("frame-ancestors 'none'", &format!("frame-src {turnstile}; frame-ancestors 'none'"), 1);
        assert_ne!(expected, super::CSP);
        assert_eq!(csp, expected);
        for header in ["X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer", "X-Frame-Options: DENY", "Cross-Origin-Opener-Policy: same-origin"] {
            assert!(text.lines().any(|l| l.trim() == header), "{header}");
        }
    }
}
