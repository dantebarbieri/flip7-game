//! Chance of winning the game from a set of banked totals.
//!
//! Treats every later round as an independent draw from the distribution of
//! round scores seen in play between sound bots, and works out who gets past
//! the target first, and by how much, exactly. It knows nothing about the cards
//! or how the opponents play; strategies use it to compare outcomes of the
//! round they are in.

use std::sync::OnceLock;

/// How often each round score came up, in steps of two points (odd scores
/// count half toward each neighbor). Measured with
/// `cargo run --release --example round_scores`.
const ROUND_SCORES: [u32; 71] = [
    80586, 760, 1325, 1786, 2399, 3176, 3244, 1826, 2586, 3354, 5534, 10723, 14679, 20519, 23139,
    21441, 16406, 10793, 7386, 5075, 3447, 2550, 2003, 1898, 1513, 1399, 1200, 1109, 1053, 1011,
    909, 792, 761, 767, 614, 518, 476, 424, 296, 254, 167, 139, 101, 102, 88, 69, 45, 47, 46, 47,
    33, 37, 20, 41, 28, 22, 24, 16, 14, 17, 19, 16, 17, 19, 19, 16, 11, 8, 9, 8, 8,
];

const STEP: i32 = 2;
/// The model races to 200; other targets are scaled.
const TARGET: i32 = 200;
/// Total buckets below the target.
const STATES: usize = (TARGET / STEP) as usize;
/// Buckets for final totals from the target up.
const FINALS: usize = ROUND_SCORES.len();
const ROUNDS: usize = 30;
const ROW: usize = ROUNDS * FINALS;

pub struct RaceModel {
    /// `[start][round][final]`: chance of finishing in exactly that round on
    /// exactly that total.
    finish: Vec<f32>,
    /// Same shape: chance of not finishing earlier and being behind that total
    /// after that round. Equal totals count half.
    behind: Vec<f32>,
    /// `[start][round]`: chance of finishing in that round.
    finish_round: Vec<f32>,
}

impl RaceModel {
    /// The shared model, built on first use.
    pub fn get() -> &'static RaceModel {
        static MODEL: OnceLock<RaceModel> = OnceLock::new();
        MODEL.get_or_init(RaceModel::build)
    }

    fn build() -> Self {
        let all: u32 = ROUND_SCORES.iter().sum();
        let chance: Vec<f32> = ROUND_SCORES
            .iter()
            .map(|&c| c as f32 / all as f32)
            .collect();
        let mut model = RaceModel {
            finish: vec![0.0; STATES * ROW],
            behind: vec![0.0; STATES * ROW],
            finish_round: vec![0.0; STATES * ROUNDS],
        };
        for start in 0..STATES {
            let mut now = [0.0_f32; STATES];
            now[start] = 1.0;
            for round in 0..ROUNDS {
                let mut next = [0.0_f32; STATES];
                let mut finals = [0.0_f32; FINALS];
                for (from, &p) in now.iter().enumerate().filter(|&(_, &p)| p > 1e-7) {
                    for (gain, &q) in chance.iter().enumerate() {
                        let to = from + gain;
                        if to < STATES {
                            next[to] += p * q;
                        } else {
                            finals[to - STATES] += p * q;
                        }
                    }
                }
                let at = start * ROW + round * FINALS;
                let mut below: f32 = next.iter().sum();
                for (i, &p) in finals.iter().enumerate() {
                    model.finish[at + i] = p;
                    model.behind[at + i] = below + p / 2.0;
                    below += p;
                }
                model.finish_round[start * ROUNDS + round] = finals.iter().sum();
                now = next;
            }
        }
        model
    }

    /// Chance that `me` wins from these totals between rounds. `target` is the
    /// score that ends the game.
    pub fn win_chance(&self, totals: &[i32], me: usize, target: i32) -> f64 {
        let best = totals.iter().copied().max().unwrap_or(0);
        if best >= target {
            // Decided, or a tie for first that goes to another round.
            let leaders = totals.iter().filter(|&&t| t == best).count();
            return if totals[me] == best {
                1.0 / leaders as f64
            } else {
                0.0
            };
        }
        let start = |player: usize| {
            let scaled = totals[player] as f32 * TARGET as f32 / target as f32;
            let at = (scaled / STEP as f32).clamp(0.0, (STATES - 1) as f32);
            let low = at as usize;
            (low, (low + 1).min(STATES - 1), at.fract())
        };
        let (low, high, part) = start(me);
        let mix =
            |table: &[f32], width: usize, at: usize, (low, high, part): (usize, usize, f32)| {
                table[low * width + at] * (1.0 - part) + table[high * width + at] * part
            };
        let mut starts = [(0, 0, 0.0); 16];
        let mut others = 0;
        for player in (0..totals.len()).filter(|&p| p != me).take(starts.len()) {
            starts[others] = start(player);
            others += 1;
        }
        let mut sum = 0.0_f32;
        for round in 0..ROUNDS {
            if mix(&self.finish_round, ROUNDS, round, (low, high, part)) < 1e-4 {
                continue;
            }
            let at = round * FINALS;
            let mut row = [0.0_f32; FINALS];
            for (i, cell) in row.iter_mut().enumerate() {
                *cell = mix(&self.finish, ROW, at + i, (low, high, part));
            }
            for &(low, high, part) in &starts[..others] {
                let low = &self.behind[low * ROW + at..][..FINALS];
                let high = &self.behind[high * ROW + at..][..FINALS];
                for ((cell, l), h) in row.iter_mut().zip(low).zip(high) {
                    *cell *= l * (1.0 - part) + h * part;
                }
            }
            sum += row.iter().sum::<f32>();
        }
        f64::from(sum)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chances(totals: &[i32]) -> Vec<f64> {
        (0..totals.len())
            .map(|me| RaceModel::get().win_chance(totals, me, 200))
            .collect()
    }

    #[test]
    fn chances_add_up_and_equal_players_share() {
        for totals in [
            vec![0, 0],
            vec![0; 8],
            vec![150, 40, 90],
            vec![199, 198, 197],
        ] {
            let sum: f64 = chances(&totals).iter().sum();
            assert!((sum - 1.0).abs() < 0.03, "{totals:?} sums to {sum}");
        }
        let even = chances(&[60, 60, 60, 60]);
        assert!(even.iter().all(|c| (c - 0.25).abs() < 0.01));
    }

    #[test]
    fn more_points_are_better() {
        let mut last = 0.0;
        for mine in (0..200).step_by(5) {
            let now = RaceModel::get().win_chance(&[mine, 100, 100], 0, 200);
            assert!(now > last, "{mine} points gives {now}, not above {last}");
            last = now;
        }
    }

    #[test]
    fn finished_games_are_certain() {
        assert_eq!(chances(&[210, 205, 10]), vec![1.0, 0.0, 0.0]);
        assert_eq!(chances(&[210, 210, 10]), vec![0.5, 0.5, 0.0]);
    }
}
