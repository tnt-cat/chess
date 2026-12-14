//! Work handed to helpers: in the browser, other Web Workers with their own copy of the engine,
//! so a lab uses several processor cores. A job is one game or one puzzle with everything needed
//! to play it; the result is the same as playing it in the lab (fixed node limits, no clock).

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use chess_engine::eval::Evaluator;

use crate::genes::Genes;
use crate::play::{play_game, solve_puzzle, GameRecord};

/// Largest answer of a helper we accept (a game record of 600 plies is far smaller).
pub const MAX_RESULT_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Job {
    #[serde(rename_all = "camelCase")]
    Game { start: String, prelude: Vec<String>, white: Genes, black: Genes, nodes: u64, max_plies: usize },
    #[serde(rename_all = "camelCase")]
    Puzzle { fen: String, line: Vec<String>, genes: Genes, nodes: u64 },
}

impl Job {
    pub fn game(start: &str, prelude: &[String], white: &Evaluator, black: &Evaluator, nodes: u64, max_plies: usize) -> Job {
        Job::Game {
            start: start.into(),
            prelude: prelude.to_vec(),
            white: Genes::from_weights(white.weights()),
            black: Genes::from_weights(black.weights()),
            nodes,
            max_plies,
        }
    }

    pub fn puzzle(fen: &str, line: &[String], eval: &Evaluator, nodes: u64) -> Job {
        Job::Puzzle { fen: fen.into(), line: line.to_vec(), genes: Genes::from_weights(eval.weights()), nodes }
    }

    /// Same job → same key.
    pub fn key(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    /// Plays the job: a game record or `null` for a game, `true`/`false`/`null` for a puzzle.
    pub fn run(&self, stop: &AtomicBool) -> Value {
        match self {
            Job::Game { start, prelude, white, black, nodes, max_plies } => {
                let (w, b) = (Arc::new(Evaluator::new(white.weights())), Arc::new(Evaluator::new(black.weights())));
                serde_json::to_value(play_game(start, prelude, &w, &b, (*nodes).clamp(1, 1_000_000), (*max_plies).min(2000), stop)).unwrap_or(Value::Null)
            }
            Job::Puzzle { fen, line, genes, nodes } => {
                let e = Arc::new(Evaluator::new(genes.weights()));
                serde_json::to_value(solve_puzzle(fen, line, &e, (*nodes).clamp(1, 1_000_000), stop)).unwrap_or(Value::Null)
            }
        }
    }
}

/// Reads a helper's answer for `job`: None if it does not fit the job.
pub fn read_result(job: &Job, value: &Value) -> Option<Value> {
    if value.to_string().len() > MAX_RESULT_BYTES {
        return None;
    }
    let ok = match job {
        Job::Game { .. } => value.is_null() || serde_json::from_value::<GameRecord>(value.clone()).is_ok(),
        Job::Puzzle { .. } => value.is_null() || value.is_boolean(),
    };
    ok.then(|| value.clone())
}

/// The lab's side: jobs waiting for helpers, jobs being played, results not yet used.
#[derive(Default)]
pub struct Remote {
    /// 0: no helpers, the lab plays itself.
    pub helpers: usize,
    pub outbox: Vec<(String, Job)>,
    pub in_flight: HashMap<String, Job>,
    /// Result and the tick it was last needed in.
    pub results: HashMap<String, (Value, u64)>,
    pub tick: u64,
    /// While true, new jobs are asked ahead of their stage (idle helpers otherwise): their results are kept until
    /// used, not dropped after a few ticks.
    pub ahead: bool,
    /// Keys asked ahead and not answered yet.
    pub ahead_keys: std::collections::HashSet<String>,
}

/// Results kept before unused ones are dropped (a game record is a few kilobytes).
pub const MAX_RESULTS: usize = 512;
/// Results asked ahead kept at most (arena puzzles and games of one generation are far fewer).
pub const MAX_AHEAD: usize = 4096;
/// `seen` of a result asked ahead: kept until a lookup uses it.
const KEPT: u64 = u64::MAX;

pub enum Lookup {
    /// No helpers: play here.
    Local,
    /// Asked for (or already being played): try again in a later tick.
    Pending,
    Done(Value),
}

impl Remote {
    pub fn lookup(&mut self, job: impl FnOnce() -> Job) -> Lookup {
        if self.helpers == 0 {
            return Lookup::Local;
        }
        let job = job();
        let key = job.key();
        if let Some((value, seen)) = self.results.get_mut(&key) {
            // Looked at ahead again (not used yet): stays kept.
            if !self.ahead {
                *seen = self.tick;
            }
            return Lookup::Done(value.clone());
        }
        if !self.in_flight.contains_key(&key) && !self.outbox.iter().any(|(k, _)| *k == key) {
            if self.ahead {
                self.ahead_keys.insert(key.clone());
            }
            self.outbox.push((key, job));
        }
        Lookup::Pending
    }

