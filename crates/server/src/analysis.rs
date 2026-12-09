//! Stockfish as the reference analyzer, run as a separate process.
//!
//! Only commands built here from validated positions reach the process:
//! positions are re-serialized by chess-core, never copied from requests.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;

use chess_core::Game;

const START_TIMEOUT: Duration = Duration::from_secs(10);
const LINE_LIMIT: usize = 16 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub multipv: u32,
    pub depth: u32,
    /// From the side to move's point of view, as Stockfish reports.
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    /// Win, draw, loss per mille for the side to move.
    pub wdl: Option<[u32; 3]>,
    pub pv: Vec<String>,
}

struct Process {
    _child: Child,
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    name: String,
}

impl Process {
    async fn start(path: &Path) -> Result<Process, String> {
        let mut child = Command::new(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env_clear()
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("cannot start analyzer: {e}"))?;
        let stdin = child.stdin.take().ok_or("no analyzer stdin")?;
        let stdout = child.stdout.take().ok_or("no analyzer stdout")?;
        let mut process = Process { _child: child, stdin, lines: BufReader::new(stdout).lines(), name: "Stockfish".into() };
        process.send("uci").await?;
        while let Some(line) = process.next_line().await? {
            if let Some(name) = line.strip_prefix("id name ") {
                process.name = name.chars().filter(|c| c.is_ascii_alphanumeric() || " ._-".contains(*c)).take(40).collect();
            }
            if line == "uciok" {
                break;
            }
        }
        for option in ["Threads value 1", "Hash value 32", "MultiPV value 2", "UCI_ShowWDL value true"] {
            process.send(&format!("setoption name {option}")).await?;
        }
        process.ready().await?;
        Ok(process)
    }

    async fn send(&mut self, command: &str) -> Result<(), String> {
        self.stdin.write_all(format!("{command}\n").as_bytes()).await.map_err(|_| "analyzer closed".to_string())?;
        self.stdin.flush().await.map_err(|_| "analyzer closed".to_string())
    }

    async fn next_line(&mut self) -> Result<Option<String>, String> {
        let line = self.lines.next_line().await.map_err(|_| "analyzer output unreadable".to_string())?;
        match line {
            Some(l) if l.len() > LINE_LIMIT => Err("analyzer line too long".into()),
            other => Ok(other),
        }
    }

    async fn ready(&mut self) -> Result<(), String> {
        self.send("isready").await?;
        while let Some(line) = self.next_line().await? {
            if line == "readyok" {
                return Ok(());
            }
        }
        Err("analyzer stopped".into())
    }

    async fn analyse(&mut self, position: &str, nodes: u64) -> Result<Vec<Line>, String> {
        self.send(position).await?;
        self.send(&format!("go nodes {nodes}")).await?;
        let mut lines: Vec<Line> = Vec::new();
        while let Some(text) = self.next_line().await? {
            if text.starts_with("bestmove") {
                lines.sort_by_key(|l| l.multipv);
                return Ok(lines);
            }
            if let Some(line) = parse_info(&text) {
                match lines.iter_mut().find(|l| l.multipv == line.multipv) {
                    Some(old) => *old = line,
                    None => lines.push(line),
                }
            }
        }
        Err("analyzer stopped".into())
    }
}

/// Parses a UCI `info` line with a final score and a principal variation.
pub fn parse_info(text: &str) -> Option<Line> {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    if tokens.first() != Some(&"info") || tokens.iter().any(|&t| t == "lowerbound" || t == "upperbound") {
        return None;
    }
    let after = |name: &str| tokens.iter().position(|&t| t == name).map(|i| i + 1);
    let number = |name: &str| after(name).and_then(|i| tokens.get(i)).and_then(|t| t.parse::<i64>().ok());
    let score_at = after("score")?;
    let kind = *tokens.get(score_at)?;
    let value: i32 = tokens.get(score_at + 1)?.parse().ok()?;
    let pv_at = after("pv")?;
    let pv: Vec<String> = tokens[pv_at..].iter().take(12).map(|t| t.to_string()).collect();
    if pv.is_empty() {
        return None;
    }
    let wdl = after("wdl").and_then(|i| {
        let v: Vec<u32> = tokens.get(i..i + 3)?.iter().filter_map(|t| t.parse().ok()).collect();
        (v.len() == 3).then(|| [v[0], v[1], v[2]])
    });
    Some(Line {
        multipv: number("multipv").unwrap_or(1).clamp(1, 16) as u32,
        depth: number("depth").unwrap_or(0).clamp(0, 999) as u32,
        cp: (kind == "cp").then_some(value),
        mate: (kind == "mate").then_some(value),
        wdl,
        pv,
    })
}

