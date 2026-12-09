//! Titles of a generation (brief §10.1). Codes match web/data/titles.json.
//!
//! - Main Tournament Champion: the winner of the main tournament.
//! - Single-skill titles: places I, II, III in each available skill (champion and two challengers).
//! - Combined titles: every component skill at or above a threshold, then top-3 by the
//!   geometric mean of the components; places are not filled artificially. The threshold
//!   is an experiment to calibrate on the pilot (brief: no arbitrary norm), so these are provisional.
//! - Sovereign needs every mandatory skill; while some arenas are unavailable it is not awarded.
//! - Alpha Prime, Absolute Alpha, Apex Sovereign: their protocol is not approved yet (brief §10.1,
//!   §10.3), so they are never awarded automatically here.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

pub const COMBINED_THRESHOLD: f64 = 60.0;

pub const SINGLE: [(&str, &str); 9] = [
    ("attack", "hunter"),
    ("defense", "guardian"),
    ("tactical", "oracle"),
    ("positional", "architect"),
    ("endgame", "finisher"),
    ("opening", "pioneer"),
    ("survival", "phoenix"),
    ("creativity", "chaos"),
    ("conversion", "dominator"),
];

pub const COMBINED: [(&str, &[&str]); 8] = [
    ("berserker", &["attack", "tactical"]),
    ("bastion", &["defense", "positional"]),
    ("sentinel", &["defense", "tactical"]),
    ("trickster", &["tactical", "creativity"]),
    ("war-machine", &["attack", "conversion"]),
    ("mastermind", &["positional", "tactical", "creativity"]),
    ("immortal", &["defense", "survival", "endgame"]),
    ("sovereign", &["attack", "defense", "positional", "endgame", "opening", "conversion", "survival", "tactical", "creativity"]),
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Award {
    pub code: String,
    pub bot: String,
    /// 1, 2 or 3 (I, II, III).
    pub place: u8,
    /// "generation": this generation's standings. The absolute (all-time) standings come later.
    pub scope: String,
    pub generation: u32,
    pub active: bool,
    pub provisional: bool,
    /// The number the place is based on (skill score or geometric mean); none for the champion.
    pub value: Option<f64>,
}

#[derive(Clone, Copy, Debug)]
pub struct SkillScore {
    pub score: f64,
    pub low: f64,
}

pub fn award(
    generation: u32,
    champion: Option<&str>,
    scores: &HashMap<String, HashMap<String, SkillScore>>,
    available: &[String],
    elo: &HashMap<String, f64>,
) -> (Vec<Award>, Vec<String>) {
    let mut awards = Vec::new();
    let mut notes = Vec::new();
    let make = |code: &str, bot: &str, place: u8, provisional: bool, value: Option<f64>| Award {
        code: code.into(),
        bot: bot.into(),
        place,
        scope: "generation".into(),
        generation,
        active: true,
        provisional,
        value,
    };
    if let Some(c) = champion {
        awards.push(make("main-champion", c, 1, false, None));
    }
    let mut bots: Vec<&String> = scores.keys().collect();
    bots.sort();
    fn rank<'a>(mut list: Vec<(&'a String, f64, f64)>, elo: &HashMap<String, f64>) -> Vec<(&'a String, f64, f64)> {
        list.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap()
                .then(b.2.partial_cmp(&a.2).unwrap())
                .then(elo.get(b.0).unwrap_or(&0.0).partial_cmp(elo.get(a.0).unwrap_or(&0.0)).unwrap())
                .then(a.0.cmp(b.0))
        });
        list
    }
    for (skill, title) in SINGLE {
        if !available.iter().any(|s| s == skill) {
            notes.push(format!("{title}: арена «{skill}» пока недоступна, титул не разыгрывался"));
            continue;
        }
        let list: Vec<(&String, f64, f64)> = bots
            .iter()
            .filter_map(|b| scores[*b].get(skill).filter(|s| s.score > 0.0).map(|s| (*b, s.score, s.low)))
            .collect();
        for (place, (bot, value, _)) in rank(list, elo).into_iter().take(3).enumerate() {
            awards.push(make(title, bot, place as u8 + 1, false, Some(value)));
        }
    }
    for (title, skills) in COMBINED {
        if let Some(missing) = skills.iter().find(|s| !available.iter().any(|a| a == *s)) {
            notes.push(format!("{title}: нужна арена «{missing}», она пока недоступна"));
            continue;
        }
        let list: Vec<(&String, f64, f64)> = bots
            .iter()
            .filter_map(|b| {
                let parts: Vec<f64> = skills.iter().filter_map(|s| scores[*b].get(*s).map(|x| x.score)).collect();
                if parts.len() != skills.len() || parts.iter().any(|&x| x < COMBINED_THRESHOLD) {
                    return None;
                }
                let mean = parts.iter().map(|x| x.max(0.01).ln()).sum::<f64>() / parts.len() as f64;
                let mean = (mean.exp() * 10.0).round() / 10.0;
                Some((*b, mean, mean))
            })
            .collect();
        if list.is_empty() {
            notes.push(format!("{title}: никто не прошёл порог {COMBINED_THRESHOLD} по каждому навыку"));
        }
        for (place, (bot, value, _)) in rank(list, elo).into_iter().take(3).enumerate() {
            awards.push(make(title, bot, place as u8 + 1, true, Some(value)));
        }
    }
    notes.push("Alpha Prime, Absolute Alpha и Apex Sovereign не выдаются: протокол отбора ещё не утверждён (бриф §10.1, §10.3)".into());
    (awards, notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_match_the_catalog() {
        let catalog: serde_json::Value = serde_json::from_str(include_str!("../../../web/data/titles.json")).unwrap();
        let titles = catalog["titles"].as_array().unwrap();
        let skills_of = |code: &str| -> Vec<String> {
            let t = titles.iter().find(|t| t["code"] == code).unwrap_or_else(|| panic!("{code} not in catalog"));
            t["skills"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
        };
        for (skill, title) in SINGLE {
            assert_eq!(skills_of(title), vec![skill.to_string()]);
        }
        for (title, skills) in COMBINED {
            assert_eq!(skills_of(title), skills.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        }
        assert_eq!(SINGLE.len() + COMBINED.len() + 4, titles.len());
    }

    #[test]
    fn places_thresholds_and_unavailable_skills() {
        let s = |score: f64| SkillScore { score, low: score - 10.0 };
        let mut scores = HashMap::new();
        scores.insert("a".to_string(), HashMap::from([("tactical".to_string(), s(90.0)), ("creativity".to_string(), s(70.0))]));
        scores.insert("b".to_string(), HashMap::from([("tactical".to_string(), s(80.0)), ("creativity".to_string(), s(50.0))]));
        scores.insert("c".to_string(), HashMap::from([("tactical".to_string(), s(0.0)), ("creativity".to_string(), s(90.0))]));
        let available = vec!["tactical".to_string(), "creativity".to_string()];
        let (awards, notes) = award(1, Some("b"), &scores, &available, &HashMap::new());
        let find = |code: &str| awards.iter().filter(|a| a.code == code).map(|a| (a.bot.as_str(), a.place)).collect::<Vec<_>>();
        assert_eq!(find("main-champion"), vec![("b", 1)]);
        assert_eq!(find("oracle"), vec![("a", 1), ("b", 2)], "zero score gets no place");
        assert_eq!(find("chaos"), vec![("c", 1), ("a", 2), ("b", 3)]);
        assert_eq!(find("trickster"), vec![("a", 1)], "only a passes 60 in both; places not filled artificially");
        assert!(find("hunter").is_empty() && find("sovereign").is_empty() && find("alpha-prime").is_empty());
        assert!(notes.iter().any(|n| n.starts_with("sovereign")));
    }
}
