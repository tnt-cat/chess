//! Starts the Chess server.
//!
//! Settings (environment variables):
//! - `CHESS_ADDR`          address to listen on, default `127.0.0.1:3210`
//! - `CHESS_WEB_DIR`       interface directory, default `web`
//! - `CHESS_PUBLIC_HOSTS`  extra accepted host names, comma separated (for a proxy or tunnel)
//! - `STOCKFISH_PATH`      absolute path to Stockfish; default: search PATH and /usr/games
//! - `CHESS_ANALYSIS_NODES` Stockfish nodes per position, default 200000
//! - `CHESS_LAB_DIR`       where Evolution Core and Sandbox keep their state, default `var/lab`;
//!                         `off` turns the lab off
//! - `CHESS_LAB_THREADS`   worker threads for lab games, default: CPU cores − 1, at most 4

use std::net::SocketAddr;
use std::path::PathBuf;

use std::sync::Arc;

use chess_evolution::lab::Lab;
use chess_server::{analysis, router, Config};

fn main() {
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
    let runtime = match runtime {
        Ok(r) => r,
        Err(e) => {
            eprintln!("cannot start runtime: {e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = runtime.block_on(serve()) {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

async fn serve() -> Result<(), String> {
    let env = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
    let addr: SocketAddr = env("CHESS_ADDR")
        .unwrap_or_else(|| "127.0.0.1:3210".into())
        .parse()
        .map_err(|_| "CHESS_ADDR must look like 127.0.0.1:3210".to_string())?;
    let web_dir = PathBuf::from(env("CHESS_WEB_DIR").unwrap_or_else(|| "web".into()));
    if !web_dir.join("index.html").is_file() {
        return Err(format!("{} has no index.html; run from the repository root", web_dir.display()));
    }
    if !web_dir.join("core/chess_core.wasm").is_file() {
        eprintln!("warning: web/core/chess_core.wasm is missing; run scripts/build.sh");
    }

    let port = addr.port();
    let mut allowed_hosts = vec![format!("127.0.0.1:{port}"), format!("localhost:{port}"), addr.to_string()];
    if let (Some(name), Some(domain)) = (env("CODESPACE_NAME"), env("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN")) {
        allowed_hosts.push(format!("{name}-{port}.{domain}"));
    }
    // Public hosts added below may read the lab but not start runs.
    let control_hosts = allowed_hosts.clone();
    if let Some(extra) = env("CHESS_PUBLIC_HOSTS") {
        allowed_hosts.extend(extra.split(',').map(|h| h.trim().to_string()).filter(|h| !h.is_empty()));
    }

    let stockfish = analysis::locate(env("STOCKFISH_PATH").map(PathBuf::from));
    let analysis_nodes = env("CHESS_ANALYSIS_NODES").and_then(|n| n.parse().ok()).unwrap_or(200_000u64).clamp(1_000, 5_000_000);
    match &stockfish {
        Some(path) => eprintln!("analysis: {}", path.display()),
        None => eprintln!("analysis: Stockfish not found, game review is disabled"),
    }

    let lab_dir = env("CHESS_LAB_DIR").unwrap_or_else(|| "var/lab".into());
    let lab: Option<Arc<Lab>> = if lab_dir == "off" {
        eprintln!("lab: off");
        None
    } else {
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        let threads = env("CHESS_LAB_THREADS").and_then(|n| n.parse().ok()).unwrap_or((cores.saturating_sub(1)).clamp(1, 4));
        match Lab::open(&PathBuf::from(&lab_dir), &web_dir.join("data/puzzles"), threads) {
            Ok(lab) => {
                eprintln!("lab: {lab_dir}, {threads} threads, {} puzzles for arenas", lab.puzzle_count());
                Some(lab)
            }
            Err(e) => {
                eprintln!("lab: cannot open {lab_dir}: {e}; Evolution Core and Sandbox are off");
                None
            }
        }
    };

    let app = router(Config { web_dir, allowed_hosts, stockfish, analysis_nodes, lab, control_hosts });
    let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| format!("cannot listen on {addr}: {e}"))?;
    eprintln!("Chess · http://{addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|e| e.to_string())
}
