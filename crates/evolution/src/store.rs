//! Where the lab keeps its files (bots.json, G<n>.json, sandbox.json): a folder on the
//! server, or memory in the browser, where the page copies changed files to IndexedDB.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Mutex;

pub trait Store: Send + Sync {
    fn read(&self, name: &str) -> Option<String>;
    fn write(&self, name: &str, text: &str);
}

/// Only plain lab file names: bots.json, sandbox.json, G<n>.json.
pub fn valid_name(name: &str) -> bool {
    name == "bots.json"
        || name == "sandbox.json"
        || name.strip_prefix('G').and_then(|r| r.strip_suffix(".json")).is_some_and(|n| !n.is_empty() && n.len() <= 6 && n.chars().all(|c| c.is_ascii_digit()))
}

/// A folder; writes are atomic (temporary file, then rename).
pub struct DirStore {
    dir: PathBuf,
}

impl DirStore {
    pub fn new(dir: impl Into<PathBuf>) -> std::io::Result<DirStore> {
        let dir = dir.into();
        std::fs::create_dir_all(&dir)?;
        Ok(DirStore { dir })
    }
}

impl Store for DirStore {
    fn read(&self, name: &str) -> Option<String> {
        valid_name(name).then(|| std::fs::read_to_string(self.dir.join(name)).ok()).flatten()
    }

    fn write(&self, name: &str, text: &str) {
        if !valid_name(name) {
            return;
        }
        let path = self.dir.join(name);
        let tmp = path.with_extension("tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(tmp, path);
        }
    }
}

/// Memory, with a list of files changed since the last `take_changed`.
#[derive(Default)]
pub struct MemoryStore {
    files: Mutex<BTreeMap<String, String>>,
    changed: Mutex<BTreeSet<String>>,
}

impl MemoryStore {
    pub fn new(files: BTreeMap<String, String>) -> MemoryStore {
        let files = files.into_iter().filter(|(name, _)| valid_name(name)).collect();
        MemoryStore { files: Mutex::new(files), changed: Mutex::new(BTreeSet::new()) }
    }

    /// Files written since the last call, with their current text.
    pub fn take_changed(&self) -> Vec<(String, String)> {
        let names = std::mem::take(&mut *self.changed.lock().unwrap_or_else(|e| e.into_inner()));
        let files = self.files.lock().unwrap_or_else(|e| e.into_inner());
        names.into_iter().filter_map(|n| files.get(&n).map(|t| (n, t.clone()))).collect()
    }
}

impl Store for MemoryStore {
    fn read(&self, name: &str) -> Option<String> {
        self.files.lock().unwrap_or_else(|e| e.into_inner()).get(name).cloned()
    }

    fn write(&self, name: &str, text: &str) {
        if !valid_name(name) {
            return;
        }
        self.files.lock().unwrap_or_else(|e| e.into_inner()).insert(name.to_string(), text.to_string());
        self.changed.lock().unwrap_or_else(|e| e.into_inner()).insert(name.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_checked() {
        for ok in ["bots.json", "sandbox.json", "G1.json", "G120.json"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["../bots.json", "G.json", "Gx.json", "G1.json/..", "bots.json.tmp", "a.json", ""] {
            assert!(!valid_name(bad), "{bad}");
        }
        let m = MemoryStore::new(BTreeMap::from([("bots.json".into(), "{}".into()), ("evil".into(), "x".into())]));
        assert_eq!(m.read("evil"), None);
        m.write("G1.json", "1");
        m.write("../x", "2");
        assert_eq!(m.take_changed(), vec![("G1.json".to_string(), "1".to_string())]);
        assert!(m.take_changed().is_empty());
    }
}