pub struct Analyzer {
    path: PathBuf,
    nodes: u64,
    process: Mutex<Option<Process>>,
}

pub struct Report {
    pub engine: String,
    pub nodes: u64,
    pub lines: Vec<Line>,
}

impl Analyzer {
    pub fn new(path: PathBuf, nodes: u64) -> Analyzer {
        Analyzer { path, nodes, process: Mutex::new(None) }
    }

    pub fn nodes(&self) -> u64 {
        self.nodes
    }

    /// Analyses the current position of `game`. Waits up to `wait` for the
    /// analyzer to be free. A failing or slow analyzer is restarted next time.
    pub async fn analyse(&self, game: &Game, wait: Duration, limit: Duration) -> Result<Report, AnalyzerError> {
        let mut guard = timeout(wait, self.process.lock()).await.map_err(|_| AnalyzerError::Busy)?;
        if guard.is_none() {
            let started = timeout(START_TIMEOUT, Process::start(&self.path)).await;
            *guard = Some(started.map_err(|_| AnalyzerError::Failed)?.map_err(|_| AnalyzerError::Failed)?);
        }
        let process = guard.as_mut().expect("started above");
        let moves: Vec<String> = game.moves().iter().map(|m| m.uci()).collect();
        let mut command = format!("position fen {}", game.start().to_fen());
        if !moves.is_empty() {
            command.push_str(" moves ");
            command.push_str(&moves.join(" "));
        }
        match timeout(limit, process.analyse(&command, self.nodes)).await {
            Ok(Ok(lines)) if !lines.is_empty() => Ok(Report { engine: process.name.clone(), nodes: self.nodes, lines }),
            _ => {
                *guard = None; // drops and kills the process
                Err(AnalyzerError::Failed)
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum AnalyzerError {
    Busy,
    Failed,
}

/// Finds Stockfish: `STOCKFISH_PATH` if given, otherwise `stockfish` on the PATH
/// or the Debian/Ubuntu package location.
pub fn locate(explicit: Option<PathBuf>) -> Option<PathBuf> {
    if let Some(path) = explicit {
        return path.is_absolute().then_some(path).filter(|p| p.is_file());
    }
    let mut candidates: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).filter(|p| p.is_absolute()).map(|p| p.join("stockfish")).collect())
        .unwrap_or_default();
    candidates.push(PathBuf::from("/usr/games/stockfish"));
    candidates.into_iter().find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_info_lines() {
        let line = parse_info("info depth 18 seldepth 25 multipv 2 score cp -34 wdl 120 700 180 nodes 1 nps 1 pv e7e5 g1f3").unwrap();
        assert_eq!(line.multipv, 2);
        assert_eq!(line.depth, 18);
        assert_eq!(line.cp, Some(-34));
        assert_eq!(line.mate, None);
        assert_eq!(line.wdl, Some([120, 700, 180]));
        assert_eq!(line.pv, ["e7e5", "g1f3"]);
        assert_eq!(parse_info("info depth 3 score mate -2 pv d8h4").unwrap().mate, Some(-2));
        assert!(parse_info("info depth 9 score cp 10 lowerbound pv e2e4").is_none());
        assert!(parse_info("info string hello").is_none());
        assert!(parse_info("info depth 9 score cp 10 nodes 5").is_none());
    }
}
