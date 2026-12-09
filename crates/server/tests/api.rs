//! Server tests through the router, without opening a socket.

use std::path::PathBuf;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

use chess_server::{analysis, router, Config};

const HOST: &str = "127.0.0.1:3210";

fn web_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("chess-server-test-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("core")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>Chess</title>").unwrap();
    std::fs::write(dir.join("app.js"), "console.log(1)").unwrap();
    std::fs::write(dir.join(".secret"), "hidden").unwrap();
    dir
}

fn app(stockfish: bool) -> axum::Router {
    router(Config {
        web_dir: web_dir(),
        allowed_hosts: vec![HOST.into()],
        stockfish: if stockfish { analysis::locate(None) } else { None },
        analysis_nodes: 20_000,
    })
}

async fn send(app: axum::Router, request: Request<Body>) -> (StatusCode, axum::http::HeaderMap, String) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, headers, String::from_utf8_lossy(&body).into_owned())
}

fn get(path: &str) -> Request<Body> {
    Request::get(path).header("host", HOST).body(Body::empty()).unwrap()
}

fn post(path: &str, body: &str) -> Request<Body> {
    Request::post(path)
        .header("host", HOST)
        .header("origin", format!("http://{HOST}"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn serves_interface_with_security_headers() {
    let (status, headers, body) = send(app(false), get("/")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("<title>Chess</title>"));
    let csp = headers["content-security-policy"].to_str().unwrap();
    assert!(csp.contains("default-src 'none'") && csp.contains("script-src 'self' 'wasm-unsafe-eval'"));
    assert!(!csp.contains("unsafe-eval'") || csp.contains("wasm-unsafe-eval"));
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert_eq!(headers["x-frame-options"], "DENY");
    assert_eq!(headers["referrer-policy"], "no-referrer");
}

#[tokio::test]
async fn refuses_files_outside_web_and_hidden_files() {
    for path in [
        "/.secret",
        "/%2esecret",
        "/.git/config",
        "/../Cargo.toml",
        "/%2e%2e/Cargo.toml",
        "/core/../../Cargo.toml",
        "/..%2fCargo.toml",
        "/..%5cCargo.toml",
        "/crates/server/src/lib.rs",
        "/nothing-here.js",
    ] {
        let (status, _, body) = send(app(false), get(path)).await;
        assert!(
            status == StatusCode::NOT_FOUND || status == StatusCode::BAD_REQUEST,
            "{path}: {status}"
        );
        assert!(!body.contains("hidden") && !body.contains("[workspace]"), "{path}");
    }
}

#[tokio::test]
async fn refuses_foreign_hosts_and_origins() {
    let request = Request::get("/").header("host", "evil.example:3210").body(Body::empty()).unwrap();
    assert_eq!(send(app(false), request).await.0, StatusCode::FORBIDDEN);
    let request = Request::get("/").body(Body::empty()).unwrap();
    assert_eq!(send(app(false), request).await.0, StatusCode::FORBIDDEN);

    let body = r#"{"moves":[],"level":1}"#;
    let no_origin = Request::post("/api/move")
        .header("host", HOST)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    assert_eq!(send(app(false), no_origin).await.0, StatusCode::FORBIDDEN);
    let foreign = Request::post("/api/move")
        .header("host", HOST)
        .header("origin", "https://evil.example")
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    assert_eq!(send(app(false), foreign).await.0, StatusCode::FORBIDDEN);
    let cross_site = Request::post("/api/move")
        .header("host", HOST)
        .header("origin", format!("http://{HOST}"))
        .header("sec-fetch-site", "cross-site")
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    assert_eq!(send(app(false), cross_site).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn bot_plays_a_legal_move() {
    let (status, headers, body) = send(app(false), post("/api/move", r#"{"moves":["e2e4"],"level":1}"#)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(headers["cache-control"], "no-store");
    let data: Value = serde_json::from_str(&body).unwrap();
    let reply = data["move"].as_str().unwrap();
    assert!(chess_core::Game::from_uci("startpos", &["e2e4", reply]).is_ok());

    // From a custom position: the only legal reply.
    let (status, _, body) = send(
        app(false),
        post("/api/move", r#"{"start":"7k/8/8/8/8/8/8/K5R1 b - - 0 1","moves":[],"level":2}"#),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["move"], "h8h7");
}

#[tokio::test]
async fn every_level_answers_with_a_legal_move() {
    let moves = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"];
    for level in 1..=5 {
        let body = format!(r#"{{"moves":["e2e4","e7e5","g1f3","b8c6","f1c4"],"level":{level}}}"#);
        let (status, _, reply) = send(app(false), post("/api/move", &body)).await;
        assert_eq!(status, StatusCode::OK, "level {level}: {reply}");
        let mv = serde_json::from_str::<Value>(&reply).unwrap()["move"].as_str().unwrap().to_string();
        let mut all: Vec<&str> = moves.to_vec();
        all.push(&mv);
        assert!(chess_core::Game::from_uci("startpos", &all).is_ok(), "level {level} played {mv}");
    }
}

#[tokio::test]
async fn rejects_bad_move_requests() {
    let cases = [
        (r#"{"moves":["e2e5"],"level":1}"#, StatusCode::UNPROCESSABLE_ENTITY),
        (r#"{"moves":["e2e4\nquit"],"level":1}"#, StatusCode::BAD_REQUEST),
        (r#"{"moves":[],"level":9}"#, StatusCode::BAD_REQUEST),
        (r#"{"moves":[],"level":0}"#, StatusCode::BAD_REQUEST),
        (r#"{"moves":[],"level":6}"#, StatusCode::BAD_REQUEST),
        (r#"{"moves":[],"level":1,"extra":true}"#, StatusCode::UNPROCESSABLE_ENTITY),
        (r#"{"start":"bad","moves":[],"level":1}"#, StatusCode::UNPROCESSABLE_ENTITY),
        (r#"{"moves":["f2f3","e7e5","g2g4","d8h4"],"level":1}"#, StatusCode::CONFLICT),
        (r#"not json"#, StatusCode::BAD_REQUEST),
    ];
    for (body, expected) in cases {
        assert_eq!(send(app(false), post("/api/move", body)).await.0, expected, "{body}");
    }
    let too_many = format!(r#"{{"moves":[{}],"level":1}}"#, vec!["\"g1f3\""; 1300].join(","));
    assert_eq!(send(app(false), post("/api/move", &too_many)).await.0, StatusCode::BAD_REQUEST);
    let huge = format!(r#"{{"moves":[],"level":1,"start":"{}"}}"#, "x".repeat(40_000));
    assert_eq!(send(app(false), post("/api/move", &huge)).await.0, StatusCode::PAYLOAD_TOO_LARGE);
    let mut plain = post("/api/move", r#"{"moves":[],"level":1}"#);
    plain.headers_mut().insert("content-type", "text/plain".parse().unwrap());
    assert_eq!(send(app(false), plain).await.0, StatusCode::UNSUPPORTED_MEDIA_TYPE);
}

#[tokio::test]
async fn analysis_reports_unavailable_without_stockfish() {
    let (_, _, body) = send(app(false), get("/api/ready")).await;
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["analysis"], false);
    let (status, _, _) = send(app(false), post("/api/analyse", r#"{"moves":[]}"#)).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn analysis_with_stockfish() {
    if analysis::locate(None).is_none() {
        eprintln!("Stockfish is not installed; skipping");
        return;
    }
    // After 1. f3 e5 2. g4 Black mates with Qh4.
    let (status, _, body) = send(app(true), post("/api/analyse", r#"{"moves":["f2f3","e7e5","g2g4"]}"#)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let data: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(data["mate"], -1, "{body}");
    assert_eq!(data["pv"][0], "d8h4");
    assert_eq!(data["lines"][0]["san"].as_str().unwrap(), "Qh4#");
    assert!(data["engine"].as_str().unwrap().starts_with("Stockfish"));
}
