//! A bot's genes: the numbers of its evaluation (chess_engine::eval::Weights).
//! Until the neural network exists (brief stage 6) Evolution Core bots differ by these
//! genes; search and node limits are the same for everyone (no handicap).

use serde::{Deserialize, Serialize};

use chess_engine::eval::Weights;

use crate::rng::Rng;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Genes {
    pub material_mg: [i32; 5],
    pub material_eg: [i32; 5],
    pub placement: [i32; 6],
    pub mobility: [i32; 4],
    pub rook_open: i32,
    pub rook_half_open: i32,
    pub bishop_pair: [i32; 2],
    pub doubled: [i32; 2],
    pub isolated: [i32; 2],
    pub passed: i32,
    pub tempo: i32,
}

/// Gene groups; descendants can take a whole group from a teacher.
pub const GROUPS: [&str; 6] = ["material", "placement", "mobility", "pieces", "pawns", "tempo"];

struct Field {
    name: &'static str,
    group: &'static str,
    min: i32,
    max: i32,
}

const fn f(name: &'static str, group: &'static str, min: i32, max: i32) -> Field {
    Field { name, group, min, max }
}

/// Allowed ranges of all genes for the interface (gene editor sliders), in a fixed order:
/// `{path, key, index, group, min, max}`; `index` is the position inside an array gene, `null` for a number.
pub fn ranges() -> serde_json::Value {
    let mut out = Vec::with_capacity(FIELDS.len());
    for (i, field) in FIELDS.iter().enumerate() {
        let key = field.name.split('.').next().unwrap_or(field.name);
        let index = field.name.contains('.').then(|| FIELDS[..i].iter().filter(|f| f.name.split('.').next() == Some(key)).count());
        out.push(serde_json::json!({"path": field.name, "key": key, "index": index, "group": field.group, "min": field.min, "max": field.max}));
    }
    serde_json::Value::Array(out)
}

/// Every gene in a fixed order, with its allowed range.
const FIELDS: [Field; 30] = [
    f("materialMg.pawn", "material", 70, 140),
    f("materialMg.knight", "material", 220, 420),
    f("materialMg.bishop", "material", 220, 430),
    f("materialMg.rook", "material", 350, 650),
    f("materialMg.queen", "material", 700, 1200),
    f("materialEg.pawn", "material", 70, 170),
    f("materialEg.knight", "material", 200, 420),
    f("materialEg.bishop", "material", 220, 430),
    f("materialEg.rook", "material", 380, 700),
    f("materialEg.queen", "material", 700, 1200),
    f("placement.pawn", "placement", 0, 250),
    f("placement.knight", "placement", 0, 250),
    f("placement.bishop", "placement", 0, 250),
    f("placement.rook", "placement", 0, 250),
    f("placement.queen", "placement", 0, 250),
    f("placement.king", "placement", 0, 250),
    f("mobility.knight", "mobility", 0, 100),
    f("mobility.bishop", "mobility", 0, 100),
    f("mobility.rook", "mobility", 0, 100),
    f("mobility.queen", "mobility", 0, 60),
    f("rookOpen", "pieces", 0, 60),
    f("rookHalfOpen", "pieces", 0, 40),
    f("bishopPair.mg", "pieces", 0, 100),
    f("bishopPair.eg", "pieces", 0, 120),
    f("doubled.mg", "pawns", 0, 40),
    f("doubled.eg", "pawns", 0, 40),
    f("isolated.mg", "pawns", 0, 40),
    f("isolated.eg", "pawns", 0, 40),
    f("passed", "pawns", 0, 250),
    f("tempo", "tempo", 0, 30),
];

impl Default for Genes {
    fn default() -> Self {
        Genes::from_weights(&Weights::DEFAULT)
    }
}

impl Genes {
    pub fn from_weights(w: &Weights) -> Genes {
        Genes {
            material_mg: w.mg_value,
            material_eg: w.eg_value,
            placement: w.placement,
            mobility: w.mobility,
            rook_open: w.rook_open,
            rook_half_open: w.rook_half_open,
            bishop_pair: w.bishop_pair,
            doubled: w.doubled,
            isolated: w.isolated,
            passed: w.passed,
            tempo: w.tempo,
        }
    }

    pub fn weights(&self) -> Weights {
        Weights {
            mg_value: self.material_mg,
            eg_value: self.material_eg,
            placement: self.placement,
            mobility: self.mobility,
            rook_open: self.rook_open,
            rook_half_open: self.rook_half_open,
            bishop_pair: self.bishop_pair,
            doubled: self.doubled,
            isolated: self.isolated,
            passed: self.passed,
            tempo: self.tempo,
        }
    }

    fn values(&self) -> [i32; 30] {
        let mut v = [0; 30];
        v[0..5].copy_from_slice(&self.material_mg);
        v[5..10].copy_from_slice(&self.material_eg);
        v[10..16].copy_from_slice(&self.placement);
        v[16..20].copy_from_slice(&self.mobility);
        v[20] = self.rook_open;
        v[21] = self.rook_half_open;
        v[22..24].copy_from_slice(&self.bishop_pair);
        v[24..26].copy_from_slice(&self.doubled);
        v[26..28].copy_from_slice(&self.isolated);
        v[28] = self.passed;
        v[29] = self.tempo;
        v
    }

