//! The main tournament scheduler: a cascade of matches until the third loss (brief §8, §8.2).
//!
//! - Every bot has a loss count; groups U / L1 / L2 hold bots with 0 / 1 / 2 losses,
//!   `lives` losses (3 by default, 4 with the optional LB3) knock a bot out.
//! - In each round, inside each group: new arrivals (lost their last match) are paired first
//!   with the group's previous winners, the rest among themselves, top half against bottom half
//!   by seed, avoiding repeated pairs where possible. Nobody plays two matches in one round.
//! - Odd number: one bot waits (no fake win); the wait goes to the bot that waited least.
//! - A group with one bot waits while a group above it can still send new bots down.
//! - When every group has at most one bot: the final. The two bots with the most losses play
//!   until one of them reaches the limit, then the survivor plays the U finalist the same way;
//!   so a bot from L2 can win the whole tournament.
//!
//! The schedule is a pure function of the participants and the finished matches, so a run that
//! stops can continue from saved results without replaying or duplicating anything.

use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Played {
    pub a: String,
    pub b: String,
    pub winner: String,
    pub round: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pairing {
    pub a: String,
    pub b: String,
    /// UB, LB1, LB2, LB3 or FINAL.
    pub bracket: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Next {
    Round { round: u32, pairings: Vec<Pairing> },
    Champion(String),
}

pub fn bracket_code(losses: u32) -> &'static str {
    ["UB", "LB1", "LB2", "LB3"][losses.min(3) as usize]
}

/// Loss count of every participant after the finished matches.
pub fn losses(participants: &[String], finished: &[Played]) -> HashMap<String, u32> {
    let mut losses: HashMap<String, u32> = participants.iter().map(|p| (p.clone(), 0)).collect();
    for m in finished {
        let loser = if m.winner == m.a { &m.b } else { &m.a };
        *losses.entry(loser.clone()).or_default() += 1;
    }
    losses
}

/// The next round, or the champion. `participants` are in seed order (best first);
/// `lives` is 3 (U, L1, L2) or 4 (with LB3).
pub fn next(participants: &[String], finished: &[Played], lives: u32) -> Next {
    let losses = losses(participants, finished);
    let round = finished.iter().map(|m| m.round).max().unwrap_or(0) + 1;
    let seed: HashMap<&String, usize> = participants.iter().enumerate().map(|(i, p)| (p, i)).collect();
    let alive: Vec<&String> = participants.iter().filter(|p| losses[*p] < lives).collect();
    if alive.len() == 1 {
        return Next::Champion(alive[0].clone());
    }
    if alive.is_empty() {
        // Only possible with no participants.
        return Next::Round { round, pairings: Vec::new() };
    }

    // Who lost their last match (new arrival in the group), who met whom, who waited how often.
    let mut last_lost: HashMap<&String, bool> = HashMap::new();
    let mut met: HashSet<(String, String)> = HashSet::new();
    let mut played_in_round: HashMap<u32, HashSet<&String>> = HashMap::new();
    for m in finished {
        last_lost.insert(&m.a, m.winner != m.a);
        last_lost.insert(&m.b, m.winner != m.b);
        met.insert((m.a.clone(), m.b.clone()));
        met.insert((m.b.clone(), m.a.clone()));
        let set = played_in_round.entry(m.round).or_default();
        set.insert(&m.a);
        set.insert(&m.b);
    }
    let waits = |p: &String| -> usize {
        // Rounds in which the bot was still in and did not play.
        let mut count = 0;
        let mut l = 0;
        for r in 1..round {
            let set = played_in_round.get(&r);
            if l < lives && !set.is_some_and(|s| s.contains(p)) {
                count += 1;
            }
            l += finished.iter().filter(|m| m.round == r && (&m.a == p || &m.b == p) && &m.winner != p).count() as u32;
        }
        count
    };

    let groups: Vec<Vec<&String>> = (0..lives).map(|l| alive.iter().copied().filter(|p| losses[*p] == l).collect()).collect();
    let mut pairings = Vec::new();
    if groups.iter().all(|g| g.len() <= 1) {
        // Final: the two with the most losses play.
        let mut finalists = alive.clone();
        finalists.sort_by_key(|p| (std::cmp::Reverse(losses[*p]), seed[p]));
        pairings.push(Pairing { a: finalists[1].clone(), b: finalists[0].clone(), bracket: "FINAL".into() });
        return Next::Round { round, pairings };
    }
    for (level, group) in groups.iter().enumerate() {
        if group.len() < 2 {
            continue; // one bot waits for arrivals from above (or for the final)
        }
        let mut pool: Vec<&String> = group.clone();
        pool.sort_by_key(|p| seed[p]);
        if pool.len() % 2 == 1 {
            // The bot that waited least sits out; among equals the lowest seed.
            let out = *pool.iter().min_by_key(|p| (waits(p), std::cmp::Reverse(seed[*p]))).unwrap();
            pool.retain(|p| *p != out);
        }
        let (fresh, veterans): (Vec<&String>, Vec<&String>) =
            pool.iter().partition(|p| level > 0 && last_lost.get(*p).copied().unwrap_or(false));
        let mut pairs: Vec<(&String, &String)> = Vec::new();
        let n = fresh.len().min(veterans.len());
        pairs.extend(cross(&veterans[..n], &fresh[..n], &met));
        let rest: Vec<&String> = fresh[n..].iter().chain(veterans[n..].iter()).copied().collect();
        pairs.extend(halves(&rest, &met));
        for (a, b) in pairs {
            pairings.push(Pairing { a: a.clone(), b: b.clone(), bracket: bracket_code(level as u32).into() });
        }
    }
    Next::Round { round, pairings }
}

/// Pairs `a[i]` with `b[i]`, swapping partners to avoid repeated pairs where possible.
fn cross<'a>(a: &[&'a String], b: &[&'a String], met: &HashSet<(String, String)>) -> Vec<(&'a String, &'a String)> {
    let mut b = b.to_vec();
    for i in 0..a.len() {
        if met.contains(&(a[i].clone(), b[i].clone())) {
            if let Some(j) = (i + 1..b.len()).find(|&j| !met.contains(&(a[i].clone(), b[j].clone()))) {
                b.swap(i, j);
            }
        }
    }
    a.iter().copied().zip(b).collect()
}

