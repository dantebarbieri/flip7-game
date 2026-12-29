use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::history::GameHistory;
use crate::interactive::play_game;
use crate::rules::Rules;
use crate::strategy::Strategy;

/// More rounds than any sensible game: eight players who always hit average
/// well under a hundred.
pub const DEFAULT_MAX_ROUNDS: usize = 10_000;

/// Plays many games between the same entrants. Seats rotate by one every game,
/// so nobody keeps the benefit of acting first.
pub struct Simulator {
    rules: Arc<dyn Rules>,
    entrants: Vec<Box<dyn Strategy>>,
    base_seed: u64,
    pub max_rounds: usize,
}

/// Results per entrant (not per seat), in the order they were given.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AggregateStats {
    pub games: usize,
    pub truncated: usize,
    pub wins: Vec<usize>,
    pub score_sums: Vec<i64>,
    pub rounds: usize,
}

/// Results of one game per entrant.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameStats {
    pub winners: Vec<usize>,
    pub final_scores: Vec<i32>,
    pub rounds: usize,
    pub truncated: bool,
}

impl AggregateStats {
    pub fn new(entrants: usize) -> Self {
        Self {
            wins: vec![0; entrants],
            score_sums: vec![0; entrants],
            ..Default::default()
        }
    }

    pub fn add(&mut self, game: &GameStats) {
        self.games += 1;
        self.truncated += usize::from(game.truncated);
        self.rounds += game.rounds;
        for &winner in &game.winners {
            self.wins[winner] += 1;
        }
        for (sum, &score) in self.score_sums.iter_mut().zip(&game.final_scores) {
            *sum += i64::from(score);
        }
    }

    pub fn merge(&mut self, other: &Self) {
        self.games += other.games;
        self.truncated += other.truncated;
        self.rounds += other.rounds;
        for (a, b) in self.wins.iter_mut().zip(&other.wins) {
            *a += b;
        }
        for (a, b) in self.score_sums.iter_mut().zip(&other.score_sums) {
            *a += b;
        }
    }

    pub fn win_rate(&self, entrant: usize) -> f64 {
        self.wins[entrant] as f64 / self.games as f64
    }

    /// 95% Wilson interval for an entrant's win rate.
    pub fn win_interval(&self, entrant: usize) -> (f64, f64) {
        wilson_interval(self.wins[entrant], self.games)
    }

    pub fn average_score(&self, entrant: usize) -> f64 {
        self.score_sums[entrant] as f64 / self.games as f64
    }

    pub fn average_rounds(&self) -> f64 {
        self.rounds as f64 / self.games as f64
    }
}

/// 95% Wilson score interval for `wins` out of `games`.
pub fn wilson_interval(wins: usize, games: usize) -> (f64, f64) {
    if games == 0 {
        return (0.0, 1.0);
    }
    const Z: f64 = 1.959_964;
    let n = games as f64;
    let p = wins as f64 / n;
    let center = p + Z * Z / (2.0 * n);
    let spread = Z * (p * (1.0 - p) / n + Z * Z / (4.0 * n * n)).sqrt();
    let scale = 1.0 + Z * Z / n;
    (
        ((center - spread) / scale).max(0.0),
        ((center + spread) / scale).min(1.0),
    )
}

impl Simulator {
    pub fn new(rules: Arc<dyn Rules>, entrants: Vec<Box<dyn Strategy>>, base_seed: u64) -> Self {
        Self {
            rules,
            entrants,
            base_seed,
            max_rounds: DEFAULT_MAX_ROUNDS,
        }
    }

    /// Which entrant sits in each seat for game `index`.
    pub fn seating(&self, index: usize) -> Vec<usize> {
        let n = self.entrants.len();
        (0..n).map(|seat| (seat + index) % n).collect()
    }

    fn play(&self, index: usize, recording: bool) -> Result<GameHistory> {
        let seated: Vec<&dyn Strategy> = self
            .seating(index)
            .into_iter()
            .map(|entrant| &*self.entrants[entrant])
            .collect();
        let seed = self.base_seed.wrapping_add(index as u64);
        play_game(
            Arc::clone(&self.rules),
            &seated,
            seed,
            self.max_rounds,
            recording,
        )
    }

    /// Play game `index` and return its full record.
    pub fn history(&self, index: usize) -> Result<GameHistory> {
        self.play(index, true)
    }

    /// Play game `index` and return its result per entrant.
    pub fn stats(&self, index: usize) -> Result<GameStats> {
        let history = self.play(index, false)?;
        let seating = self.seating(index);
        let mut final_scores = vec![0; seating.len()];
        for (seat, &entrant) in seating.iter().enumerate() {
            final_scores[entrant] = history.final_scores[seat];
        }
        Ok(GameStats {
            winners: history.winners.iter().map(|&seat| seating[seat]).collect(),
            final_scores,
            rounds: history.rounds_played,
            truncated: history.truncated,
        })
    }

    /// Play a range of games. Ranges can be split between threads and merged.
    pub fn run(&self, games: std::ops::Range<usize>) -> Result<AggregateStats> {
        let mut stats = AggregateStats::new(self.entrants.len());
        for index in games {
            stats.add(&self.stats(index)?);
        }
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wilson_matches_known_values() {
        let (low, high) = wilson_interval(50, 100);
        assert!((low - 0.4038).abs() < 1e-3 && (high - 0.5962).abs() < 1e-3);
        assert_eq!(wilson_interval(0, 0), (0.0, 1.0));
        assert_eq!(wilson_interval(0, 10).0, 0.0);
    }
}