    /// Results and jobs asked ahead, not used yet.
    pub fn ahead_count(&self) -> usize {
        self.ahead_keys.len() + self.results.values().filter(|(_, seen)| *seen == KEPT).count()
    }

    /// Jobs asked for but not answered yet.
    pub fn waiting(&self) -> usize {
        self.outbox.len() + self.in_flight.len()
    }

    /// Jobs for helpers; they stay in flight until answered.
    pub fn take(&mut self) -> Vec<(String, Job)> {
        let jobs = std::mem::take(&mut self.outbox);
        for (key, job) in &jobs {
            self.in_flight.insert(key.clone(), job.clone());
        }
        jobs
    }

    /// Answers of helpers; unknown keys and answers that do not fit the job are dropped.
    /// Returns the kinds taken ("game" or "task").
    pub fn answer(&mut self, results: Vec<(String, Value)>) -> Vec<&'static str> {
        let mut taken = Vec::new();
        for (key, value) in results {
            let Some(job) = self.in_flight.remove(&key) else { continue };
            let ahead = self.ahead_keys.remove(&key);
            if let Some(value) = read_result(&job, &value) {
                self.results.insert(key, (value, if ahead { KEPT } else { self.tick }));
                taken.push(match job {
                    Job::Game { .. } => "game",
                    Job::Puzzle { .. } => "task",
                });
            }
        }
        taken
    }

    /// End of a tick: when many results wait, those unused for a few ticks are dropped (their units finished or
    /// were replanned). Not sooner: a unit the lab did not reach in the last ticks still needs its result, and a
    /// dropped one is played again.
    pub fn end_tick(&mut self) {
        let tick = self.tick;
        if self.results.len() > MAX_RESULTS {
            self.results.retain(|_, (_, seen)| seen.saturating_add(3) >= tick);
        }
        self.tick += 1;
    }

    /// Pause or new settings: forget everything asked for.
    pub fn clear(&mut self) {
        self.outbox.clear();
        self.in_flight.clear();
        self.results.clear();
        self.ahead_keys.clear();
        self.ahead = false;
    }