/// Top half against bottom half (seed order kept), avoiding repeated pairs where possible.
fn halves<'a>(pool: &[&'a String], met: &HashSet<(String, String)>) -> Vec<(&'a String, &'a String)> {
    let half = pool.len() / 2;
    cross(&pool[..half], &pool[half..half * 2], met)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    fn run(n: usize, lives: u32, seed: u64) -> (String, Vec<Played>) {
        let participants: Vec<String> = (0..n).map(|i| format!("B{i:03}")).collect();
        let mut rng = Rng::new(seed);
        let mut finished = Vec::new();
        for _ in 0..10_000 {
            match next(&participants, &finished, lives) {
                Next::Champion(c) => return (c, finished),
                Next::Round { round, pairings } => {
                    assert!(!pairings.is_empty(), "round {round} of {n} has no matches");
                    let mut busy = HashSet::new();
                    for p in pairings {
                        assert!(busy.insert(p.a.clone()) && busy.insert(p.b.clone()), "two matches at once");
                        assert_ne!(p.a, p.b);
                        let winner = if rng.unit() < 0.5 { p.a.clone() } else { p.b.clone() };
                        finished.push(Played { a: p.a, b: p.b, winner, round });
                    }
                }
            }
        }
        panic!("tournament of {n} did not finish");
    }

    #[test]
    fn every_size_finishes_with_exact_loss_counts() {
        for lives in [3, 4] {
            for n in 2..=40 {
                for seed in 0..5 {
                    let (champion, finished) = run(n, lives, seed);
                    let participants: Vec<String> = (0..n).map(|i| format!("B{i:03}")).collect();
                    let l = losses(&participants, &finished);
                    assert!(l[&champion] < lives);
                    for (p, count) in &l {
                        if p != &champion {
                            assert_eq!(*count, lives, "{p} in {n}");
                        }
                    }
                    // brief §8.3: lives·(N−1) + champion's losses
                    assert_eq!(finished.len() as u32, lives * (n as u32 - 1) + l[&champion]);
                }
            }
        }
    }

    #[test]
    fn sixteen_bots_play_45_to_47_matches_and_first_round_is_top_against_bottom() {
        for seed in 0..20 {
            let (_, finished) = run(16, 3, seed);
            assert!((45..=47).contains(&finished.len()));
        }
        let participants: Vec<String> = (0..16).map(|i| format!("B{i:03}")).collect();
        let Next::Round { pairings, .. } = next(&participants, &[], 3) else { panic!() };
        assert_eq!(pairings.len(), 8);
        assert_eq!((pairings[0].a.as_str(), pairings[0].b.as_str()), ("B000", "B008"));
    }

    #[test]
    fn upper_losers_meet_lower_winners() {
        // Round 1: B0-B2 (B0 wins), B1-B3 (B1 wins). Round 2: U B0-B1, L1 B2-B3 (B2 wins).
        let p: Vec<String> = (0..4).map(|i| format!("B{i}")).collect();
        let m = |a: usize, b: usize, w: usize, r| Played { a: p[a].clone(), b: p[b].clone(), winner: p[w].clone(), round: r };
        let finished = vec![m(0, 2, 0, 1), m(1, 3, 1, 1), m(0, 1, 0, 2), m(2, 3, 2, 2)];
        let Next::Round { pairings, .. } = next(&p, &finished, 3) else { panic!() };
        // U has one bot left; L1: B1 (new loser of U) against B2 (winner in L1); L2: only B3, waits.
        assert_eq!(pairings, vec![Pairing { a: "B2".into(), b: "B1".into(), bracket: "LB1".into() }]);
    }
}
