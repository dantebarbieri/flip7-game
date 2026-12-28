//! Bots that look a few cards ahead with exact odds.

use rand::Rng;

use super::common::{best_by, hit_margin, rivals, sensible_target, trailer};
use super::simple::description;
use crate::card::Card;
use crate::odds::{Hand, Outlook};
use crate::race::RaceModel;
use crate::strategy::{Complexity, Strategy, StrategyDescription, StrategyView};

const DEPTH: usize = 2;

/// Maximizes the average round score.
pub struct AccountantStrategy;

impl Strategy for AccountantStrategy {
    fn name(&self) -> &str {
        "Accountant"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Squeezes the most points, on average, out of every round.",
            Complexity::Medium,
            "Counts every card that has been played. Weighs the points it could \
             lose against the points it could gain, looking two cards ahead, and \
             hits if that is worth more on average.",
            "Keeps Flip Three while it is unlikely to bust, otherwise gives it to \
             whoever is most likely to. Freezes a high-scoring player before their \
             round gets going.",
            &[
                "Best long-run average of any bot",
                "Smells a Flip 7 two cards away",
            ],
            &[
                "Plays for points, not for the win: it will calmly bank 30 while \
               someone else sits on 210",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        hit_margin(view, DEPTH, &f64::from) > 0.0
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        sensible_target(view, card, options)
    }
}

/// Maximizes the chance of winning the race, one line at a time.
pub struct RacerStrategy;

impl RacerStrategy {
    /// Points an unfinished rival is assumed to end the round with, at least.
    const PAR: i32 = 18;

    /// Totals the others are expected to have after this round.
    fn expected_totals(view: &StrategyView) -> Vec<i32> {
        (0..view.table.num_players())
            .map(|p| {
                let score = view.round_score(p);
                let score = if view.table.lines[p].is_active() {
                    score.max(Self::PAR)
                } else {
                    score
                };
                view.table.totals[p] + score
            })
            .collect()
    }

    fn worth(view: &StrategyView, totals: &[i32], player: usize, score: i32) -> f64 {
        let mut totals = totals.to_vec();
        totals[player] = view.table.totals[player] + score;
        RaceModel::get().win_chance(&totals, view.me, view.rules.target_score())
    }
}

impl Strategy for RacerStrategy {
    fn name(&self) -> &str {
        "Racer"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Watches the scoreboard as closely as the cards.",
            Complexity::High,
            "Counts cards and looks ahead like the Accountant, but asks what each result does to \
             its chance of winning the race to 200. Plays it safe when ahead and \
             takes long shots when it has to.",
            "Tries each player in turn and picks the one whose bad luck, or its \
             own good luck, helps its chances most.",
            &[
                "Never settles for a score that is certain to lose",
                "Knows when a small, sure gain is enough",
            ],
            &["Guesses roughly what players still in the round will end up with"],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        let totals = Self::expected_totals(view);
        // Look the scores up once: the look-ahead asks for them many times.
        let worth: Vec<f64> = (0..=200)
            .map(|score| Self::worth(view, &totals, view.me, score))
            .collect();
        hit_margin(view, DEPTH, &|score| worth[(score as usize).min(200)]) > 0.0
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        let totals = Self::expected_totals(view);
        match card {
            Card::Freeze => best_by(&rivals(view, options), |p| {
                Self::worth(view, &totals, p, view.round_score(p))
            }),
            Card::FlipThree => best_by(options, |p| {
                let worth: Vec<f64> = (0..=200)
                    .map(|score| Self::worth(view, &totals, p, score))
                    .collect();
                let outlook = Outlook {
                    rules: &**view.rules,
                    worth: &|score| worth[(score as usize).min(200)],
                    bust: worth[0],
                    alone: false,
                };
                let hand = Hand::of(&view.table.lines[p]);
                let mut pool = *view.table.draw_pool();
                let after = outlook.forced(&hand, &mut pool, view.rules.flip_three_draws());
                let par = (totals[p] - view.table.totals[p]).max(0) as usize;
                after - worth[par.min(200)]
            }),
            _ => trailer(view, options),
        }
    }
}
