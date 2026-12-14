//! The laboratory: Evolution Core generations and Sandbox jobs, saved to disk.
//!
//! One generation (brief §7, Lite mode):
//! 1. composition: G1 = mutations of GENESIS-000; later ones = elite originals, skill specialists,
//!    recovered versions, experimental mutants and descendants (with or without teachers);
//! 2. main tournament (bracket.rs), node limits, fixed openings, tie-break pairs;
//! 3. skill arenas for every bot (arenas.rs), then internal Elo and titles;
//! 4. Recovery for every eliminated bot: a new version, a match against its original and a Swiss event.
//!
//! State is written to a store (store.rs: a folder on the server, memory + IndexedDB in the
//! browser): bots.json, G<n>.json, sandbox.json. Unfinished matches are replayed from the start after a restart; finished
//! ones are never replayed or counted twice. A run continues only when the owner presses
//! "continue" (no automatic CPU use after a restart).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use chess_engine::eval::Evaluator;

use crate::arenas::{self, Mode, Puzzle, SkillPlan};
use crate::bracket::{self, Next, Played};
use crate::clock;
use crate::elo;
use crate::genes::{Genes, GROUPS};
use crate::names::{base_word, clean_name, fresh_name, slug};
use crate::openings;
use crate::play::{play_game, solve_puzzle, GameRecord};
use crate::remote::{self, Lookup, Remote};
use crate::rng::Rng;
use crate::store::{DirStore, Store};
use crate::titles::{self, Award, SkillScore};

pub const GENESIS: &str = "genesis-000";
const SAVE_EVERY_MS: u64 = 2_000;
const MAX_SANDBOX_JOBS: usize = 100;
const MAX_SANDBOX_GAMES: usize = 3000;

pub fn now_iso() -> String {
    clock::iso(clock::now_ms())
}

// ---------------------------------------------------------------- data

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub id: String,
    pub name: String,
    /// Short number shown next to the name: "G1-12" (12th bot born in G1), "G1-12-R1" (its Recovery
    /// version), "SB-3" (Sandbox), "G0" (GENESIS-000). Never changes; old saves get one on open.
    #[serde(default)]
    pub code: String,
    /// genesis, descendant, mutant, recovered or sandbox. Originals keep their id between generations.
    pub kind: String,
    pub born: u32,
    pub parent: Option<String>,
    pub teachers: Vec<String>,
    pub mutations: Vec<String>,
    pub notes: Vec<String>,
    pub genes: Genes,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub size: usize,
    /// Nodes per move in every official game and task.
    pub nodes: u64,
    /// Losses that knock a bot out: 3 (UB, LB1, LB2) or 4 (with LB3).
    pub lives: u32,
    pub arena_tasks: usize,
    pub arena_games: usize,
    pub tiebreak_pairs: u32,
    pub recovery_rounds: u32,
    pub max_plies: usize,
    pub arena_plies: usize,
    /// Pairs of games in a match (each pair: both colours from one opening). 2 pairs = 4 games.
    /// Saves made before this setting played one pair.
    #[serde(default = "one_pair")]
    pub match_pairs: u32,
    /// Recovered versions admitted to the Recovery Swiss event: the best by their match against the
    /// original. Every eliminated bot still gets its new version and that match (brief §11:
    /// minimal budget for all, more for the promising ones).
    #[serde(default = "swiss_max")]
    pub recovery_swiss_max: usize,
}

fn one_pair() -> u32 {
    1
}

fn swiss_max() -> usize {
    16
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            size: 16,
            nodes: 5_000,
            lives: 3,
            arena_tasks: 30,
            arena_games: 10,
            tiebreak_pairs: 2,
            recovery_rounds: 3,
            max_plies: 240,
            arena_plies: 120,
            match_pairs: 2,
            recovery_swiss_max: 16,
        }
    }
}

