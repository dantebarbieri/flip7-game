//! The strongest bot: plays the rest of the round out many times.

use rand::{Rng, SeedableRng};

use super::common::{best_by, rivals};
use super::simple::description;
use crate::card::{Card, CardCounts};
use crate::line::Line;
use crate::race::RaceModel;
use crate::strategy::{Complexity, Strategy, StrategyDescription, StrategyView};
use crate::table::{ActionNeeded, PlayerAction, Table};

/// Deals the unseen cards at random, plays the round out for each choice, and
/// keeps the choice that wins the game most often.
pub struct StrategistStrategy {
    /// Most playouts per choice. Clear decisions stop much sooner.
    pub playouts: usize,
}

impl Default for StrategistStrategy {
    fn default() -> Self {
        Self { playouts: 200 }
    }
}

impl StrategistStrategy {
    /// Playouts between checks for choices that have fallen behind.
    const BATCH: usize = 50;
    /// How many standard errors behind the best a choice must be to be dropped.
    const CLEAR: f64 = 3.0;

    /// Index of the action that wins most often. Every action faces the same
    /// imagined decks, so that luck cancels out of the comparison.
    fn best(&self, view: &StrategyView, actions: &[PlayerAction], rng: &mut dyn Rng) -> usize {
        let mut rng = chacha20::ChaCha8Rng::seed_from_u64(rng.next_u64());
        let mut deal = Table::imagine(view.rules.clone(), view.table, &mut rng);
        let mut game = deal.clone();
        let mut results: Vec<Vec<f64>> = vec![Vec::with_capacity(self.playouts); actions.len()];
        let mut running: Vec<usize> = (0..actions.len()).collect();
        let sum = |results: &[f64]| results.iter().sum::<f64>();
        for playout in 1..=self.playouts {
            deal.reimagine(view.table);
            for &i in &running {
                game.reimagine_like(view.table, &deal);
                game.apply(actions[i])
                    .expect("only legal actions are tried");
                play_out(&mut game);
                results[i].push(RaceModel::get().win_chance(
                    &game.public().totals,
                    view.me,
                    view.rules.target_score(),
                ));
            }
            if playout % Self::BATCH == 0 {
                let best = best_by(&running, |i| sum(&results[i]));
                running.retain(|&i| i == best || !clearly_worse(&results[i], &results[best]));
                if running.len() == 1 {
                    break;
                }
            }
        }
        best_by(&running, |i| sum(&results[i]))
    }
}

/// Paired comparison of two choices over the same decks.
fn clearly_worse(this: &[f64], best: &[f64]) -> bool {
    let n = this.len() as f64;
    let gaps = || best.iter().zip(this).map(|(b, t)| b - t);
    let mean = gaps().sum::<f64>() / n;
    let variance = gaps().map(|gap| (gap - mean).powi(2)).sum::<f64>() / (n - 1.0);
    mean > StrategistStrategy::CLEAR * (variance / n).sqrt()
}

impl Strategy for StrategistStrategy {
    fn name(&self) -> &str {
        "Strategist"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Imagines the rest of the round hundreds of times before every move.",
            Complexity::High,
            "Counts every card that has been played, shuffles the ones it has not \
             seen, plays the round out for everyone \
             with and without another card, and picks whichever wins the game more \
             often. It never sees the real deck order.",
            "Tries the card on every player the same way.",
            &[
                "Accounts for what the others are likely to do next",
                "Uses Freeze and Flip Three where they change the game most",
            ],
            &[
                "Assumes everyone else plays the odds",
                "Cannot beat bad luck: nobody can in this game",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, rng: &mut dyn Rng) -> bool {
        self.best(view, &[PlayerAction::Hit, PlayerAction::Stay], rng) == 0
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        _card: Card,
        options: &[usize],
        rng: &mut dyn Rng,
    ) -> usize {
        let actions: Vec<PlayerAction> = options
            .iter()
            .map(|&target| PlayerAction::ChooseTarget { target })
            .collect();
        options[self.best(view, &actions, rng)]
    }
}

/// Finish the round with quick, sound play from every seat.
pub(crate) fn play_out(game: &mut Table) {
    loop {
        let rules = game.shared_rules();
        let table = game.public();
        let view = |me| StrategyView {
            me,
            table,
            rules: &rules,
        };
        let action = match game.action_needed() {
            ActionNeeded::HitOrStay { player, can_stay } => {
                if !can_stay || quick_hit(&view(player)) {
                    PlayerAction::Hit
                } else {
                    PlayerAction::Stay
                }
            }
            ActionNeeded::ChooseTarget {
                player,
                card,
                options,
            } => PlayerAction::ChooseTarget {
                target: quick_target(&view(player), card, &options),
            },
            ActionNeeded::RoundOver { .. } | ActionNeeded::GameOver { .. } => return,
        };
        game.apply(action).expect("playouts are legal");
    }
}

/// Hit if one more card gains more than it risks, and never stop on a score
/// that has already lost.
fn quick_hit(view: &StrategyView) -> bool {
    let line = view.my_line();
    if line.has_second_chance() {
        return true;
    }
    let mine = view.table.totals[view.me] + view.round_score(view.me);
    let (mut to_beat, mut rivals_left) = (0, false);
    for player in (0..view.table.num_players()).filter(|&p| p != view.me) {
        if view.table.lines[player].is_active() {
            rivals_left = true;
        } else {
            to_beat = to_beat.max(view.projected_total(player));
        }
    }
    let target = view.rules.target_score();
    if to_beat >= target && mine <= to_beat {
        return true;
    }
    if !rivals_left && mine >= target {
        return false;
    }
    one_card_margin(line, view.table.draw_pool(), view.round_score(view.me)) > 0
}

/// Points gained minus points lost over every card that could come next.
fn one_card_margin(line: &Line, pool: &CardCounts, at_stake: i32) -> i32 {
    let mask = line.number_mask();
    let double = if line.has(Card::TimesTwo) { 2 } else { 1 };
    let bonus = if mask.count_ones() == 6 { 15 } else { 0 };
    pool.iter()
        .map(|(card, count)| {
            let gain = match card {
                Card::Number(n) if mask & 1 << n != 0 => -at_stake,
                Card::Number(n) => i32::from(n) * double + bonus,
                Card::Plus(p) => i32::from(p),
                Card::TimesTwo => line.number_sum(),
                Card::Freeze | Card::FlipThree | Card::SecondChance => 0,
            };
            gain * count as i32
        })
        .sum()
}

fn quick_target(view: &StrategyView, card: Card, options: &[usize]) -> usize {
    let held = |p: usize| view.table.lines[p].unique_numbers();
    match card {
        Card::Freeze => best_by(&rivals(view, options), |p| {
            f64::from(view.table.totals[p] - view.round_score(p))
        }),
        Card::FlipThree if held(view.me) <= 1 && options.contains(&view.me) => view.me,
        Card::FlipThree => best_by(&rivals(view, options), |p| {
            let safe = view.table.lines[p].has_second_chance();
            let danger = if safe { 0 } else { held(p) };
            danger as f64 * 100.0 + f64::from(view.projected_total(p))
        }),
        _ => best_by(&rivals(view, options), |p| {
            -f64::from(view.projected_total(p))
        }),
    }
}
