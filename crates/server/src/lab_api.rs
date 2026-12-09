//! Evolution Core and Sandbox API (docs/api/lab.md).
//!
//! Reading is open to every accepted host. Starting, pausing and Sandbox jobs use the CPU for
//! minutes, so they are accepted only on control hosts (this computer and the private Codespaces
//! address), never through `CHESS_PUBLIC_HOSTS`, until accounts and roles exist.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use chess_evolution::genes::Genes;
use chess_evolution::lab::{Lab, Settings};

use crate::{error, AppState};

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/lab", get(overview))
        .route("/api/lab/start", post(start))
        .route("/api/lab/pause", post(pause))
        .route("/api/lab/generation/{id}", get(generation))
        .route("/api/lab/tournament/{id}", get(tournament))
        .route("/api/lab/bots", get(bots))
        .route("/api/lab/bot/{id}", get(bot))
        .route("/api/lab/game/{id}", get(game))
        .route("/api/sandbox", get(sandbox))
        .route("/api/sandbox/bot", post(sandbox_bot))
        .route("/api/sandbox/job", post(sandbox_job))
        .route("/api/sandbox/stop", post(sandbox_stop))
        .route("/api/sandbox/settings", post(sandbox_settings))
}

fn lab(state: &AppState) -> Result<&Arc<Lab>, Response> {
    state.lab.as_ref().ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "lab unavailable"))
}

fn control(state: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    if state.control_hosts.iter().any(|h| h.eq_ignore_ascii_case(host)) {
        Ok(())
    } else {
        Err(error(StatusCode::FORBIDDEN, "lab control is only available to the owner"))
    }
}

/// Ids are short ASCII words: G1, T-G1, orion-2, S-g15.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn found(value: Option<serde_json::Value>) -> Response {
    match value {
        Some(v) => Json(v).into_response(),
        None => error(StatusCode::NOT_FOUND, "not found"),
    }
}

macro_rules! try_r {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(r) => return r,
        }
    };
}

async fn overview(State(state): State<Arc<AppState>>) -> Response {
    Json(try_r!(lab(&state)).overview()).into_response()
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StartRequest {
    size: Option<usize>,
    nodes: Option<u64>,
    lives: Option<u32>,
}

async fn start(State(state): State<Arc<AppState>>, headers: HeaderMap, Json(request): Json<StartRequest>) -> Response {
    try_r!(control(&state, &headers));
    let lab = try_r!(lab(&state));
    let d = Settings::default();
    let settings = Settings {
        size: request.size.unwrap_or(d.size),
        nodes: request.nodes.unwrap_or(d.nodes),
        lives: request.lives.unwrap_or(d.lives),
        ..d
    };
    match lab.start(Some(settings)) {
        Ok(id) => Json(json!({ "generation": id })).into_response(),
        Err(e) => error(StatusCode::CONFLICT, &e.0),
    }
}

async fn pause(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    try_r!(control(&state, &headers));
    try_r!(lab(&state)).pause();
    Json(json!({ "pausing": true })).into_response()
}

async fn generation(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if !valid_id(&id) {
        return error(StatusCode::BAD_REQUEST, "bad id");
    }
    found(try_r!(lab(&state)).generation(&id))
}

async fn tournament(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if !valid_id(&id) {
        return error(StatusCode::BAD_REQUEST, "bad id");
    }
    found(try_r!(lab(&state)).tournament(&id))
}

async fn bots(State(state): State<Arc<AppState>>) -> Response {
    Json(try_r!(lab(&state)).bots()).into_response()
}

async fn bot(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if !valid_id(&id) {
        return error(StatusCode::BAD_REQUEST, "bad id");
    }
    found(try_r!(lab(&state)).bot(&id))
}

async fn game(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    if !valid_id(&id) {
        return error(StatusCode::BAD_REQUEST, "bad id");
    }
    found(try_r!(lab(&state)).game(&id))
}

async fn sandbox(State(state): State<Arc<AppState>>) -> Response {
    Json(try_r!(lab(&state)).sandbox()).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BotRequest {
    parent: String,
    name: String,
    genes: Option<Genes>,
}

async fn sandbox_bot(State(state): State<Arc<AppState>>, headers: HeaderMap, Json(request): Json<BotRequest>) -> Response {
    try_r!(control(&state, &headers));
    if !valid_id(&request.parent) || request.name.len() > 200 {
        return error(StatusCode::BAD_REQUEST, "bad request");
    }
    match try_r!(lab(&state)).create_sandbox_bot(&request.parent, &request.name, request.genes) {
        Ok(id) => Json(json!({ "id": id })).into_response(),
        Err(e) => error(StatusCode::BAD_REQUEST, &e.0),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct JobRequest {
    kind: String,
    bots: Vec<String>,
    games_per_pair: u32,
    nodes: Option<u64>,
}

async fn sandbox_job(State(state): State<Arc<AppState>>, headers: HeaderMap, Json(request): Json<JobRequest>) -> Response {
    try_r!(control(&state, &headers));
    if request.bots.len() > 8 || !request.bots.iter().all(|b| valid_id(b)) {
        return error(StatusCode::BAD_REQUEST, "bad bots");
    }
    let nodes = request.nodes.unwrap_or(5_000);
    match try_r!(lab(&state)).add_job(&request.kind, &request.bots, request.games_per_pair, nodes) {
        Ok(id) => Json(json!({ "id": id })).into_response(),
        Err(e) => error(StatusCode::BAD_REQUEST, &e.0),
    }
}

async fn sandbox_stop(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    try_r!(control(&state, &headers));
    try_r!(lab(&state)).stop_sandbox();
    Json(json!({ "stopping": true })).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SettingsRequest {
    training_allowed: bool,
}

async fn sandbox_settings(State(state): State<Arc<AppState>>, headers: HeaderMap, Json(request): Json<SettingsRequest>) -> Response {
    try_r!(control(&state, &headers));
    try_r!(lab(&state)).set_training_allowed(request.training_allowed);
    Json(json!({ "trainingAllowed": request.training_allowed })).into_response()
}