    /// The stage the results were asked ahead for is over: unused ones are dropped.
    pub fn forget_ahead(&mut self) {
        self.results.retain(|_, (_, seen)| *seen != KEPT);
        self.ahead_keys.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    #[test]
    fn genes_survive_a_job_and_results_are_checked() {
        let mut rng = Rng::new(5);
        let mut genes = Genes::default();
        genes.mutate(&mut rng, 0.9);
        let e = Evaluator::new(genes.weights());
        let job = Job::game("startpos", &[], &e, &e, 300, 6);
        let Job::Game { white, .. } = &job else { panic!() };
        assert_eq!(*white, genes);
        let back: Job = serde_json::from_str(&job.key()).unwrap();
        assert_eq!(back, job);
        let value = job.run(&AtomicBool::new(false));
        let record: GameRecord = serde_json::from_value(value.clone()).unwrap();
        assert!(record.moves.len() <= 6);
        assert!(read_result(&job, &value).is_some());
        assert!(read_result(&job, &Value::Bool(true)).is_none());
        let puzzle = Job::puzzle("startpos", &["e2e4".into(), "e7e5".into()], &e, 300);
        assert!(read_result(&puzzle, &serde_json::json!({"moves": []})).is_none());
        assert!(serde_json::from_str::<Job>(r#"{"kind":"game","start":"startpos"}"#).is_err());
    }

    #[test]
    fn remote_keeps_jobs_in_flight_and_drops_old_results() {
        let e = Evaluator::new(Genes::default().weights());
        let job = || Job::game("startpos", &[], &e, &e, 300, 4);
        let mut r = Remote::default();
        assert!(matches!(r.lookup(job), Lookup::Local));
        r.helpers = 2;
        assert!(matches!(r.lookup(job), Lookup::Pending));
        assert!(matches!(r.lookup(job), Lookup::Pending));
        let jobs = r.take();
        assert_eq!(jobs.len(), 1, "asked twice, played once");
        assert!(matches!(r.lookup(job), Lookup::Pending));
        assert!(r.take().is_empty(), "in flight: not asked again");
        let key = jobs[0].0.clone();
        assert!(r.answer(vec![("nope".into(), Value::Null), (key.clone(), Value::Bool(true))]).is_empty(), "wrong shape is dropped");
        assert_eq!(r.waiting(), 0);
        r.lookup(job);
        let jobs = r.take();
        let value = jobs[0].1.run(&AtomicBool::new(false));
        assert_eq!(r.answer(vec![(key.clone(), value.clone())]), ["game"]);
        assert!(matches!(r.lookup(job), Lookup::Done(v) if v == value));
        for _ in 0..5 {
            r.end_tick();
        }
        assert!(matches!(r.lookup(job), Lookup::Done(_)), "a few results wait, used or not");
        crowd(&mut r);
        for _ in 0..5 {
            r.end_tick();
        }
        assert!(r.results.is_empty(), "many: the unused ones are dropped");
    }

    /// Fills the results past `MAX_RESULTS` (as if many units waited), so unused ones are dropped.
    fn crowd(r: &mut Remote) {
        for i in 0..=MAX_RESULTS {
            r.results.insert(format!("x{i}"), (Value::Null, r.tick));
        }
    }

    #[test]
    fn results_asked_ahead_wait_until_used_or_forgotten() {
        let e = Evaluator::new(Genes::default().weights());
        let a = || Job::puzzle("startpos", &["e2e4".into(), "e7e5".into()], &e, 200);
        let b = || Job::puzzle("startpos", &["d2d4".into(), "d7d5".into()], &e, 200);
        let mut r = Remote { helpers: 1, ..Remote::default() };
        r.ahead = true;
        r.lookup(a);
        r.lookup(b);
        r.ahead = false;
        assert_eq!(r.ahead_count(), 2);
        let jobs = r.take();
        let answers: Vec<_> = jobs.iter().map(|(k, j)| (k.clone(), j.run(&AtomicBool::new(false)))).collect();
        r.answer(answers);
        assert_eq!(r.ahead_count(), 2, "answered, not used yet");
        r.ahead = true;
        assert!(matches!(r.lookup(a), Lookup::Done(_)));
        r.ahead = false;
        assert_eq!(r.ahead_count(), 2, "looked at ahead again: still kept");
        crowd(&mut r);
        for _ in 0..10 {
            r.end_tick();
        }
        assert_eq!(r.results.len(), 2, "kept across ticks, even when many are dropped");
        assert!(matches!(r.lookup(a), Lookup::Done(_)));
        assert_eq!(r.ahead_count(), 1, "used: back to normal");
        crowd(&mut r);
        for _ in 0..5 {
            r.end_tick();
        }
        assert_eq!(r.results.len(), 1, "a used result is dropped like any other");
        r.forget_ahead();
        assert!(r.results.is_empty() && r.ahead_count() == 0, "the stage is over");
        // A job asked ahead and still in flight when its stage ends: its late answer is an ordinary result.
        r.ahead = true;
        r.lookup(a);
        r.ahead = false;
        let jobs = r.take();
        r.forget_ahead();
        r.answer(vec![(jobs[0].0.clone(), Value::Bool(true))]);
        assert_eq!(r.ahead_count(), 0);
        crowd(&mut r);
        for _ in 0..5 {
            r.end_tick();
        }
        assert!(r.results.is_empty());
    }
}
