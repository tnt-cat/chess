//! Evolution Core and Sandbox API (docs/api/lab.md): the requests are answered by
//! chess_evolution::api, the same code the browser build uses.
//!
//! Reading is open to every accepted host. Starting, pausing and Sandbox jobs use the CPU for
//! minutes, so they are accepted only on control hosts (this computer and the private Codespaces
//! address), never through `CHESS_PUBLIC_HOSTS`, until accounts and roles exist.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};

use chess_evolution::api;

use crate::AppState;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/lab", any(handle))
        .route("/api/lab/{*rest}", any(handle))
        .route("/api/sandbox", any(handle))
        .route("/api/sandbox/{*rest}", any(handle))
}

fn control(state: &AppState, headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    state.control_hosts.iter().any(|h| h.eq_ignore_ascii_case(host))
}

async fn handle(State(state): State<Arc<AppState>>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let control = control(&state, &headers);
    let lab = state.lab.clone();
    let path = uri.path().to_string();
    // Views of a big generation take milliseconds of CPU; keep them off the async workers.
    let answer = tokio::task::spawn_blocking(move || api::call(lab.as_ref(), method.as_str(), &path, &body, control)).await;
    match answer {
        Ok(a) => (StatusCode::from_u16(a.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(a.body)).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({"error": "lab failed"}))).into_response(),
    }
}
