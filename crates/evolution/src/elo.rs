//! Internal Elo of bots (brief §10.3): a Bradley–Terry fit on all games of a generation,
//! anchored at GENESIS-000 = 1500. Not comparable with Chess.com or Lichess ratings.

use std::collections::HashMap;

pub const ANCHOR_ELO: f64 = 1500.0;

/// One game: `a` scored `points` (1, 0.5, 0) against `b`.
pub struct Result<'a> {
    pub a: &'a str,
    pub b: &'a str,
    pub points: f64,
}

/// Rating and 95% interval of every player except the anchor.
pub fn fit(anchor: &str, games: &[Result]) -> HashMap<String, (f64, [f64; 2])> {
    let mut players: Vec<&str> = Vec::new();
    for g in games {
        for p in [g.a, g.b] {
            if p != anchor && !players.contains(&p) {
                players.push(p);
            }
        }
    }
    let index: HashMap<&str, usize> = players.iter().enumerate().map(|(i, p)| (*p, i)).collect();
    let n = players.len();
    // r in natural-log units; the anchor is 0. One virtual draw against the anchor for every
    // player keeps ratings finite after perfect scores.
    let mut r = vec![0.0f64; n];
    let expected = |x: f64| 1.0 / (1.0 + (-x).exp());
    let rating = |r: &[f64], p: &str| if p == anchor { 0.0 } else { r[index[p]] };
    for _ in 0..500 {
        let mut grad = vec![0.0; n];
        let mut hess = vec![1e-9; n];
        for i in 0..n {
            let e = expected(r[i]);
            grad[i] += 0.5 - e;
            hess[i] += e * (1.0 - e);
        }
        for g in games {
            let e = expected(rating(&r, g.a) - rating(&r, g.b));
            let w = e * (1.0 - e);
            if g.a != anchor {
                grad[index[g.a]] += g.points - e;
                hess[index[g.a]] += w;
            }
            if g.b != anchor {
                grad[index[g.b]] -= g.points - e;
                hess[index[g.b]] += w;
            }
        }
        let mut change = 0.0f64;
        for i in 0..n {
            let step = (grad[i] / hess[i]).clamp(-1.0, 1.0);
            r[i] += step;
            change = change.max(step.abs());
        }
        if change < 1e-7 {
            break;
        }
    }
    let scale = 400.0 / std::f64::consts::LN_10;
    let mut info = vec![1e-9; n];
    for i in 0..n {
        let e = expected(r[i]);
        info[i] += e * (1.0 - e);
    }
    for g in games {
        let e = expected(rating(&r, g.a) - rating(&r, g.b));
        for p in [g.a, g.b] {
            if p != anchor {
                info[index[p]] += e * (1.0 - e);
            }
        }
    }
    players
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let value = ANCHOR_ELO + r[i] * scale;
            let half = 1.96 * scale / info[i].sqrt();
            (p.to_string(), (value.round(), [(value - half).round(), (value + half).round()]))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stronger_player_gets_higher_rating() {
        let mut games = Vec::new();
        for _ in 0..30 {
            games.push(Result { a: "strong", b: "genesis", points: 1.0 });
            games.push(Result { a: "weak", b: "genesis", points: 0.0 });
            games.push(Result { a: "even", b: "genesis", points: 0.5 });
            games.push(Result { a: "strong", b: "weak", points: 1.0 });
        }
        let r = fit("genesis", &games);
        assert!(r["strong"].0 > 1700.0 && r["weak"].0 < 1300.0);
        assert!((r["even"].0 - 1500.0).abs() < 1.0);
        let (v, [lo, hi]) = r["even"];
        assert!(lo < v && v < hi);
        assert!(!r.contains_key("genesis"));
    }
}