impl Settings {
    /// Owner-provided settings, limited to safe ranges.
    pub fn clamped(mut self) -> Settings {
        self.size = self.size.clamp(4, 64);
        self.nodes = self.nodes.clamp(500, 100_000);
        self.lives = self.lives.clamp(3, 4);
        self.arena_tasks = self.arena_tasks.clamp(4, 100);
        self.arena_games = self.arena_games.clamp(2, 40);
        self.tiebreak_pairs = self.tiebreak_pairs.min(5);
        self.recovery_rounds = self.recovery_rounds.clamp(1, 9);
        self.max_plies = self.max_plies.clamp(60, 600);
        self.arena_plies = self.arena_plies.clamp(20, 300);
        self.match_pairs = self.match_pairs.clamp(1, 5);
        self.recovery_swiss_max = self.recovery_swiss_max.clamp(2, 64);
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameEntry {
    pub id: String,
    pub white: String,
    pub black: String,
    /// What the game was: "M3 · партия 1", "attack · задача abc12"…
    pub context: String,
    #[serde(flatten)]
    pub record: GameRecord,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchEntry {
    pub id: String,
    pub round: u32,
    pub bracket: String,
    pub a: String,
    pub b: String,
    /// planned or finished.
    pub status: String,
    pub games: Vec<String>,
    pub points: [f64; 2],
    pub winner: Option<String>,
    /// games, tiebreak or seed (the administrative rule: the higher seed goes through).
    pub decided_by: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArenaEntry {
    pub bot: String,
    pub skill: String,
    pub item: usize,
    pub points: f64,
    pub game: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillResult {
    pub code: String,
    pub score: f64,
    pub interval: [f64; 2],
    pub n: usize,
    pub points: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EloEntry {
    pub value: f64,
    pub interval: [f64; 2],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEntry {
    pub original: String,
    pub recovered: String,
    pub diagnosis: String,
    /// Points of the new version in its match against the original (None until played).
    pub vs_original: Option<f64>,
    pub games: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Generation {
    pub number: u32,
    pub id: String,
    pub mode: String,
    /// running, paused or finished.
    pub status: String,
    /// tournament, arenas, recovery or done.
    pub stage: String,
    pub seed: u64,
    pub settings: Settings,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub participants: Vec<String>,
    pub roles: BTreeMap<String, String>,
    pub matches: Vec<MatchEntry>,
    pub champion: Option<String>,
    pub arena_plan: Vec<SkillPlan>,
    pub arena: Vec<ArenaEntry>,
    pub skills: BTreeMap<String, Vec<SkillResult>>,
    pub elo: BTreeMap<String, EloEntry>,
    pub titles: Vec<Award>,
    pub title_notes: Vec<String>,
    pub recovery: Vec<RecoveryEntry>,
    /// Swiss event of the recovered versions (bracket "REC").
    pub swiss: Vec<MatchEntry>,
    pub games: Vec<GameEntry>,
    pub log: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobPair {
    pub a: String,
    pub b: String,
    pub points: [f64; 2],
    pub games: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    /// match or tournament.
    pub kind: String,
    /// queued, running, finished or stopped.
    pub status: String,
    pub bots: Vec<String>,
    pub games_per_pair: u32,
    pub nodes: u64,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub pairs: Vec<JobPair>,
    /// Copied from the Sandbox setting when the job was created. Sandbox games never count
    /// for Evolution Core; with the switch on they may only be offered to the (future) data check.
    pub training_allowed: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sandbox {
    pub training_allowed: bool,
    pub jobs: Vec<Job>,
    pub games: Vec<GameEntry>,
    pub next_job: u64,
    pub next_game: u64,
}

#[derive(Default)]
struct State {
    bots: BTreeMap<String, Bot>,
    generations: Vec<Generation>,
    sandbox: Sandbox,
}

// ---------------------------------------------------------------- the lab

pub struct Lab {
    store: Arc<dyn Store>,
    puzzles: Vec<Puzzle>,
    threads: usize,
    /// No threads: work runs only inside `tick` calls, a few units at a time (the browser).
    inline: bool,
    /// Units `tick` may still run before it yields.
    budget: AtomicUsize,
    /// The last run stopped because the budget ran out (not a pause).
    yielded: AtomicBool,
    state: Mutex<State>,
    stop: AtomicBool,
    running: AtomicBool,
    sandbox_stop: AtomicBool,
    sandbox_running: AtomicBool,
    last_save: AtomicU64,
    /// Generations still to start after the current one finishes (Evolution Control: «N подряд»).
    more: AtomicU32,
    /// Browser: games and puzzles handed to helper workers (other processor cores).
    remote: Mutex<Remote>,
    /// Units finished since the last `take_done`, by kind: match, arena, sandbox (device statistics).
    done: Mutex<BTreeMap<&'static str, u64>>,
}

#[derive(Debug)]
pub struct LabError(pub String);

impl std::fmt::Display for LabError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn err<T>(text: impl Into<String>) -> Result<T, LabError> {
    Err(LabError(text.into()))
}


/// One arena puzzle or game of one participant.
#[derive(Clone)]
struct ArenaUnit {
    bot: String,
    skill: String,
    mode: Mode,
    item: usize,
    puzzle: Puzzle,
}

impl Lab {
    /// Opens (or creates) the lab in `dir`, with puzzles from `puzzles_dir` for the arenas.
    pub fn open(dir: &Path, puzzles_dir: &Path, threads: usize) -> std::io::Result<Arc<Lab>> {
        let store = Arc::new(DirStore::new(dir)?);
        Lab::open_with(store, arenas::load_puzzles(puzzles_dir), threads)
    }

    /// Opens the lab on any store. `threads == 0`: no threads, work runs in `tick` (browser).
    pub fn open_with(store: Arc<dyn Store>, puzzles: Vec<Puzzle>, threads: usize) -> std::io::Result<Arc<Lab>> {
        let mut state = State::default();
        if let Some(text) = store.read("bots.json") {
            state.bots = serde_json::from_str(&text).map_err(std::io::Error::other)?;
        }
        for n in 1.. {
            let Some(text) = store.read(&format!("G{n}.json")) else { break };
            let mut g: Generation = serde_json::from_str(&text).map_err(std::io::Error::other)?;
            if g.status == "running" {
                g.status = "paused".into();
                g.log.push(format!("{} сервер перезапущен, поколение на паузе", now_iso()));
            }
            state.generations.push(g);
        }
        if let Some(text) = store.read("sandbox.json") {
            state.sandbox = serde_json::from_str(&text).map_err(std::io::Error::other)?;
            for job in &mut state.sandbox.jobs {
                if job.status == "running" {
                    job.status = "queued".into();
                    job.pairs.clear();
                }
            }
        }
        state.bots.entry(GENESIS.into()).or_insert_with(|| Bot {
            id: GENESIS.into(),
            name: "GENESIS-000".into(),
            code: "G0".into(),
            kind: "genesis".into(),
            born: 0,
            parent: None,
            teachers: Vec::new(),
            mutations: Vec::new(),
            notes: Vec::new(),
            genes: Genes::default(),
            created_at: now_iso(),
        });
        // Older saves: explanations that are no longer shown.
        for b in state.bots.values_mut() {
            if b.kind == "genesis" || b.kind == "sandbox" {
                b.notes.clear();
            }
            b.mutations.retain(|m| !m.starts_with("дообучение генов пока"));
        }
        // Saves made before bot numbers: number the bots in the order they were made.
        let mut unnumbered: Vec<Bot> = state.bots.values().filter(|b| b.code.is_empty()).cloned().collect();
        unnumbered.sort_by(|a, b| (a.born, &a.created_at, &a.id).cmp(&(b.born, &b.created_at, &b.id)));
        for b in unnumbered {
            let code = code_for(&state.bots, &b.kind, b.born, b.parent.as_deref());
            state.bots.get_mut(&b.id).unwrap().code = code;
        }
        let lab = Arc::new(Lab {
            store,
            puzzles,
            threads: threads.clamp(1, 16),
            inline: threads == 0,
            remote: Mutex::new(Remote::default()),
            done: Mutex::new(BTreeMap::new()),
            budget: AtomicUsize::new(usize::MAX),
            yielded: AtomicBool::new(false),
            state: Mutex::new(state),
            stop: AtomicBool::new(false),
            running: AtomicBool::new(false),
            sandbox_stop: AtomicBool::new(false),
            sandbox_running: AtomicBool::new(false),
            last_save: AtomicU64::new(clock::now_ms()),
            more: AtomicU32::new(0),
        });
        lab.save_all(&lab.lock());
        if lab.lock().sandbox.jobs.iter().any(|j| j.status == "queued") {
            lab.clone().spawn_sandbox();
        }
        Ok(lab)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn put(&self, name: &str, value: &impl Serialize) {
        if let Ok(text) = serde_json::to_string(value) {
            self.store.write(name, &text);
        }
    }

    fn save_all(&self, s: &State) {
        self.put("bots.json", &s.bots);
        for g in &s.generations {
            self.put(&format!("G{}.json", g.number), g);
        }
        self.put("sandbox.json", &s.sandbox);
    }

    fn save_generation(&self, s: &State, force: bool) {
        let now = clock::now_ms();
        if !force && now.saturating_sub(self.last_save.load(Ordering::SeqCst)) < SAVE_EVERY_MS {
            return;
        }
        self.last_save.store(now, Ordering::SeqCst);
        self.put("bots.json", &s.bots);
        if let Some(g) = s.generations.last() {
            self.put(&format!("G{}.json", g.number), g);
        }
    }

    fn save_sandbox(&self, s: &State) {
        self.put("bots.json", &s.bots);
        self.put("sandbox.json", &s.sandbox);
    }

    pub fn puzzle_count(&self) -> usize {
        self.puzzles.len()
    }

    // ------------------------------------------------------------ control

    /// Starts the next generation (or continues a paused one).
    pub fn start(self: &Arc<Self>, settings: Option<Settings>) -> Result<String, LabError> {
        if self.running.load(Ordering::SeqCst) {
            return err("поколение уже идёт");
        }
        let id = {
            let mut s = self.lock();
            match s.generations.last() {
                Some(g) if g.status != "finished" => {
                    let id = g.id.clone();
                    let g = s.generations.last_mut().unwrap();
                    g.status = "running".into();
                    g.log.push(format!("{} продолжено", now_iso()));
                    id
                }
                _ => {
                    let settings = settings.unwrap_or_default().clamped();
                    let g = self.compose(&mut s, settings);
                    let id = g.id.clone();
                    s.generations.push(g);
                    id
                }
            }
        };
        self.save_generation(&self.lock(), true);
        self.stop.store(false, Ordering::SeqCst);
        self.running.store(true, Ordering::SeqCst);
        if self.inline {
            return Ok(id);
        }
        let lab = self.clone();
        std::thread::Builder::new()
            .name("evolution".into())
            .spawn(move || {
                lab.run();
                lab.running.store(false, Ordering::SeqCst);
            })
            .map_err(|e| LabError(e.to_string()))?;
        Ok(id)
    }

    /// Asks the running generation to pause after the current games (they are replayed later).
    /// A planned series of generations is cancelled.
    pub fn pause(&self) {
        self.more.store(0, Ordering::SeqCst);
        self.stop.store(true, Ordering::SeqCst);
        self.remote().clear();
    }

    fn remote(&self) -> MutexGuard<'_, Remote> {
        self.remote.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Browser: `n` helper workers play the games (0 or 1: the lab plays itself, one unit per tick).
    /// A change forgets the games handed out (the page starts new helpers).
    pub fn set_helpers(&self, n: usize) {
        let mut r = self.remote();
        let n = if self.inline && n > 1 { n.min(32) } else { 0 };
        if r.helpers != n {
            r.clear();
            r.helpers = n;
        }
    }

    fn count(&self, kind: &'static str) {
        *self.done.lock().unwrap_or_else(|e| e.into_inner()).entry(kind).or_default() += 1;
    }

    /// Jobs for the helpers (each stays in flight until answered).
    pub fn take_jobs(&self) -> Vec<(String, remote::Job)> {
        self.remote().take()
    }

    /// Helpers' answers; returns how many were taken.
    pub fn answer_jobs(&self, results: Vec<(String, Value)>) -> usize {
        let kinds = self.remote().answer(results);
        for kind in &kinds {
            self.count(kind);
        }
        kinds.len()
    }

    /// Finished since the last call, by kind: game, task (arena puzzle), match, arena, sandbox.
    pub fn take_done(&self) -> BTreeMap<&'static str, u64> {
        std::mem::take(&mut *self.done.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// One game: played here, or by a helper (None while it is being played, as when stopped).
    #[allow(clippy::too_many_arguments)]
    fn play(&self, start: &str, prelude: &[String], white: &Arc<Evaluator>, black: &Arc<Evaluator>, nodes: u64, max_plies: usize, stop: &AtomicBool) -> Option<GameRecord> {
        let lookup = self.remote().lookup(|| remote::Job::game(start, prelude, white, black, nodes, max_plies));
        match lookup {
            Lookup::Local => {
                let record = play_game(start, prelude, white, black, nodes, max_plies, stop);
                if record.is_some() {
                    self.count("game");
                }
                record
            }
            Lookup::Pending => None,
            Lookup::Done(v) => serde_json::from_value(v).ok().flatten(),
        }
    }

    fn puzzle(&self, fen: &str, line: &[String], eval: &Arc<Evaluator>, nodes: u64, stop: &AtomicBool) -> Option<bool> {
        let lookup = self.remote().lookup(|| remote::Job::puzzle(fen, line, eval, nodes));
        match lookup {
            Lookup::Local => {
                let solved = solve_puzzle(fen, line, eval, nodes, stop);
                if solved.is_some() {
                    self.count("task");
                }
                solved
            }
            Lookup::Pending => None,
            Lookup::Done(v) => v.as_bool(),
        }
    }

    /// A game is with a helper: go on asking for the other independent games of the unit.
    fn waiting_for_helpers(&self, stop: &AtomicBool) -> bool {
        !stop.load(Ordering::SeqCst) && self.remote().waiting() > 0
    }

    /// Starts (or continues) and then runs `count` − 1 more generations with the same settings,
    /// one after another, until a pause. `count` is 1–20.
    pub fn start_series(self: &Arc<Self>, settings: Option<Settings>, count: u32) -> Result<String, LabError> {
        let id = self.start(settings)?;
        self.more.store(count.clamp(1, 20) - 1, Ordering::SeqCst);
        Ok(id)
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn sandbox_is_running(&self) -> bool {
        self.sandbox_running.load(Ordering::SeqCst)
    }

    /// Inline mode (browser): runs up to `units` units of work (a match, an arena task or game,
    /// a Sandbox pair) of the generation, or else of the Sandbox queue. True while work remains.
    pub fn tick(self: &Arc<Self>, units: usize) -> bool {
        if !self.inline {
            return self.is_running() || self.sandbox_is_running();
        }
        self.budget.store(units.max(1), Ordering::SeqCst);
        self.yielded.store(false, Ordering::SeqCst);
        if self.is_running() {
            self.run();
            if !self.yielded.load(Ordering::SeqCst) {
                self.running.store(false, Ordering::SeqCst);
            } else if self.lock().generations.last().is_some_and(|g| g.stage == "tournament" && g.status != "finished") {
                self.arenas_ahead();
            }
        } else if self.sandbox_is_running() {
            self.run_sandbox();
            if !self.yielded.load(Ordering::SeqCst) {
                self.sandbox_running.store(false, Ordering::SeqCst);
            }
        }
        self.remote().end_tick();
        self.is_running() || self.sandbox_is_running()
    }

    /// Stopped by a pause or by the end of a tick's budget.
    fn halted(&self, stop: &AtomicBool) -> bool {
        stop.load(Ordering::SeqCst) || self.yielded.load(Ordering::SeqCst)
    }

    /// Waits until the generation thread stops (tests).
    pub fn wait(&self) {
        while self.is_running() || self.sandbox_running.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    // ------------------------------------------------------------ composition

    fn new_bot(s: &mut State, rng: &mut Rng, kind: &str, born: u32, parent: &str, genes: Genes) -> String {
        let taken: HashSet<String> = s.bots.keys().cloned().collect();
        let words: HashSet<&str> = s.bots.values().filter_map(|b| base_word(&b.name)).collect();
        let name = fresh_name(&taken, &words, |n| rng.below(n));
        let id = slug(&name);
        let code = code_for(&s.bots, kind, born, Some(parent));
        s.bots.insert(
            id.clone(),
            Bot {
                id: id.clone(),
                name,
                code,
                kind: kind.into(),
                born,
                parent: Some(parent.into()),
                teachers: Vec::new(),
                mutations: Vec::new(),
                notes: Vec::new(),
                genes,
                created_at: now_iso(),
            },
        );
        id
    }

    fn compose(&self, s: &mut State, settings: Settings) -> Generation {
        let number = s.generations.len() as u32 + 1;
        let seed = clock::now_ms().wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ u64::from(number);
        let mut rng = Rng::new(seed);
        let mut roles = BTreeMap::new();
        let mut participants: Vec<String> = Vec::new();
        let size = settings.size;
        let mut seeding: HashMap<String, f64> = HashMap::new();
        match s.generations.last().cloned() {
            None => {
                // G1: independent mutations of the shared base; no assigned specialisations.
                let genesis = s.bots[GENESIS].genes;
                for _ in 0..size {
                    let mut genes = genesis;
                    let notes = genes.mutate(&mut rng, 0.35);
                    let id = Lab::new_bot(s, &mut rng, "descendant", number, GENESIS, genes);
                    s.bots.get_mut(&id).unwrap().mutations = notes;
                    roles.insert(id.clone(), "descendant".into());
                    participants.push(id);
                }
                rng.shuffle(&mut participants);
            }
            Some(prev) => {
                let places = final_places(&prev);
                let elo_of = |id: &str| prev.elo.get(id).map(|e| e.value).unwrap_or(1500.0);
                let quota = |share: f64| ((size as f64 * share).round() as usize).max(1);
                let (elite_n, special_n, rec_n, exp_n) = (quota(0.15), quota(0.15), quota(0.05), quota(0.10));
                let add = |id: &str, role: &str, participants: &mut Vec<String>, roles: &mut BTreeMap<String, String>| {
                    if participants.len() < size && !participants.iter().any(|p| p == id) {
                        participants.push(id.to_string());
                        roles.insert(id.to_string(), role.to_string());
                    }
                };
                for id in places.iter().take(elite_n) {
                    add(id, "original", &mut participants, &mut roles);
                }
                let mut specialists: Vec<&Award> = prev.titles.iter().filter(|a| titles::SINGLE.iter().any(|(_, t)| *t == a.code)).collect();
                specialists.sort_by_key(|a| a.place);
                let before = participants.len();
                for a in specialists {
                    if participants.len() - before >= special_n {
                        break;
                    }
                    add(&a.bot, "specialist", &mut participants, &mut roles);
                }
                let mut recovered: Vec<&RecoveryEntry> = prev.recovery.iter().collect();
                let swiss_points = |id: &str| -> f64 {
                    prev.swiss.iter().filter(|m| m.status == "finished").map(|m| if m.a == id { m.points[0] } else if m.b == id { m.points[1] } else { 0.0 }).sum()
                };
                recovered.sort_by(|a, b| {
                    swiss_points(&b.recovered)
                        .partial_cmp(&swiss_points(&a.recovered))
                        .unwrap()
                        .then(b.vs_original.unwrap_or(0.0).partial_cmp(&a.vs_original.unwrap_or(0.0)).unwrap())
                });
                for r in recovered.iter().take(rec_n) {
                    add(&r.recovered, "recovered", &mut participants, &mut roles);
                    seeding.insert(r.recovered.clone(), elo_of(&r.original));
                }
                let top: Vec<String> = places.iter().take((places.len() / 2).max(2)).cloned().collect();
                let champions: Vec<String> =
                    prev.titles.iter().filter(|a| a.place == 1 && titles::SINGLE.iter().any(|(_, t)| *t == a.code)).map(|a| a.bot.clone()).collect();
                for _ in 0..exp_n {
                    if participants.len() >= size {
                        break;
                    }
                    let parent = top[rng.below(top.len())].clone();
                    let mut genes = s.bots[&parent].genes;
                    let notes = genes.mutate(&mut rng, 0.9);
                    let id = Lab::new_bot(s, &mut rng, "mutant", number, &parent, genes);
                    s.bots.get_mut(&id).unwrap().mutations = notes;
                    seeding.insert(id.clone(), elo_of(&parent) - 1.0);
                    add(&id, "mutant", &mut participants, &mut roles);
                }
                let mut i = 0;
                while participants.len() < size {
                    let parent = top[i % top.len()].clone();
                    let mut genes = s.bots[&parent].genes;
                    let mut teachers = Vec::new();
                    let mut notes = Vec::new();
                    // Every other descendant learns from one or two skill champions (different
                    // combinations); the others stay without teachers as a control.
                    let others: Vec<&String> = champions.iter().filter(|c| **c != parent).collect();
                    if i % 2 == 0 && !others.is_empty() {
                        let count = 1 + (i / 2) % 2;
                        for k in 0..count.min(others.len()) {
                            let teacher = others[(i / 2 + k) % others.len()].clone();
                            if teachers.contains(&teacher) {
                                continue;
                            }
                            let group = GROUPS[rng.below(GROUPS.len())];
                            genes.take_group(&s.bots[&teacher].genes, group);
                            notes.push(format!("группа генов «{group}» от учителя {}", s.bots[&teacher].name));
                            teachers.push(teacher);
                        }
                    }
                    notes.extend(genes.mutate(&mut rng, 0.3));
                    let id = Lab::new_bot(s, &mut rng, "descendant", number, &parent, genes);
                    let bot = s.bots.get_mut(&id).unwrap();
                    bot.mutations = notes;
                    bot.teachers = teachers;
                    seeding.insert(id.clone(), elo_of(&parent) - 1.0);
                    add(&id, "descendant", &mut participants, &mut roles);
                    i += 1;
                }
                participants.sort_by(|a, b| {
                    let ea = seeding.get(a).copied().unwrap_or_else(|| elo_of(a));
                    let eb = seeding.get(b).copied().unwrap_or_else(|| elo_of(b));
                    eb.partial_cmp(&ea).unwrap().then(a.cmp(b))
                });
            }
        }
        let arena_plan = arenas::plan(&self.puzzles, seed, settings.arena_tasks, settings.arena_games);
        Generation {
            number,
            id: format!("G{number}"),
            mode: "lite".into(),
            status: "running".into(),
            stage: "tournament".into(),
            seed,
            settings,
            started_at: now_iso(),
            finished_at: None,
            participants,
            roles,
            matches: Vec::new(),
            champion: None,
            arena_plan,
            arena: Vec::new(),
            skills: BTreeMap::new(),
            elo: BTreeMap::new(),
            titles: Vec::new(),
            title_notes: Vec::new(),
            recovery: Vec::new(),
            swiss: Vec::new(),
            games: Vec::new(),
            log: vec![format!("{} поколение создано", now_iso())],
        }
    }

    // ------------------------------------------------------------ the generation run

    fn evaluators(&self, ids: &[String]) -> HashMap<String, Arc<Evaluator>> {
        let s = self.lock();
        let mut map: HashMap<String, Arc<Evaluator>> = ids
            .iter()
            .filter_map(|id| s.bots.get(id).map(|b| (id.clone(), Arc::new(Evaluator::new(b.genes.weights())))))
            .collect();
        map.insert(GENESIS.into(), Arc::new(Evaluator::new(s.bots[GENESIS].genes.weights())));
        map
    }

    /// Runs `units` on worker threads; `record` gets each finished one. Returns false if stopped.
    /// `kind` counts finished units for the device statistics. With helpers (browser), a tick goes
    /// through the units, finishes those whose games are played and asks for the next games of
    /// the others; it yields when enough games are asked for.
    fn parallel<T: Sync, R: Send>(&self, kind: &'static str, units: &[T], stop: &AtomicBool, work: impl Fn(&T) -> Option<R> + Sync, record: impl Fn(&T, R) + Sync) -> bool {
        let record = |unit: &T, result: R| {
            record(unit, result);
            self.count(kind);
        };
        if self.inline {
            let helpers = self.remote().helpers;
            for unit in units {
                if stop.load(Ordering::SeqCst) {
                    return false;
                }
                if helpers > 0 {
                    // Enough asked for to keep every helper busy, and some in reserve.
                    if self.remote().waiting() >= helpers * 3 {
                        self.yielded.store(true, Ordering::SeqCst);
                        return false;
                    }
                } else {
                    if self.budget.load(Ordering::SeqCst) == 0 {
                        self.yielded.store(true, Ordering::SeqCst);
                        return false;
                    }
                    self.budget.fetch_sub(1, Ordering::SeqCst);
                }
                if let Some(result) = work(unit) {
                    record(unit, result);
                }
            }
            if helpers > 0 && self.remote().waiting() > 0 {
                self.yielded.store(true, Ordering::SeqCst);
                return false;
            }
            return !stop.load(Ordering::SeqCst);
        }
        let next = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..self.threads.min(units.len()).max(1) {
                scope.spawn(|| loop {
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    let Some(unit) = units.get(i) else { break };
                    if let Some(result) = work(unit) {
                        record(unit, result);
                    }
                });
            }
        });
        !stop.load(Ordering::SeqCst)
    }

    fn run(self: &Arc<Self>) {
        loop {
            if self.yielded.load(Ordering::SeqCst) {
                return;
            }
            if self.stop.load(Ordering::SeqCst) {
                let mut s = self.lock();
                if let Some(g) = s.generations.last_mut() {
                    g.status = "paused".into();
                    g.log.push(format!("{} пауза", now_iso()));
                }
                self.save_generation(&s, true);
                return;
            }
            let (stage, done) = {
                let s = self.lock();
                let g = s.generations.last().unwrap();
                (g.stage.clone(), g.status == "finished")
            };
            if done {
                return;
            }
            match stage.as_str() {
                "tournament" => self.tournament_step(),
                "arenas" => self.arenas_step(),
                "recovery" => self.recovery_step(),
                _ => {
                    let mut s = self.lock();
                    let g = s.generations.last_mut().unwrap();
                    g.status = "finished".into();
                    g.finished_at = Some(now_iso());
                    g.log.push(format!("{} поколение завершено", now_iso()));
                    self.save_generation(&s, true);
                    let more = self.more.load(Ordering::SeqCst);
                    if more == 0 {
                        return;
                    }
                    self.more.store(more - 1, Ordering::SeqCst);
                    let settings = s.generations.last().unwrap().settings.clone();
                    let next = self.compose(&mut s, settings);
                    s.generations.push(next);
                    self.save_generation(&s, true);
                }
            }
        }
    }

    /// Plays a match: `match_pairs` pairs of games (both colours, a new opening for each pair), then
    /// tie-break pairs while the score is level; the seed rule last.
    #[allow(clippy::too_many_arguments)]
    fn play_match(
        &self,
        prefix: &str,
        m: &MatchEntry,
        seed_order: &[String],
        evals: &HashMap<String, Arc<Evaluator>>,
        settings: &Settings,
        opening_seed: u64,
        stop: &AtomicBool,
    ) -> Option<(Vec<GameEntry>, [f64; 2], String, String)> {
        let mut games = Vec::new();
        let mut points = [0.0; 2];
        let first = (Rng::derive(opening_seed, m.id.bytes().fold(0u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64))) % openings::OPENINGS.len() as u64) as usize;
        let pairs = settings.match_pairs.max(1) as usize;
        // With helpers the main games are asked for together; tie-breaks need their score.
        let mut pending = false;
        for pair in 0..pairs + settings.tiebreak_pairs as usize {
            if pair >= pairs && pending {
                return None;
            }
            if pair >= pairs && points[0] != points[1] {
                break;
            }
            let opening = openings::moves(first + pair);
            for (white, black) in [(&m.a, &m.b), (&m.b, &m.a)] {
                let Some(record) = self.play("startpos", &opening, &evals[white], &evals[black], settings.nodes, settings.max_plies, stop) else {
                    if self.waiting_for_helpers(stop) {
                        pending = true;
                        continue;
                    }
                    return None;
                };
                let w = record.white_points();
                if white == &m.a {
                    points[0] += w;
                    points[1] += 1.0 - w;
                } else {
                    points[1] += w;
                    points[0] += 1.0 - w;
                }
                games.push(GameEntry {
                    id: String::new(),
                    white: white.clone(),
                    black: black.clone(),
                    context: format!("{prefix}{} · {}", m.id, openings::OPENINGS[(first + pair) % openings::OPENINGS.len()].0),
                    record,
                });
            }
        }
        if pending {
            return None;
        }
        let (winner, decided_by) = if points[0] != points[1] {
            (if points[0] > points[1] { m.a.clone() } else { m.b.clone() }, if games.len() > 2 * pairs { "tiebreak" } else { "games" })
        } else {
            let rank = |id: &String| seed_order.iter().position(|p| p == id).unwrap_or(usize::MAX);
            (if rank(&m.a) <= rank(&m.b) { m.a.clone() } else { m.b.clone() }, "seed")
        };
        Some((games, points, winner, decided_by.into()))
    }

    fn store_games(g: &mut Generation, games: Vec<GameEntry>) -> Vec<String> {
        let mut ids = Vec::new();
        for mut game in games {
            game.id = format!("{}-g{}", g.id, g.games.len() + 1);
            ids.push(game.id.clone());
            g.games.push(game);
        }
        ids
    }

    fn tournament_step(self: &Arc<Self>) {
        let (planned, participants, settings, seed) = {
            let mut s = self.lock();
            let g = s.generations.last_mut().unwrap();
            if !g.matches.iter().any(|m| m.status == "planned") {
                let finished: Vec<Played> = g
                    .matches
                    .iter()
                    .map(|m| Played { a: m.a.clone(), b: m.b.clone(), winner: m.winner.clone().unwrap_or_default(), round: m.round })
                    .collect();
                match bracket::next(&g.participants, &finished, g.settings.lives) {
                    Next::Champion(c) => {
                        g.champion = Some(c);
                        g.stage = "arenas".into();
                        g.log.push(format!("{} главный турнир окончен", now_iso()));
                        self.save_generation(&s, true);
                        return;
                    }
                    Next::Round { round, pairings } => {
                        for p in pairings {
                            let id = format!("M{}", g.matches.len() + 1);
                            g.matches.push(MatchEntry {
                                id,
                                round,
                                bracket: p.bracket,
                                a: p.a,
                                b: p.b,
                                status: "planned".into(),
                                games: Vec::new(),
                                points: [0.0; 2],
                                winner: None,
                                decided_by: None,
                            });
                        }
                    }
                }
                self.save_generation(&s, true);
            }
            let g = s.generations.last().unwrap();
            let planned: Vec<MatchEntry> = g.matches.iter().filter(|m| m.status == "planned").cloned().collect();
            (planned, g.participants.clone(), g.settings.clone(), g.seed)
        };
        let evals = self.evaluators(&participants);
        self.parallel(
            "match",
            &planned,
            &self.stop,
            |m| self.play_match("", m, &participants, &evals, &settings, seed, &self.stop),
            |m, (games, points, winner, decided_by)| {
                let mut s = self.lock();
                let g = s.generations.last_mut().unwrap();
                let ids = Lab::store_games(g, games);
                if let Some(entry) = g.matches.iter_mut().find(|x| x.id == m.id) {
                    entry.games = ids;
                    entry.points = points;
                    entry.winner = Some(winner);
                    entry.decided_by = Some(decided_by);
                    entry.status = "finished".into();
                }
                self.save_generation(&s, false);
            },
        );
    }

    /// Arena units of the latest generation not played yet, its participants and settings.
    fn arena_units(&self) -> (Vec<ArenaUnit>, Vec<String>, Settings) {
        let s = self.lock();
        let g = s.generations.last().unwrap();
        let done: HashSet<(String, String, usize)> = g.arena.iter().map(|a| (a.bot.clone(), a.skill.clone(), a.item)).collect();
        let mut units = Vec::new();
        for bot in &g.participants {
            for plan in g.arena_plan.iter().filter(|p| p.available) {
                for (item, puzzle) in plan.items.iter().enumerate() {
                    if !done.contains(&(bot.clone(), plan.code.clone(), item)) {
                        units.push(ArenaUnit { bot: bot.clone(), skill: plan.code.clone(), mode: plan.mode, item, puzzle: puzzle.clone() });
                    }
                }
            }
        }
        (units, g.participants.clone(), g.settings.clone())
    }

    /// One arena unit: points, and the game when the arena plays games.
    fn arena_work(&self, u: &ArenaUnit, evals: &HashMap<String, Arc<Evaluator>>, settings: &Settings) -> Option<(f64, Option<GameEntry>)> {
        match u.mode {
            Mode::Tasks => self.puzzle(&u.puzzle.fen, &u.puzzle.moves, &evals[&u.bot], settings.nodes, &self.stop).map(|ok| (if ok { 1.0 } else { 0.0 }, None)),
            Mode::Games => {
                // A puzzle starts after the opponent's first move; an evaluated position starts as it is.
                let prelude: Vec<String> = u.puzzle.moves.first().cloned().into_iter().collect();
                let solver_white = chess_core::Game::from_uci(&u.puzzle.fen, &prelude).ok()?.current().side() == chess_core::Color::White;
                let (w, b) = if solver_white { (&evals[&u.bot], &evals[GENESIS]) } else { (&evals[GENESIS], &evals[&u.bot]) };
                let record = self.play(&u.puzzle.fen, &prelude, w, b, settings.nodes, settings.arena_plies, &self.stop)?;
                let points = if solver_white { record.white_points() } else { 1.0 - record.white_points() };
                let (white, black) = if solver_white { (u.bot.clone(), GENESIS.to_string()) } else { (GENESIS.to_string(), u.bot.clone()) };
                Some((points, Some(GameEntry { id: String::new(), white, black, context: format!("{} · {} {}", u.skill, if u.puzzle.moves.is_empty() { "позиция" } else { "задача" }, u.puzzle.id), record })))
            }
        }
    }

    /// Browser, tournament waiting for its last games: idle helpers play arena games and puzzles ahead (the arenas
    /// do not depend on the tournament). Their results wait in `Remote` until the arenas stage asks for them.
    fn arenas_ahead(&self) {
        let helpers = self.remote().helpers;
        // Only as many as keep the helpers busy: the tournament's next games are not held up behind them.
        if helpers == 0 || self.remote().waiting() >= helpers || self.stop.load(Ordering::SeqCst) {
            return;
        }
        let (units, participants, settings) = self.arena_units();
        let evals = self.evaluators(&participants);
        self.remote().ahead = true;
        for u in &units {
            {
                let r = self.remote();
                if r.waiting() > helpers || r.ahead_count() >= crate::remote::MAX_AHEAD {
                    break;
                }
            }
            let _ = self.arena_work(u, &evals, &settings);
        }
        self.remote().ahead = false;
    }

    fn arenas_step(self: &Arc<Self>) {
        let (units, participants, settings) = self.arena_units();
        let evals = self.evaluators(&participants);
        let finished = self.parallel(
            "arena",
            &units,
            &self.stop,
            |u| self.arena_work(u, &evals, &settings),
            |u, (points, game)| {
                let mut s = self.lock();
                let g = s.generations.last_mut().unwrap();
                let game = game.map(|game| Lab::store_games(g, vec![game]).remove(0));
                g.arena.push(ArenaEntry { bot: u.bot.clone(), skill: u.skill.clone(), item: u.item, points, game });
                self.save_generation(&s, false);
            },
        );
        if !finished {
            return;
        }
        self.remote().forget_ahead();
        let mut s = self.lock();
        let g = s.generations.last_mut().unwrap();
        Lab::score(g);
        g.stage = "recovery".into();
        g.log.push(format!("{} арены навыков окончены, рейтинг и титулы посчитаны", now_iso()));
        self.save_generation(&s, true);
    }

    /// Skill scores, internal Elo and titles of a generation after its arenas.
    fn score(g: &mut Generation) {
        g.skills.clear();
        for bot in &g.participants {
            let mut list = Vec::new();
            for plan in g.arena_plan.iter().filter(|p| p.available) {
                let entries: Vec<&ArenaEntry> = g.arena.iter().filter(|a| &a.bot == bot && a.skill == plan.code).collect();
                let points: f64 = entries.iter().map(|a| a.points).sum();
                let (score, interval) = arenas::score(points, entries.len());
                list.push(SkillResult { code: plan.code.clone(), score, interval, n: entries.len(), points });
            }
            g.skills.insert(bot.clone(), list);
        }
        let mut results = Vec::new();
        for game in &g.games {
            results.push(elo::Result { a: &game.white, b: &game.black, points: game.record.white_points() });
        }
        g.elo = elo::fit(GENESIS, &results)
            .into_iter()
            .filter(|(id, _)| g.participants.contains(id))
            .map(|(id, (value, interval))| (id, EloEntry { value, interval }))
            .collect();
        let scores: HashMap<String, HashMap<String, SkillScore>> = g
            .skills
            .iter()
            .map(|(bot, list)| (bot.clone(), list.iter().map(|r| (r.code.clone(), SkillScore { score: r.score, low: r.interval[0] })).collect()))
            .collect();
        let available: Vec<String> = g.arena_plan.iter().filter(|p| p.available).map(|p| p.code.clone()).collect();
        let elo: HashMap<String, f64> = g.elo.iter().map(|(k, v)| (k.clone(), v.value)).collect();
        let (awards, notes) = titles::award(g.number, g.champion.as_deref(), &scores, &available, &elo);
        g.titles = awards;
        g.title_notes = notes;
    }

    fn recovery_step(self: &Arc<Self>) {
        // 1. A new version of every eliminated bot.
        {
            let mut s = self.lock();
            let s = &mut *s;
            let g = s.generations.last_mut().unwrap();
            if g.recovery.is_empty() {
                let losses = bracket::losses(&g.participants, &finished_of(g));
                let mut rng = Rng::new(Rng::derive(g.seed, 0x5EC0));
                for original in g.participants.clone() {
                    if losses.get(&original).copied().unwrap_or(0) < g.settings.lives {
                        continue;
                    }
                    let weakest = g.skills.get(&original).and_then(|l| l.iter().min_by(|a, b| a.score.partial_cmp(&b.score).unwrap()));
                    let diagnosis = match weakest {
                        Some(w) => format!("слабее всего навык «{}»: {}/100 (n = {})", w.code, w.score, w.n),
                        None => "навыки не измерены".into(),
                    };
                    let base = s.bots[&original].clone();
                    let mut genes = base.genes;
                    let notes = genes.mutate(&mut rng, 0.5);
                    let (stem, n) = match original.rsplit_once("-r") {
                        Some((stem, n)) if n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty() => (stem.to_string(), n.parse::<u32>().unwrap_or(0) + 1),
                        _ => (original.clone(), 1),
                    };
                    let mut id = format!("{stem}-r{n}");
                    let mut k = n;
                    while s.bots.contains_key(&id) {
                        k += 1;
                        id = format!("{stem}-r{k}");
                    }
                    let name_stem = base.name.rsplit_once("-R").map(|(a, _)| a.to_string()).unwrap_or(base.name.clone());
                    let code = code_for(&s.bots, "recovered", g.number, Some(&original));
                    s.bots.insert(
                        id.clone(),
                        Bot {
                            id: id.clone(),
                            name: format!("{name_stem}-R{k}"),
                            code,
                            kind: "recovered".into(),
                            born: g.number,
                            parent: Some(original.clone()),
                            teachers: Vec::new(),
                            mutations: notes,
                            notes: vec![format!("Recovery {}: {diagnosis}", g.id)],
                            genes,
                            created_at: now_iso(),
                        },
                    );
                    g.recovery.push(RecoveryEntry { original, recovered: id, diagnosis, vs_original: None, games: Vec::new() });
                }
                self.save_generation(s, true);
            }
        }
        let (recovery, settings, seed, ids) = {
            let s = self.lock();
            let g = s.generations.last().unwrap();
            let mut ids: Vec<String> = g.recovery.iter().flat_map(|r| [r.original.clone(), r.recovered.clone()]).collect();
            ids.dedup();
            (g.recovery.clone(), g.settings.clone(), g.seed, ids)
        };
        let evals = self.evaluators(&ids);
        // 2. Each new version against its original (gain).
        let todo: Vec<RecoveryEntry> = recovery.iter().filter(|r| r.vs_original.is_none()).cloned().collect();
        let ok = self.parallel(
            "match",
            &todo,
            &self.stop,
            |r| {
                let m = MatchEntry {
                    id: format!("R-{}", r.recovered),
                    round: 0,
                    bracket: "REC".into(),
                    a: r.recovered.clone(),
                    b: r.original.clone(),
                    status: "planned".into(),
                    games: Vec::new(),
                    points: [0.0; 2],
                    winner: None,
                    decided_by: None,
                };
                let no_tiebreak = Settings { tiebreak_pairs: 0, ..settings.clone() };
                self.play_match("Recovery · ", &m, &[], &evals, &no_tiebreak, seed, &self.stop)
            },
            |r, (games, points, _, _)| {
                let mut s = self.lock();
                let g = s.generations.last_mut().unwrap();
                let ids = Lab::store_games(g, games);
                if let Some(e) = g.recovery.iter_mut().find(|x| x.recovered == r.recovered) {
                    e.vs_original = Some(points[0]);
                    e.games = ids;
                }
                self.save_generation(&s, false);
            },
        );
        if !ok {
            return;
        }
        // 3. Swiss event of the new versions, round by round.
        loop {
            if self.halted(&self.stop) {
                return;
            }
            let planned = {
                let mut s = self.lock();
                let g = s.generations.last_mut().unwrap();
                let rounds_done = g.swiss.iter().map(|m| m.round).max().unwrap_or(0);
                if !g.swiss.iter().any(|m| m.status == "planned") {
                    let players = swiss_players(g);
                    if rounds_done >= g.settings.recovery_rounds || players.len() < 2 {
                        g.stage = "done".into();
                        self.save_generation(&s, true);
                        return;
                    }
                    if rounds_done == 0 && players.len() < g.recovery.len() {
                        g.log.push(format!(
                            "{} в швейцарку Recovery допущены {} лучших из {} по матчу с оригиналом",
                            now_iso(),
                            players.len(),
                            g.recovery.len()
                        ));
                    }
                    for (a, b) in swiss_pairs(&players, &g.swiss) {
                        let id = format!("S{}", g.swiss.len() + 1);
                        g.swiss.push(MatchEntry {
                            id,
                            round: rounds_done + 1,
                            bracket: "REC".into(),
                            a,
                            b,
                            status: "planned".into(),
                            games: Vec::new(),
                            points: [0.0; 2],
                            winner: None,
                            decided_by: None,
                        });
                    }
                    self.save_generation(&s, true);
                }
                s.generations.last().unwrap().swiss.iter().filter(|m| m.status == "planned").cloned().collect::<Vec<_>>()
            };
            let no_tiebreak = Settings { tiebreak_pairs: 0, ..settings.clone() };
            self.parallel(
                "match",
                &planned,
                &self.stop,
                |m| self.play_match("Recovery · ", m, &[], &evals, &no_tiebreak, seed, &self.stop),
                |m, (games, points, _, _)| {
                    let mut s = self.lock();
                    let g = s.generations.last_mut().unwrap();
                    let ids = Lab::store_games(g, games);
                    if let Some(e) = g.swiss.iter_mut().find(|x| x.id == m.id) {
                        e.games = ids;
                        e.points = points;
                        e.winner = if points[0] > points[1] {
                            Some(m.a.clone())
                        } else if points[1] > points[0] {
                            Some(m.b.clone())
                        } else {
                            None
                        };
                        e.decided_by = Some("games".into());
                        e.status = "finished".into();
                    }
                    self.save_generation(&s, false);
                },
            );
        }
    }

    // ------------------------------------------------------------ sandbox

    /// A new experimental bot from `parent`, with optional new genes. Sandbox only.
    pub fn create_sandbox_bot(&self, parent: &str, name: &str, genes: Option<Genes>) -> Result<String, LabError> {
        let mut s = self.lock();
        let Some(base) = s.bots.get(parent).cloned() else { return err("нет такого бота") };
        let Some(name) = clean_name(name) else { return err("имя: 1–24 буквы, цифры, пробелы или дефисы") };
        let genes = genes.unwrap_or(base.genes);
        if !genes.is_valid() {
            return err("гены вне допустимых пределов");
        }
        if s.bots.values().filter(|b| b.kind == "sandbox").count() >= 200 {
            return err("слишком много ботов в Sandbox");
        }
        let mut id = format!("sb-{}", slug(&name));
        if id == "sb-" {
            id = "sb-bot".into();
        }
        let stem = id.clone();
        let mut n = 1;
        while s.bots.contains_key(&id) {
            n += 1;
            id = format!("{stem}-{n}");
        }
        let changed: Vec<String> = if genes == base.genes { vec!["копия без изменений".into()] } else { vec!["гены изменены вручную в Sandbox".into()] };
        let code = code_for(&s.bots, "sandbox", 0, Some(parent));
        s.bots.insert(
            id.clone(),
            Bot {
                id: id.clone(),
                name,
                code,
                kind: "sandbox".into(),
                born: 0,
                parent: Some(parent.into()),
                teachers: Vec::new(),
                mutations: changed,
                notes: Vec::new(),
                genes,
                created_at: now_iso(),
            },
        );
        self.save_sandbox(&s);
        Ok(id)
    }

    pub fn set_training_allowed(&self, allowed: bool) {
        let mut s = self.lock();
        s.sandbox.training_allowed = allowed;
        self.save_sandbox(&s);
    }

    /// Queues a match (2 bots) or a round-robin tournament (2–8 bots).
    pub fn add_job(self: &Arc<Self>, kind: &str, bots: &[String], games_per_pair: u32, nodes: u64) -> Result<String, LabError> {
        let id = {
            let mut s = self.lock();
            let unique: HashSet<&String> = bots.iter().collect();
            if unique.len() != bots.len() {
                return err("бот указан дважды");
            }
            match kind {
                "match" if bots.len() == 2 && (2..=20).contains(&games_per_pair) && games_per_pair % 2 == 0 => {}
                "tournament" if (2..=8).contains(&bots.len()) && [2, 4].contains(&games_per_pair) => {}
                // Alpha League (brief §10.3): the first bot against each of the others (up to 8 old Alphas).
                "league" if (2..=9).contains(&bots.len()) && (2..=20).contains(&games_per_pair) && games_per_pair % 2 == 0 => {}
                _ => return err("матч: 2 бота и чётное число партий 2–20; турнир: 2–8 ботов, 2 или 4 партии на пару; Alpha League: 2–9 ботов, чётное 2–20"),
            }
            if let Some(missing) = bots.iter().find(|b| !s.bots.contains_key(*b)) {
                return err(format!("нет бота {missing}"));
            }
            if s.sandbox.jobs.iter().filter(|j| j.status == "queued").count() >= 10 {
                return err("в очереди уже 10 заданий");
            }
            s.sandbox.next_job += 1;
            let id = format!("S{}", s.sandbox.next_job);
            let training_allowed = s.sandbox.training_allowed;
            s.sandbox.jobs.push(Job {
                id: id.clone(),
                kind: kind.into(),
                status: "queued".into(),
                bots: bots.to_vec(),
                games_per_pair,
                nodes: nodes.clamp(500, 50_000),
                created_at: now_iso(),
                finished_at: None,
                pairs: Vec::new(),
                training_allowed,
            });
            while s.sandbox.jobs.len() > MAX_SANDBOX_JOBS {
                let Some(i) = s.sandbox.jobs.iter().position(|j| j.status != "queued" && j.status != "running") else { break };
                s.sandbox.jobs.remove(i);
            }
            self.save_sandbox(&s);
            id
        };
        self.clone().spawn_sandbox();
        Ok(id)
    }

    pub fn stop_sandbox(&self) {
        self.sandbox_stop.store(true, Ordering::SeqCst);
    }

    fn spawn_sandbox(self: Arc<Self>) {
        if self.sandbox_running.swap(true, Ordering::SeqCst) {
            return;
        }
        self.sandbox_stop.store(false, Ordering::SeqCst);
        if self.inline {
            return;
        }
        let lab = self.clone();
        let spawned = std::thread::Builder::new().name("sandbox".into()).spawn(move || {
            lab.run_sandbox();
            lab.sandbox_running.store(false, Ordering::SeqCst);
        });
        if spawned.is_err() {
            self.sandbox_running.store(false, Ordering::SeqCst);
        }
    }

    fn run_sandbox(self: &Arc<Self>) {
        loop {
            let job = {
                let mut s = self.lock();
                // A job cut short by the end of a tick continues; otherwise the oldest queued one.
                let running = s.sandbox.jobs.iter().position(|j| j.status == "running");
                let queued = s.sandbox.jobs.iter().position(|j| j.status == "queued");
                let Some(index) = running.or(queued) else { return };
                if self.sandbox_stop.load(Ordering::SeqCst) {
                    for j in s.sandbox.jobs.iter_mut().filter(|j| j.status == "queued" || j.status == "running") {
                        j.status = "stopped".into();
                    }
                    self.save_sandbox(&s);
                    return;
                }
                let job = &mut s.sandbox.jobs[index];
                job.status = "running".into();
                let job = job.clone();
                self.save_sandbox(&s);
                job
            };
            let evals = self.evaluators(&job.bots);
            let mut pairs = Vec::new();
            let firsts = if job.kind == "league" { 1 } else { job.bots.len() };
            for i in 0..firsts {
                for k in i + 1..job.bots.len() {
                    if !job.pairs.iter().any(|p| p.a == job.bots[i] && p.b == job.bots[k]) {
                        pairs.push((job.bots[i].clone(), job.bots[k].clone()));
                    }
                }
            }
            let settings = Settings { nodes: job.nodes, ..Settings::default() };
            let stop = &self.sandbox_stop;
            let finished = self.parallel(
                "sandbox",
                &pairs,
                stop,
                |(a, b)| {
                    let mut games = Vec::new();
                    let mut points = [0.0; 2];
                    let mut pending = false;
                    for k in 0..job.games_per_pair as usize {
                        let opening = openings::moves(k / 2);
                        let (white, black) = if k % 2 == 0 { (a, b) } else { (b, a) };
                        let Some(record) = self.play("startpos", &opening, &evals[white], &evals[black], settings.nodes, settings.max_plies, stop) else {
                            if self.waiting_for_helpers(stop) {
                                pending = true;
                                continue;
                            }
                            return None;
                        };
                        let w = record.white_points();
                        if white == a {
                            points[0] += w;
                            points[1] += 1.0 - w;
                        } else {
                            points[1] += w;
                            points[0] += 1.0 - w;
                        }
                        games.push(GameEntry {
                            id: String::new(),
                            white: white.clone(),
                            black: black.clone(),
                            context: format!("Sandbox {} · {}", job.id, openings::OPENINGS[(k / 2) % openings::OPENINGS.len()].0),
                            record,
                        });
                    }
                    (!pending).then_some((games, points))
                },
                |(a, b), (games, points)| {
                    let mut s = self.lock();
                    let mut ids = Vec::new();
                    for mut game in games {
                        s.sandbox.next_game += 1;
                        game.id = format!("S-g{}", s.sandbox.next_game);
                        ids.push(game.id.clone());
                        s.sandbox.games.push(game);
                    }
                    let excess = s.sandbox.games.len().saturating_sub(MAX_SANDBOX_GAMES);
                    s.sandbox.games.drain(..excess);
                    if let Some(j) = s.sandbox.jobs.iter_mut().find(|j| j.id == job.id) {
                        j.pairs.push(JobPair { a: a.clone(), b: b.clone(), points, games: ids });
                    }
                    self.save_sandbox(&s);
                },
            );
            if self.yielded.load(Ordering::SeqCst) {
                return;
            }
            let mut s = self.lock();
            if let Some(j) = s.sandbox.jobs.iter_mut().find(|j| j.id == job.id) {
                j.status = if finished { "finished".into() } else { "stopped".into() };
                j.finished_at = Some(now_iso());
            }
            if !finished {
                for j in s.sandbox.jobs.iter_mut().filter(|j| j.status == "queued") {
                    j.status = "stopped".into();
                }
            }
            self.save_sandbox(&s);
            if !finished {
                return;
            }
        }
    }

    // ------------------------------------------------------------ views (JSON for the site)

    pub fn genes_of(&self, id: &str) -> Option<Genes> {
        self.lock().bots.get(id).map(|b| b.genes)
    }

    /// Node limit the bots use in the latest generation (for games with people).
    pub fn node_limit(&self) -> u64 {
        self.lock().generations.last().map(|g| g.settings.nodes).unwrap_or(Settings::default().nodes)
    }

    pub fn overview(&self) -> Value {
        let s = self.lock();
        let progress = s.generations.last().map(progress_of);
        json!({
            "demo": false,
            "running": self.is_running(),
            "pausing": self.is_running() && self.stop.load(Ordering::SeqCst),
            "series": self.more.load(Ordering::SeqCst),
            "progress": progress,
            "defaults": Settings::default(),
            "puzzles": self.puzzles.len(),
            // In the browser: the helper workers (one per chosen thread), 1 without them.
            "threads": if self.inline { self.remote().helpers.max(1) } else { self.threads },
            "generations": s.generations.iter().map(generation_summary).collect::<Vec<_>>(),
            "sandbox": { "running": self.sandbox_running.load(Ordering::SeqCst), "trainingAllowed": s.sandbox.training_allowed,
                         "queued": s.sandbox.jobs.iter().filter(|j| j.status == "queued").count() },
        })
    }

    pub fn generation(&self, id: &str) -> Option<Value> {
        let s = self.lock();
        let g = s.generations.iter().find(|g| g.id == id)?;
        let name = |id: &str| label(&s.bots, id);
        let skill_plan: Vec<Value> = g
            .arena_plan
            .iter()
            .map(|p| json!({"code": p.code, "mode": p.mode, "available": p.available, "reason": p.reason, "n": p.items.len(),
                            "items": p.items.iter().map(|i| json!({"id": i.id, "rating": i.rating})).collect::<Vec<_>>()}))
            .collect();
        let swiss_points: BTreeMap<&String, f64> = g
            .recovery
            .iter()
            .map(|r| {
                (&r.recovered, g.swiss.iter().filter(|m| m.status == "finished").map(|m| if m.a == r.recovered { m.points[0] } else if m.b == r.recovered { m.points[1] } else { 0.0 }).sum())
            })
            .collect();
        let swiss = swiss_players(g);
        Some(json!({
            "demo": false,
            "summary": generation_summary(g),
            "settings": g.settings,
            "seed": g.seed.to_string(),
            "openings": openings::VERSION,
            "arenasVersion": arenas::VERSION,
            "participants": g.participants.iter().map(|p| json!({"id": p, "name": name(p), "role": g.roles.get(p),
                "elo": g.elo.get(p), "skills": g.skills.get(p)})).collect::<Vec<_>>(),
            "arenas": skill_plan,
            "titles": g.titles,
            // Only results ("никто не набрал …"); older saves also hold explanations, not shown.
            "titleNotes": g.title_notes.iter().filter(|n| n.contains("никто")).collect::<Vec<_>>(),
            "recovery": g.recovery.iter().map(|r| json!({"original": r.original, "originalName": name(&r.original), "recovered": r.recovered,
                "recoveredName": name(&r.recovered), "diagnosis": r.diagnosis, "vsOriginal": r.vs_original, "swissPoints": swiss_points.get(&r.recovered),
                "inSwiss": swiss.contains(&r.recovered),
                "games": r.games})).collect::<Vec<_>>(),
            "swiss": g.swiss,
            "log": g.log,
        }))
    }

    pub fn tournament(&self, id: &str) -> Option<Value> {
        let s = self.lock();
        let g = s.generations.iter().find(|g| format!("T-{}", g.id) == id)?;
        let finished = finished_of(g);
        let losses = bracket::losses(&g.participants, &finished);
        let status = if g.champion.is_some() { "finished" } else if g.status == "running" { "running" } else { "paused" };
        let game = |gid: &String| g.games.iter().find(|x| &x.id == gid).map(|x| json!({"id": x.id, "white": x.white, "black": x.black, "result": x.record.result, "reason": x.record.reason}));
        Some(json!({
            "demo": false,
            "id": id,
            "generation": g.id,
            "format": "triple-elimination",
            "lives": g.settings.lives,
            "status": status,
            "limit": format!("nodes:{}", g.settings.nodes),
            "participants": g.participants,
            "names": g.participants.iter().map(|p| (p.clone(), label(&s.bots, p))).collect::<BTreeMap<_, _>>(),
            "losses": losses,
            "matches": g.matches.iter().map(|m| json!({"id": m.id, "round": m.round, "bracket": m.bracket, "a": m.a, "b": m.b,
                "status": m.status, "winner": m.winner, "points": m.points, "decidedBy": m.decided_by,
                "games": m.games.iter().filter_map(game).collect::<Vec<_>>()})).collect::<Vec<_>>(),
            "champion": g.champion,
        }))
    }

    pub fn game(&self, id: &str) -> Option<Value> {
        let s = self.lock();
        let entry = if id.starts_with("S-g") {
            s.sandbox.games.iter().find(|g| g.id == id)
        } else {
            s.generations.iter().flat_map(|g| g.games.iter()).find(|g| g.id == id)
        }?;
        let name = |id: &str| label(&s.bots, id);
        Some(json!({"demo": false, "id": entry.id, "white": entry.white, "black": entry.black, "whiteName": name(&entry.white),
            "blackName": name(&entry.black), "context": entry.context, "start": entry.record.start, "prelude": entry.record.prelude,
            "moves": entry.record.moves, "result": entry.record.result, "reason": entry.record.reason}))
    }

    fn bot_view(s: &State, b: &Bot) -> Value {
        let last = s.generations.iter().rev().find(|g| g.participants.contains(&b.id));
        let latest = s.generations.last();
        let (bracket, status, elo, skills, active_gen) = match last {
            Some(g) => {
                let losses = bracket::losses(&g.participants, &finished_of(g));
                let l = losses.get(&b.id).copied().unwrap_or(0);
                let current = latest.is_some_and(|x| x.number == g.number);
                let status = if !current { "archived" } else if l >= g.settings.lives { "eliminated" } else { "active" };
                let bracket = if l >= g.settings.lives { Value::Null } else { json!(bracket::bracket_code(l)) };
                let elo = g.elo.get(&b.id).map(|e| json!({"value": e.value, "interval": e.interval, "kind": "internal", "limit": format!("nodes:{}", g.settings.nodes)}));
                let skills = g.skills.get(&b.id).cloned().unwrap_or_default();
                (bracket, status, elo, skills, Some(g.id.clone()))
            }
            None => (Value::Null, if b.kind == "sandbox" { "sandbox" } else if b.kind == "genesis" { "genesis" } else { "archived" }, None, Vec::new(), None),
        };
        let latest_finished = s.generations.iter().rev().find(|g| g.status == "finished").map(|g| g.number);
        let titles: Vec<Value> = s
            .generations
            .iter()
            .flat_map(|g| g.titles.iter())
            .filter(|a| a.bot == b.id)
            .map(|a| json!({"code": a.code, "place": a.place, "scope": a.scope, "generation": format!("G{}", a.generation),
                "active": Some(a.generation) == latest_finished, "provisional": a.provisional, "value": a.value}))
            .collect();
        json!({
            "id": b.id, "name": b.name, "code": b.code, "label": label(&s.bots, &b.id), "kind": b.kind, "version": 1,
            "generation": {"born": if b.born == 0 { Value::Null } else { json!(format!("G{}", b.born)) }, "active": active_gen},
            "bracket": bracket, "status": status, "elo": elo, "titles": titles,
            "skills": skills.iter().map(|r| json!({"code": r.code, "score": r.score, "interval": r.interval, "n": r.n})).collect::<Vec<_>>(),
            "parent": b.parent, "teachers": b.teachers, "mutations": b.mutations, "notes": b.notes,
            "genes": b.genes, "weights": "kept", "playable": true, "createdAt": b.created_at,
        })
    }

    pub fn bots(&self) -> Value {
        let s = self.lock();
        json!({"demo": false, "bots": s.bots.values().map(|b| Lab::bot_view(&s, b)).collect::<Vec<_>>()})
    }

    pub fn bot(&self, id: &str) -> Option<Value> {
        let s = self.lock();
        let b = s.bots.get(id)?;
        let mut v = Lab::bot_view(&s, b);
        v["demo"] = json!(false);
        Some(v)
    }

    pub fn sandbox(&self) -> Value {
        let s = self.lock();
        let name = |id: &str| label(&s.bots, id);
        let jobs: Vec<Value> = s
            .sandbox
            .jobs
            .iter()
            .rev()
            .map(|j| {
                let mut table: BTreeMap<&String, (f64, usize)> = j.bots.iter().map(|b| (b, (0.0, 0))).collect();
                for p in &j.pairs {
                    let n = p.games.len();
                    if let Some(e) = table.get_mut(&p.a) {
                        e.0 += p.points[0];
                        e.1 += n;
                    }
                    if let Some(e) = table.get_mut(&p.b) {
                        e.0 += p.points[1];
                        e.1 += n;
                    }
                }
                let mut rows: Vec<Value> = table.iter().map(|(b, (pts, n))| json!({"bot": b, "name": name(b), "points": pts, "games": n})).collect();
                rows.sort_by(|a, b| b["points"].as_f64().partial_cmp(&a["points"].as_f64()).unwrap());
                let total = if j.kind == "league" { j.bots.len() - 1 } else { j.bots.len() * (j.bots.len() - 1) / 2 };
                json!({"id": j.id, "kind": j.kind, "status": j.status, "bots": j.bots, "gamesPerPair": j.games_per_pair, "nodes": j.nodes,
                    "createdAt": j.created_at, "finishedAt": j.finished_at, "trainingAllowed": j.training_allowed,
                    "progress": {"done": j.pairs.len(), "total": total}, "pairs": j.pairs, "table": rows})
            })
            .collect();
        json!({"demo": false, "running": self.sandbox_running.load(Ordering::SeqCst), "trainingAllowed": s.sandbox.training_allowed,
            "geneRanges": crate::genes::ranges(),
            "bots": s.bots.values().filter(|b| b.kind == "sandbox").map(|b| Lab::bot_view(&s, b)).collect::<Vec<_>>(), "jobs": jobs})
    }

    // ------------------------------------------------------------ history views (brief §10.3, §10.4)

    /// Hall of Fame: every Alpha (main champion) and every title ever awarded, newest first.
    /// Legends: holders of Apex Sovereign (not awarded yet — its protocol is not approved).
    pub fn hall(&self) -> Value {
        let s = self.lock();
        let latest_finished = s.generations.iter().rev().find(|g| g.status == "finished").map(|g| g.number);
        let entry = |g: &Generation, a: &Award| {
            json!({"generation": g.id, "bot": a.bot, "label": label(&s.bots, &a.bot), "title": a.code, "place": a.place,
                "provisional": a.provisional, "value": a.value, "active": Some(g.number) == latest_finished,
                "elo": g.elo.get(&a.bot).map(|e| e.value)})
        };
        let mut alphas = Vec::new();
        let mut titles = Vec::new();
        let mut legends = Vec::new();
        for g in s.generations.iter().rev() {
            for a in &g.titles {
                if a.code == "main-champion" {
                    alphas.push(entry(g, a));
                } else if a.code == "apex-sovereign" {
                    legends.push(entry(g, a));
                } else {
                    titles.push(entry(g, a));
                }
            }
        }
        json!({"demo": false, "alphas": alphas, "titles": titles, "legends": legends})
    }

    /// Family tree: every bot with its parent and teachers. `alive`: plays in the latest generation;
    /// `lineAlive`: it or one of its descendants does (a line with none is extinct, brief §10.4).
    pub fn tree(&self) -> Value {
        let s = self.lock();
        let latest: HashSet<&String> = s.generations.last().map(|g| g.participants.iter().collect()).unwrap_or_default();
        let mut line_alive: HashSet<String> = HashSet::new();
        for id in &latest {
            let mut cur = Some((*id).clone());
            let mut steps = 0;
            while let Some(c) = cur {
                if !line_alive.insert(c.clone()) || steps > 10_000 {
                    break;
                }
                steps += 1;
                cur = s.bots.get(&c).and_then(|b| b.parent.clone());
            }
        }
        let titles_of = |id: &str| -> Vec<Value> {
            s.generations
                .iter()
                .flat_map(|g| g.titles.iter().filter(|a| a.bot == id && a.place == 1).map(move |a| json!({"code": a.code, "generation": g.id})))
                .collect()
        };
        let nodes: Vec<Value> = s
            .bots
            .values()
            .map(|b| {
                let generations: Vec<&String> = s.generations.iter().filter(|g| g.participants.contains(&b.id)).map(|g| &g.id).collect();
                json!({"id": b.id, "label": label(&s.bots, &b.id), "code": b.code, "kind": b.kind, "born": b.born, "parent": b.parent,
                    "teachers": b.teachers, "generations": generations, "titles": titles_of(&b.id),
                    "alive": latest.contains(&b.id), "lineAlive": line_alive.contains(&b.id)})
            })
            .collect();
        json!({"demo": false, "latest": s.generations.last().map(|g| g.id.clone()), "nodes": nodes})
    }

    /// Generations side by side (Time Machine): champion, Elo spread, how matches were decided, best skills.
    /// Elo of different generations shares only the anchor GENESIS-000 = 1500, so compare it with care.
    pub fn history(&self) -> Value {
        let s = self.lock();
        let rows: Vec<Value> = s
            .generations
            .iter()
            .map(|g| {
                let elos: Vec<f64> = g.participants.iter().filter_map(|p| g.elo.get(p).map(|e| e.value)).collect();
                let mean = if elos.is_empty() { None } else { Some(elos.iter().sum::<f64>() / elos.len() as f64) };
                let max = elos.iter().cloned().fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))));
                let mut decided: BTreeMap<String, usize> = BTreeMap::new();
                for m in g.matches.iter().filter(|m| m.status == "finished") {
                    *decided.entry(m.decided_by.clone().unwrap_or_default()).or_default() += 1;
                }
                let mut best: BTreeMap<&String, Value> = BTreeMap::new();
                for (bot, list) in &g.skills {
                    for r in list {
                        let better = best.get(&r.code).and_then(|v| v["score"].as_f64()).is_none_or(|b| r.score > b);
                        if better {
                            best.insert(&r.code, json!({"bot": bot, "label": label(&s.bots, bot), "score": r.score}));
                        }
                    }
                }
                json!({"id": g.id, "status": g.status, "size": g.participants.len(), "matchPairs": g.settings.match_pairs,
                    "nodes": g.settings.nodes, "champion": g.champion, "championLabel": g.champion.as_deref().map(|c| label(&s.bots, c)),
                    "championElo": g.champion.as_ref().and_then(|c| g.elo.get(c)).map(|e| e.value), "meanElo": mean, "maxElo": max,
                    "matches": g.matches.iter().filter(|m| m.status == "finished").count(), "games": g.games.len(),
                    "decidedBy": decided, "bestSkills": best, "startedAt": g.started_at, "finishedAt": g.finished_at})
            })
            .collect();
        json!({"demo": false, "generations": rows})
    }

    /// Two bots side by side (Time Machine): their cards, the genes that differ and every game they
    /// have played against each other (Evolution Core and Sandbox).
    pub fn compare(&self, a: &str, b: &str) -> Option<Value> {
        let s = self.lock();
        let (ba, bb) = (s.bots.get(a)?, s.bots.get(b)?);
        let (ga, gb) = (serde_json::to_value(ba.genes).ok()?, serde_json::to_value(bb.genes).ok()?);
        let genes: Vec<Value> = crate::genes::ranges()
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|r| {
                        let key = r["key"].as_str()?;
                        let pick = |g: &Value| match r["index"].as_u64() {
                            Some(i) => g[key][i as usize].clone(),
                            None => g[key].clone(),
                        };
                        let (va, vb) = (pick(&ga), pick(&gb));
                        (va != vb).then(|| json!({"path": r["path"], "key": key, "index": r["index"], "group": r["group"], "a": va, "b": vb}))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut points = [0.0; 2];
        let mut games = Vec::new();
        let all = s.generations.iter().flat_map(|g| g.games.iter()).chain(s.sandbox.games.iter());
        for e in all.filter(|e| (e.white == a && e.black == b) || (e.white == b && e.black == a)) {
            let w = e.record.white_points();
            let (pa, pb) = if e.white == a { (w, 1.0 - w) } else { (1.0 - w, w) };
            points[0] += pa;
            points[1] += pb;
            games.push(json!({"id": e.id, "white": e.white, "black": e.black, "result": e.record.result, "context": e.context}));
        }
        let mut va = Lab::bot_view(&s, ba);
        let mut vb = Lab::bot_view(&s, bb);
        va["genes"] = Value::Null;
        vb["genes"] = Value::Null;
        Some(json!({"demo": false, "a": va, "b": vb, "genes": genes, "headToHead": {"points": points, "games": games}}))
    }
}

fn finished_of(g: &Generation) -> Vec<Played> {
    g.matches
        .iter()
        .filter(|m| m.status == "finished")
        .map(|m| Played { a: m.a.clone(), b: m.b.clone(), winner: m.winner.clone().unwrap_or_default(), round: m.round })
        .collect()
}

/// Participants from best to worst: champion, then by the round of their last loss (later is better), then Elo.
fn final_places(g: &Generation) -> Vec<String> {
    let mut out_round: HashMap<&String, u32> = HashMap::new();
    for m in g.matches.iter().filter(|m| m.status == "finished") {
        for p in [&m.a, &m.b] {
            if m.winner.as_ref() != Some(p) {
                out_round.insert(p, m.round);
            }
        }
    }
    let mut places = g.participants.clone();
    let elo = |id: &String| g.elo.get(id).map(|e| e.value).unwrap_or(0.0);
    places.sort_by(|a, b| {
        let ka = (g.champion.as_ref() == Some(a), out_round.get(a).copied().unwrap_or(0));
        let kb = (g.champion.as_ref() == Some(b), out_round.get(b).copied().unwrap_or(0));
        kb.cmp(&ka).then(elo(b).partial_cmp(&elo(a)).unwrap()).then(a.cmp(b))
    });
    places
}

/// Swiss pairing: by points, neighbours play, no repeated pairs where possible; odd → one waits
/// (no points), never the same bot twice while others have not waited.
/// Recovered versions in the Swiss event: the best `recovery_swiss_max` by their match against the
/// original (ties: the order of elimination). A Swiss started with more players keeps all of them.
fn swiss_players(g: &Generation) -> Vec<String> {
    let all: Vec<String> = g.recovery.iter().map(|r| r.recovered.clone()).collect();
    let mut best: Vec<&RecoveryEntry> = g.recovery.iter().collect();
    best.sort_by(|a, b| b.vs_original.unwrap_or(0.0).partial_cmp(&a.vs_original.unwrap_or(0.0)).unwrap());
    let chosen: Vec<String> = best.iter().take(g.settings.recovery_swiss_max.max(2)).map(|r| r.recovered.clone()).collect();
    if g.swiss.iter().any(|m| !chosen.contains(&m.a) || !chosen.contains(&m.b)) {
        return all;
    }
    all.into_iter().filter(|id| chosen.contains(id)).collect()
}

/// The next free number for a new bot (see `Bot::code`).
fn code_for(bots: &BTreeMap<String, Bot>, kind: &str, born: u32, parent: Option<&str>) -> String {
    let taken = |code: &str| bots.values().any(|b| b.code == code);
    let next = |prefix: &str| -> String {
        let n = bots
            .values()
            .filter_map(|b| b.code.strip_prefix(prefix))
            .filter_map(|rest| rest.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        format!("{prefix}{}", n + 1)
    };
    match kind {
        "genesis" => "G0".into(),
        "sandbox" => next("SB-"),
        "recovered" => {
            let parent_code = parent.and_then(|p| bots.get(p)).map(|b| b.code.clone()).filter(|c| !c.is_empty());
            let Some(parent_code) = parent_code else { return next(&format!("G{born}-")) };
            let stem = match parent_code.rsplit_once("-R") {
                Some((stem, k)) if !k.is_empty() && k.chars().all(|c| c.is_ascii_digit()) => stem.to_string(),
                _ => parent_code,
            };
            (1..).map(|k| format!("{stem}-R{k}")).find(|c| !taken(c)).unwrap()
        }
        _ => next(&format!("G{born}-")),
    }
}

/// "G1-12 · ELARA": the number and the name, for lists and tables.
fn label(bots: &BTreeMap<String, Bot>, id: &str) -> String {
    match bots.get(id) {
        Some(b) if !b.code.is_empty() => format!("{} · {}", b.code, b.name),
        Some(b) => b.name.clone(),
        None => id.to_string(),
    }
}

fn swiss_pairs(players: &[String], played: &[MatchEntry]) -> Vec<(String, String)> {
    let mut points: HashMap<&String, f64> = players.iter().map(|p| (p, 0.0)).collect();
    let mut met = HashSet::new();
    let mut rounds_played: HashMap<&String, usize> = HashMap::new();
    for m in played.iter().filter(|m| m.status == "finished") {
        *points.entry(&m.a).or_default() += m.points[0];
        *points.entry(&m.b).or_default() += m.points[1];
        met.insert((m.a.clone(), m.b.clone()));
        met.insert((m.b.clone(), m.a.clone()));
        *rounds_played.entry(&m.a).or_default() += 1;
        *rounds_played.entry(&m.b).or_default() += 1;
    }
    let mut order: Vec<&String> = players.iter().collect();
    order.sort_by(|a, b| points[*b].partial_cmp(&points[*a]).unwrap().then(a.cmp(b)));
    if order.len() % 2 == 1 {
        // The bot that played the most rounds (waited least) among the lowest scores waits.
        let idx = (0..order.len()).rev().max_by_key(|&i| (rounds_played.get(order[i]).copied().unwrap_or(0), std::cmp::Reverse(i))).unwrap();
        order.remove(idx);
    }
    let mut pairs = Vec::new();
    while let Some(a) = order.first().copied() {
        order.remove(0);
        let j = order.iter().position(|b| !met.contains(&(a.clone(), (*b).clone()))).unwrap_or(0);
        let b = order.remove(j);
        pairs.push((a.clone(), b.clone()));
    }
    pairs
}

fn progress_of(g: &Generation) -> Value {
    let arena_total: usize = g.arena_plan.iter().filter(|p| p.available).map(|p| p.items.len()).sum::<usize>() * g.participants.len();
    let matches_done = g.matches.iter().filter(|m| m.status == "finished").count();
    // Estimate: lives·(N−1) + up to (lives−1) final matches.
    let n = g.participants.len() as u32;
    json!({
        "stage": g.stage,
        "matches": {"done": matches_done, "estimate": g.settings.lives * n.saturating_sub(1)},
        "arenas": {"done": g.arena.len(), "total": arena_total},
        "recovery": {"done": g.recovery.iter().filter(|r| r.vs_original.is_some()).count() + g.swiss.iter().filter(|m| m.status == "finished").count(),
                     "total": g.recovery.len() + { let n = g.recovery.len().min(g.settings.recovery_swiss_max.max(2)); if n >= 2 { (n / 2) * g.settings.recovery_rounds as usize } else { 0 } }},
        "games": g.games.len(),
    })
}

fn generation_summary(g: &Generation) -> Value {
    json!({
        "id": g.id, "status": g.status, "stage": g.stage, "mode": g.mode, "size": g.participants.len(),
        "startedAt": g.started_at, "finishedAt": g.finished_at, "tournament": format!("T-{}", g.id),
        "champion": g.champion, "alpha": Value::Null, "dataset": arenas::VERSION, "limit": format!("nodes:{}", g.settings.nodes),
        "progress": progress_of(g),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("chess-lab-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn tiny() -> Settings {
        Settings { size: 6, nodes: 600, arena_tasks: 4, arena_games: 2, max_plies: 60, arena_plies: 30, recovery_rounds: 2, recovery_swiss_max: 3, ..Settings::default() }
    }

    fn puzzles_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/data/puzzles")
    }

    /// The browser way: memory store, no threads, work only inside small ticks; reopened
    /// from the saved files in the middle, as after closing the page.
    #[test]
    fn helpers_play_a_generation_and_a_sandbox_job_as_the_lab_would() {
        use crate::store::MemoryStore;
        let lab = Lab::open_with(Arc::new(MemoryStore::default()), arenas::load_puzzles(&puzzles_dir()), 0).unwrap();
        lab.set_helpers(3);
        lab.start(Some(Settings { size: 4, ..tiny() })).unwrap();
        let stop = AtomicBool::new(false);
        // The page's loop: take the jobs, let "helpers" play them (answers in any order), tick again.
        // Returns the games played and the most asked for at once.
        fn drive(lab: &Arc<Lab>, stop: &AtomicBool) -> (usize, usize) {
            let (mut rounds, mut played, mut most) = (0, 0, 0);
            while lab.tick(1) {
                let jobs = lab.take_jobs();
                most = most.max(jobs.len());
                played += jobs.len();
                let answers: Vec<(String, Value)> = jobs.iter().rev().map(|(k, j)| (k.clone(), j.run(stop))).collect();
                assert_eq!(lab.answer_jobs(answers), jobs.len());
                rounds += 1;
                assert!(rounds < 5000, "a tiny generation ends");
            }
            (played, most)
        }
        let (_, most) = drive(&lab, &stop);
        let g1 = lab.generation("G1").unwrap();
        assert_eq!(g1["summary"]["status"], "finished", "{}", g1["log"]);
        assert!(most > 3, "several games asked for at once: {most}");
        let done = lab.take_done();
        assert!(done["match"] >= 3 && done["arena"] > 0 && done["game"] >= 12, "{done:?}");
        // Every game of the main tournament is the one the lab plays itself.
        {
            let s = lab.lock();
            let g = &s.generations[0];
            let ids: HashSet<&String> = g.matches.iter().flat_map(|m| m.games.iter()).collect();
            let games: Vec<&GameEntry> = g.games.iter().filter(|x| ids.contains(&x.id)).collect();
            assert!(games.len() >= 12);
            let eval = |id: &str| Arc::new(Evaluator::new(s.bots[id].genes.weights()));
            for x in games.iter().take(6) {
                let again = play_game(&x.record.start, &x.record.prelude, &eval(&x.white), &eval(&x.black), g.settings.nodes, g.settings.max_plies, &stop).unwrap();
                assert_eq!(again, x.record, "{}", x.context);
            }
        }
        // Sandbox: the games of a pair are asked for together.
        let a = lab.create_sandbox_bot(GENESIS, "Один", Some(Genes { tempo: 25, ..Genes::default() })).unwrap();
        lab.add_job("match", &[a, GENESIS.into()], 4, 400).unwrap();
        assert_eq!(drive(&lab, &stop), (4, 4));
        assert_eq!(lab.sandbox()["jobs"][0]["status"], "finished");
        assert_eq!(lab.take_done()["sandbox"], 1);
        // A pause forgets the asked-for games; late answers are dropped.
        lab.start(Some(Settings { size: 4, ..tiny() })).unwrap();
        lab.tick(1);
        let jobs = lab.take_jobs();
        assert!(!jobs.is_empty());
        lab.pause();
        assert_eq!(lab.answer_jobs(jobs.iter().map(|(k, _)| (k.clone(), Value::Null)).collect()), 0);
        assert!(!lab.tick(1));
        assert_eq!(lab.generation("G2").unwrap()["summary"]["status"], "paused");
    }

    /// Slow helpers (one answer per tick): while the tournament waits for its last games, idle helpers play arena
    /// puzzles ahead; the arenas use those answers and score exactly as a lab that waited.
    #[test]
    fn idle_helpers_play_arenas_ahead_with_the_same_scores() {
        use crate::store::MemoryStore;
        let puzzles = arenas::load_puzzles(&puzzles_dir());
        let lab = Lab::open_with(Arc::new(MemoryStore::default()), puzzles, 0).unwrap();
        lab.set_helpers(4);
        lab.start(Some(Settings { size: 4, ..tiny() })).unwrap();
        let stop = AtomicBool::new(false);
        let (mut queue, mut ahead, mut rounds) = (Vec::new(), 0, 0);
        let mut asked: HashSet<String> = HashSet::new();
        while lab.tick(1) || !queue.is_empty() {
            let stage = lab.lock().generations[0].stage.clone();
            let jobs = lab.take_jobs();
            for (k, _) in &jobs {
                assert!(asked.insert(k.clone()), "a game or puzzle asked twice (its result was dropped before use), stage {stage}, ahead {ahead}: {}", &k[..k.len().min(120)]);
            }
            if stage == "tournament" {
                ahead += jobs.iter().filter(|(_, j)| matches!(j, remote::Job::Puzzle { .. })).count();
            }
            queue.extend(jobs);
            let answers: Vec<(String, Value)> = queue.drain(..1.min(queue.len())).map(|(k, j)| (k, j.run(&stop))).collect();
            lab.answer_jobs(answers);
            rounds += 1;
            assert!(rounds < 20000, "a tiny generation ends");
        }
        assert!(ahead > 0, "arena puzzles asked during the tournament");
        assert_eq!(lab.remote().ahead_count(), 0, "nothing kept after the arenas");
        let (g, units) = {
            let s = lab.lock();
            let g = s.generations[0].clone();
            let units: Vec<(ArenaUnit, f64)> = g
                .arena
                .iter()
                .map(|a| {
                    let plan = g.arena_plan.iter().find(|p| p.code == a.skill).unwrap();
                    (ArenaUnit { bot: a.bot.clone(), skill: a.skill.clone(), mode: plan.mode, item: a.item, puzzle: plan.items[a.item].clone() }, a.points)
                })
                .collect();
            (g, units)
        };
        assert_eq!(g.status, "finished");
        assert_eq!(units.len(), g.participants.len() * g.arena_plan.iter().filter(|p| p.available).map(|p| p.items.len()).sum::<usize>());
        // The same arenas played here, without helpers: the same points.
        lab.set_helpers(0);
        let evals = lab.evaluators(&g.participants);
        for (u, points) in &units {
            let (again, _) = lab.arena_work(u, &evals, &g.settings).unwrap();
            assert_eq!(again, *points, "{} {} {}", u.bot, u.skill, u.item);
        }
    }

    #[test]
    fn inline_ticks_run_a_generation_and_a_sandbox_job() {
        use crate::store::MemoryStore;
        let puzzles = arenas::load_puzzles(&puzzles_dir());
        let store = Arc::new(MemoryStore::default());
        let lab = Lab::open_with(store.clone(), puzzles.clone(), 0).unwrap();
        assert_eq!(lab.start(Some(Settings { size: 4, ..tiny() })).unwrap(), "G1");
        assert!(lab.is_running());
        let mut ticks = 0;
        while ticks < 12 && lab.tick(1) {
            ticks += 1;
        }
        assert!(lab.is_running(), "one unit per tick: not done after 12 ticks");
        let mut files: BTreeMap<String, String> = BTreeMap::new();
        files.extend(store.take_changed());
        // "Close the page": reopen from what was saved; the generation waits paused.
        drop(lab);
        let store = Arc::new(MemoryStore::new(files));
        let lab = Lab::open_with(store.clone(), puzzles, 0).unwrap();
        assert_eq!(lab.generation("G1").unwrap()["summary"]["status"], "paused");
        assert_eq!(lab.start(None).unwrap(), "G1");
        while lab.tick(3) {
            ticks += 1;
            assert!(ticks < 2000, "a tiny generation ends");
        }
        let g1 = lab.generation("G1").unwrap();
        assert_eq!(g1["summary"]["status"], "finished", "{}", g1["log"]);
        let saved: BTreeMap<String, String> = store.take_changed().into_iter().collect();
        let saved_g1: Value = serde_json::from_str(&saved["G1.json"]).unwrap();
        assert_eq!(saved_g1["status"], "finished", "the end is saved");
        let t = lab.tournament("T-G1").unwrap();
        for m in t["matches"].as_array().unwrap() {
            assert_eq!(m["status"], "finished");
        }
        assert_eq!(t["losses"].as_object().unwrap().values().filter(|v| v.as_u64() == Some(3)).count(), 3);
        assert_eq!(g1["recovery"].as_array().unwrap().len(), 3);
        // Pause between ticks.
        lab.start(Some(Settings { size: 4, ..tiny() })).unwrap();
        lab.tick(1);
        lab.pause();
        assert!(!lab.tick(1));
        assert_eq!(lab.generation("G2").unwrap()["summary"]["status"], "paused");
        // Sandbox: a round robin of three bots, pair by pair.
        let a = lab.create_sandbox_bot(GENESIS, "Один", None).unwrap();
        let b = lab.create_sandbox_bot(GENESIS, "Два", None).unwrap();
        lab.add_job("tournament", &[a, b, GENESIS.into()], 2, 400).unwrap();
        assert!(lab.sandbox_is_running());
        let mut steps = 0;
        while lab.tick(1) {
            steps += 1;
        }
        assert_eq!(steps, 2, "three pairs, one per tick (the last tick ends the job)");
        let sb = lab.sandbox();
        assert_eq!(sb["jobs"][0]["status"], "finished");
        assert_eq!(sb["jobs"][0]["pairs"].as_array().unwrap().len(), 3);
        assert!(store.take_changed().iter().any(|(n, _)| n == "sandbox.json"));
        // Alpha League: the first bot against each of the others only.
        let ids: Vec<String> = sb["bots"].as_array().unwrap().iter().map(|b| b["id"].as_str().unwrap().to_string()).collect();
        lab.add_job("league", &[ids[0].clone(), ids[1].clone(), GENESIS.into()], 2, 400).unwrap();
        while lab.tick(1) {}
        let league = &lab.sandbox()["jobs"][0];
        assert_eq!((league["kind"].as_str(), league["status"].as_str()), (Some("league"), Some("finished")));
        assert!(league["pairs"].as_array().unwrap().iter().all(|p| p["a"] == ids[0].as_str()));
        assert_eq!(league["progress"]["total"], 2);
        // A series: the paused G2 continues, then G3 starts by itself with the same settings.
        lab.start_series(None, 2).unwrap();
        assert_eq!(lab.overview()["series"], 1);
        let mut n = 0;
        while lab.tick(5) {
            n += 1;
            assert!(n < 4000, "two tiny generations end");
        }
        assert_eq!(lab.overview()["series"], 0);
        assert_eq!(lab.generation("G2").unwrap()["summary"]["status"], "finished");
        let g3 = lab.generation("G3").unwrap();
        assert_eq!(g3["summary"]["status"], "finished");
        assert_eq!(g3["settings"]["size"], 4);
        // Names: three generations of new bots, no word used twice and no "VEGA 2".
        let names: Vec<String> = lab.lock().bots.values().filter(|b| b.id != GENESIS && b.kind != "recovered" && b.kind != "sandbox").map(|b| b.name.clone()).collect();
        let words: HashSet<&str> = names.iter().map(|n| n.as_str()).collect();
        assert_eq!(words.len(), names.len(), "{names:?}");
        assert!(names.iter().all(|n| !n.ends_with(|c: char| c.is_ascii_digit())), "{names:?}");
    }

    #[test]
    fn a_whole_generation_runs_and_the_next_one_inherits() {
        let dir = temp_dir("gen");
        let lab = Lab::open(&dir, &puzzles_dir(), 3).unwrap();
        assert!(lab.puzzle_count() > 1000, "the Lichess set is in the repository");
        assert_eq!(lab.start(Some(tiny())).unwrap(), "G1");
        lab.wait();
        let g1 = lab.generation("G1").unwrap();
        assert_eq!(g1["summary"]["status"], "finished", "{}", g1["log"]);
        let t = lab.tournament("T-G1").unwrap();
        let champion = t["champion"].as_str().unwrap().to_string();
        let matches = t["matches"].as_array().unwrap();
        assert!((15..=17).contains(&matches.len()), "3·(6−1)+k matches, got {}", matches.len());
        for m in matches {
            assert_eq!(m["status"], "finished");
            assert!(m["games"].as_array().unwrap().len() >= 4, "two pairs of games by default");
        }
        assert_eq!(t["losses"].as_object().unwrap().values().filter(|v| v.as_u64() == Some(3)).count(), 5);
        // Arenas: every available skill measured for every bot; unavailable ones listed honestly.
        let arenas = g1["arenas"].as_array().unwrap();
        assert!(arenas.iter().any(|a| a["code"] == "human" && a["available"] == false && a["reason"].is_string()));
        let evals_in_repo = puzzles_dir().parent().unwrap().join("evals/index.json").exists();
        assert!(arenas.iter().any(|a| a["code"] == "positional" && a["available"] == evals_in_repo), "positional runs once web/data/evals exists");
        let available = arenas.iter().filter(|a| a["available"] == true).count();
        assert!(available >= 4, "tactical, creativity, endgame, opening… available: {available}");
        for p in g1["participants"].as_array().unwrap() {
            assert_eq!(p["skills"].as_array().unwrap().len(), available);
            assert!(p["elo"]["value"].is_number());
        }
        let titles = g1["titles"].as_array().unwrap();
        assert!(titles.iter().any(|a| a["code"] == "main-champion" && a["bot"] == champion.as_str()));
        assert!(!titles.iter().any(|a| a["code"] == "alpha-prime" || a["code"] == "apex-sovereign" || a["code"] == "sovereign"));
        // Recovery: all five eliminated get a new version that played its original.
        let rec = g1["recovery"].as_array().unwrap();
        assert_eq!(rec.len(), 5);
        assert!(rec.iter().all(|r| r["vsOriginal"].is_number() && r["recovered"].as_str().unwrap().contains("-r1")));
        // Only the best three by the match against the original play the Swiss.
        let in_swiss: Vec<&str> = rec.iter().filter(|r| r["inSwiss"] == true).map(|r| r["recovered"].as_str().unwrap()).collect();
        assert_eq!(in_swiss.len(), 3);
        let best_out = rec.iter().filter(|r| r["inSwiss"] == false).map(|r| r["vsOriginal"].as_f64().unwrap()).fold(f64::MIN, f64::max);
        assert!(rec.iter().filter(|r| r["inSwiss"] == true).all(|r| r["vsOriginal"].as_f64().unwrap() >= best_out));
        for m in g1["swiss"].as_array().unwrap() {
            assert!(in_swiss.contains(&m["a"].as_str().unwrap()) && in_swiss.contains(&m["b"].as_str().unwrap()));
        }
        // Numbers: G1-1…G1-6 for the bots born in G1, "-R1" for their new versions, shown with the name.
        let views = lab.bots();
        let views = views["bots"].as_array().unwrap();
        let mut codes: Vec<String> = views.iter().filter(|b| b["kind"] == "descendant").map(|b| b["code"].as_str().unwrap().to_string()).collect();
        codes.sort();
        assert_eq!(codes, (1..=6).map(|n| format!("G1-{n}")).collect::<Vec<_>>());
        for r in rec {
            let original = views.iter().find(|b| b["id"] == r["original"]).unwrap();
            let recovered = views.iter().find(|b| b["id"] == r["recovered"]).unwrap();
            assert_eq!(recovered["code"].as_str().unwrap(), format!("{}-R1", original["code"].as_str().unwrap()));
            assert!(r["recoveredName"].as_str().unwrap().starts_with(recovered["code"].as_str().unwrap()));
        }
        assert_eq!(t["names"][&champion].as_str().unwrap(), views.iter().find(|b| b["id"] == champion.as_str()).unwrap()["label"].as_str().unwrap());
        // A game can be fetched and replayed with our rules.
        let gid = matches[0]["games"][0]["id"].as_str().unwrap();
        let game = lab.game(gid).unwrap();
        let mut all: Vec<String> = serde_json::from_value(game["prelude"].clone()).unwrap();
        all.extend(serde_json::from_value::<Vec<String>>(game["moves"].clone()).unwrap());
        assert!(chess_core::Game::from_uci("startpos", &all).is_ok());

        // G2 is composed from G1: originals, specialists, recovered, mutants and descendants.
        assert_eq!(lab.start(Some(tiny())).unwrap(), "G2");
        lab.pause();
        lab.wait();
        let g2 = lab.generation("G2").unwrap();
        let roles: Vec<String> = g2["participants"].as_array().unwrap().iter().map(|p| p["role"].as_str().unwrap().to_string()).collect();
        assert_eq!(roles.len(), 6);
        assert!(roles.contains(&"original".to_string()));
        assert!(roles.iter().any(|r| r == "descendant" || r == "mutant"));
        let ids: Vec<&str> = g2["participants"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert!(ids.contains(&champion.as_str()), "the champion stays as an original");
        assert_eq!(g2["summary"]["status"], "paused");

        // Reopen from disk: the paused G2 continues and finishes.
        drop(lab);
        let lab = Lab::open(&dir, &puzzles_dir(), 3).unwrap();
        assert_eq!(lab.generation("G1").unwrap()["summary"]["status"], "finished");
        assert_eq!(lab.start(None).unwrap(), "G2");
        lab.wait();
        assert_eq!(lab.generation("G2").unwrap()["summary"]["status"], "finished");
        let bots = lab.bots();
        let champion_view = bots["bots"].as_array().unwrap().iter().find(|b| b["id"] == champion.as_str()).unwrap().clone();
        assert!(champion_view["titles"].as_array().unwrap().iter().any(|t| t["code"] == "main-champion"));

        // Hall of Fame: both Alphas, newest first; no Legends (Apex Sovereign is not awarded).
        let hall = lab.hall();
        let alphas = hall["alphas"].as_array().unwrap();
        assert_eq!(alphas.iter().map(|a| a["generation"].as_str().unwrap()).collect::<Vec<_>>(), ["G2", "G1"]);
        assert_eq!(alphas[1]["bot"], champion.as_str());
        assert!(alphas[0]["active"] == true && alphas[1]["active"] == false);
        assert!(hall["legends"].as_array().unwrap().is_empty() && !hall["titles"].as_array().unwrap().is_empty());
        // Family tree: GENESIS-000 leads to the latest generation; G1 bots that left have extinct lines.
        let tree = lab.tree();
        let nodes = tree["nodes"].as_array().unwrap();
        let node = |id: &str| nodes.iter().find(|n| n["id"] == id).unwrap();
        assert!(node(GENESIS)["lineAlive"] == true && node(GENESIS)["alive"] == false);
        assert!(node(&champion)["alive"] == true && node(&champion)["generations"].as_array().unwrap().len() == 2);
        assert!(nodes.iter().any(|n| n["born"] == 1 && n["lineAlive"] == false), "some G1 lines died out");
        for n in nodes.iter().filter(|n| n["alive"] == true) {
            let mut cur = n["parent"].as_str().map(String::from);
            while let Some(p) = cur {
                assert_eq!(node(&p)["lineAlive"], true, "every ancestor of a living bot is on a living line");
                cur = node(&p)["parent"].as_str().map(String::from);
            }
        }
        // Time Machine: generations side by side and two bots compared.
        let history = lab.history();
        let rows = history["generations"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r["championElo"].is_number() && r["games"].as_u64().unwrap() > 0));
        let first = &matches[0];
        let (a, b) = (first["a"].as_str().unwrap(), first["b"].as_str().unwrap());
        let cmp = lab.compare(a, b).unwrap();
        assert!(cmp["headToHead"]["games"].as_array().unwrap().len() >= 4, "their G1 match is found");
        let total: f64 = cmp["headToHead"]["points"].as_array().unwrap().iter().map(|p| p.as_f64().unwrap()).sum();
        assert_eq!(total, cmp["headToHead"]["games"].as_array().unwrap().len() as f64);
        assert!(!cmp["genes"].as_array().unwrap().is_empty(), "two different mutations differ in genes");
        assert!(lab.compare(a, "nobody").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sandbox_bots_and_jobs() {
        let dir = temp_dir("sandbox");
        let lab = Lab::open(&dir, &puzzles_dir(), 2).unwrap();
        assert!(lab.create_sandbox_bot("nope", "X", None).is_err());
        assert!(lab.create_sandbox_bot(GENESIS, "<b>", None).is_err());
        let mut genes = Genes::default();
        genes.tempo = 25;
        let a = lab.create_sandbox_bot(GENESIS, "Мой бот", Some(genes)).unwrap();
        let mut bad = Genes::default();
        bad.tempo = 1000;
        assert!(lab.create_sandbox_bot(GENESIS, "Плохой", Some(bad)).is_err());
        assert!(!lab.sandbox()["trainingAllowed"].as_bool().unwrap(), "off by default");
        assert!(lab.add_job("match", &[a.clone(), a.clone()], 2, 600).is_err());
        assert!(lab.add_job("match", &[a.clone(), GENESIS.into()], 3, 600).is_err());
        let job = lab.add_job("match", &[a.clone(), GENESIS.into()], 2, 600).unwrap();
        lab.wait();
        let view = lab.sandbox();
        let j = view["jobs"].as_array().unwrap().iter().find(|j| j["id"] == job.as_str()).unwrap().clone();
        assert_eq!(j["status"], "finished");
        let total: f64 = j["table"].as_array().unwrap().iter().map(|r| r["points"].as_f64().unwrap()).sum();
        assert_eq!(total, 2.0);
        assert_eq!(j["trainingAllowed"], false);
        let gid = j["pairs"][0]["games"][0].as_str().unwrap();
        assert!(lab.game(gid).is_some());
        // Sandbox bots never appear in Evolution Core generations.
        assert!(lab.overview()["generations"].as_array().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_without_numbers_get_them_in_birth_order() {
        let bot = |id: &str, kind: &str, born: u32, parent: &str, at: &str| {
            json!({"id": id, "name": id.to_uppercase(), "kind": kind, "born": born, "parent": parent, "teachers": [], "mutations": [],
                   "notes": [], "genes": Genes::default(), "createdAt": at})
        };
        let bots = json!({
            "nova": bot("nova", "descendant", 1, GENESIS, "2026-01-01T00:00:02Z"),
            "orion": bot("orion", "descendant", 1, GENESIS, "2026-01-01T00:00:01Z"),
            "orion-r1": bot("orion-r1", "recovered", 1, "orion", "2026-01-01T00:00:05Z"),
            "vega": bot("vega", "mutant", 2, "orion", "2026-01-01T00:00:09Z"),
            "sb-x": bot("sb-x", "sandbox", 0, "orion", "2026-01-01T00:00:03Z"),
        });
        let files = BTreeMap::from([("bots.json".to_string(), bots.to_string())]);
        let lab = Lab::open_with(Arc::new(crate::store::MemoryStore::new(files)), Vec::new(), 0).unwrap();
        let code = |id: &str| lab.bot(id).unwrap()["code"].as_str().unwrap().to_string();
        assert_eq!((code("orion"), code("nova"), code("orion-r1"), code("vega"), code("sb-x"), code(GENESIS)),
            ("G1-1".into(), "G1-2".into(), "G1-1-R1".into(), "G2-1".into(), "SB-1".into(), "G0".into()));
        assert_eq!(lab.bot("nova").unwrap()["label"], "G1-2 · NOVA");
    }

    #[test]
    fn swiss_pairs_avoid_repeats_and_one_waits() {
        let players: Vec<String> = (0..5).map(|i| format!("p{i}")).collect();
        let pairs = swiss_pairs(&players, &[]);
        assert_eq!(pairs.len(), 2);
        let played: Vec<MatchEntry> = pairs
            .iter()
            .map(|(a, b)| MatchEntry { id: String::new(), round: 1, bracket: "REC".into(), a: a.clone(), b: b.clone(), status: "finished".into(), games: vec![], points: [2.0, 0.0], winner: None, decided_by: None })
            .collect();
        let again = swiss_pairs(&players, &played);
        for (a, b) in &again {
            assert!(!pairs.contains(&(a.clone(), b.clone())) && !pairs.contains(&(b.clone(), a.clone())));
        }
        let waited = |p: &[(String, String)]| players.iter().find(|x| !p.iter().any(|(a, b)| a == *x || b == *x)).cloned().unwrap();
        assert_ne!(waited(&pairs), waited(&again), "the wait rotates");
    }

    #[test]
    fn iso_time() {
        let t = now_iso();
        assert_eq!(t.len(), 20);
        assert!(t.starts_with("20") && t.ends_with('Z'));
    }
}