    fn from_values(v: &[i32; 30]) -> Genes {
        let mut g = Genes::default();
        g.material_mg.copy_from_slice(&v[0..5]);
        g.material_eg.copy_from_slice(&v[5..10]);
        g.placement.copy_from_slice(&v[10..16]);
        g.mobility.copy_from_slice(&v[16..20]);
        g.rook_open = v[20];
        g.rook_half_open = v[21];
        g.bishop_pair.copy_from_slice(&v[22..24]);
        g.doubled.copy_from_slice(&v[24..26]);
        g.isolated.copy_from_slice(&v[26..28]);
        g.passed = v[28];
        g.tempo = v[29];
        g
    }

    /// Every gene inside its allowed range.
    pub fn is_valid(&self) -> bool {
        self.values().iter().zip(FIELDS.iter()).all(|(v, f)| (f.min..=f.max).contains(v))
    }

    /// Changes some genes at random. `strength` 0..1: share of genes touched and size of the change.
    /// Returns a description of each change, such as "mobility.knight 40→52".
    pub fn mutate(&mut self, rng: &mut Rng, strength: f64) -> Vec<String> {
        let strength = strength.clamp(0.01, 1.0);
        let mut v = self.values();
        let mut notes = Vec::new();
        let count = ((FIELDS.len() as f64 * strength * 0.4).round() as usize).max(1);
        let mut order: Vec<usize> = (0..FIELDS.len()).collect();
        rng.shuffle(&mut order);
        for &i in order.iter().take(count) {
            let field = &FIELDS[i];
            let span = (field.max - field.min) as f64;
            let delta = ((rng.unit() * 2.0 - 1.0) * span * 0.25 * strength).round() as i32;
            let delta = if delta == 0 { if rng.unit() < 0.5 { -1 } else { 1 } } else { delta };
            let new = (v[i] + delta).clamp(field.min, field.max);
            if new != v[i] {
                notes.push(format!("{} {}→{}", field.name, v[i], new));
                v[i] = new;
            }
        }
        *self = Genes::from_values(&v);
        notes
    }

    /// Takes the genes of `group` from `teacher`.
    pub fn take_group(&mut self, teacher: &Genes, group: &str) {
        let mut v = self.values();
        let t = teacher.values();
        for (i, field) in FIELDS.iter().enumerate() {
            if field.group == group {
                v[i] = t[i];
            }
        }
        *self = Genes::from_values(&v);
    }

    /// How far two bots are apart: mean relative difference of the genes, 0..1.
    pub fn distance(&self, other: &Genes) -> f64 {
        let (a, b) = (self.values(), other.values());
        FIELDS.iter().enumerate().map(|(i, f)| (a[i] - b[i]).abs() as f64 / (f.max - f.min) as f64).sum::<f64>()
            / FIELDS.len() as f64
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn ranges_match_the_genes() {
        let r = ranges();
        let list = r.as_array().unwrap();
        assert_eq!(list.len(), 30);
        let g = serde_json::to_value(Genes::default()).unwrap();
        for item in list {
            let key = item["key"].as_str().unwrap();
            let v = match item["index"].as_u64() {
                Some(i) => g[key][i as usize].as_i64().unwrap(),
                None => g[key].as_i64().unwrap(),
            };
            assert!(item["min"].as_i64().unwrap() <= v && v <= item["max"].as_i64().unwrap(), "{item}");
        }
        assert_eq!(list[4]["path"], "materialMg.queen");
        assert_eq!(list[4]["index"], 4);
        assert!(list[29]["index"].is_null());
    }

    use super::*;

    #[test]
    fn default_genes_are_the_engine_weights_and_valid() {
        let g = Genes::default();
        assert!(g.is_valid());
        assert_eq!(g.weights(), Weights::DEFAULT);
        assert_eq!(Genes::from_values(&g.values()), g);
    }

    #[test]
    fn mutation_stays_in_range_and_is_deterministic() {
        let mut a = Genes::default();
        let mut b = Genes::default();
        let notes = a.mutate(&mut Rng::new(7), 1.0);
        b.mutate(&mut Rng::new(7), 1.0);
        assert_eq!(a, b);
        assert!(!notes.is_empty());
        assert!(a.is_valid());
        assert!(a.distance(&Genes::default()) > 0.0);
        for seed in 0..300 {
            let mut g = Genes::default();
            for _ in 0..20 {
                g.mutate(&mut Rng::new(seed), 1.0);
            }
            assert!(g.is_valid());
        }
    }

    #[test]
    fn json_round_trip_and_unknown_fields_refused() {
        let g = Genes::default();
        let text = serde_json::to_string(&g).unwrap();
        assert_eq!(serde_json::from_str::<Genes>(&text).unwrap(), g);
        assert!(serde_json::from_str::<Genes>(&text.replace("\"tempo\"", "\"tempo2\"")).is_err());
    }
}
