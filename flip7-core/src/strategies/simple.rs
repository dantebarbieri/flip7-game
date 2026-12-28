//! Bots with one simple idea each.

use rand::Rng;

use super::common::{best_by, leader, my_bust_chance, pick, rivals, trailer};
use crate::card::Card;
use crate::odds::flip_three_bust_chance;
use crate::strategy::{Complexity, Strategy, StrategyDescription, StrategyView};

pub(super) fn description(
    name: &str,
    summary: &str,
    complexity: Complexity,
    hit_or_stay: &str,
    targets: &str,
    strengths: &[&str],
    weaknesses: &[&str],
) -> StrategyDescription {
    let list = |items: &[&str]| items.iter().map(|s| s.to_string()).collect();
    StrategyDescription {
        name: name.to_string(),
        summary: summary.to_string(),
        complexity,
        hit_or_stay: hit_or_stay.to_string(),
        targets: targets.to_string(),
        strengths: list(strengths),
        weaknesses: list(weaknesses),
    }
}

/// Flips a coin for everything.
pub struct RandomStrategy;

impl Strategy for RandomStrategy {
    fn name(&self) -> &str {
        "Random"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Flips a coin for every decision.",
            Complexity::Trivial,
            "Hits half the time, whatever is on the table.",
            "Anyone still in the round, itself included.",
            &["Impossible to predict"],
            &["Often stops on a single card, and freezes itself"],
        )
    }

    fn wants_hit(&self, _view: &StrategyView, rng: &mut dyn Rng) -> bool {
        rng.next_u32() & 1 == 0
    }

    fn choose_target(
        &self,
        _view: &StrategyView,
        _card: Card,
        options: &[usize],
        rng: &mut dyn Rng,
    ) -> usize {
        pick(options, rng)
    }
}

/// Never stays.
pub struct DaredevilStrategy;

impl Strategy for DaredevilStrategy {
    fn name(&self) -> &str {
        "Daredevil"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Never stays. It is Flip 7 or bust, every round.",
            Complexity::Trivial,
            "Always hits.",
            "Takes every Flip Three itself. Freezes whoever is leading.",
            &["Scores a huge round when a Flip 7 comes in"],
            &["Busts in most rounds and banks nothing"],
        )
    }

    fn wants_hit(&self, _view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        true
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        match card {
            Card::FlipThree if options.contains(&view.me) => view.me,
            Card::SecondChance => trailer(view, options),
            _ => leader(view, options),
        }
    }
}

/// Counts its own cards, nothing else.
pub struct ThreeCardStrategy;

impl ThreeCardStrategy {
    const CARDS: usize = 3;
}

impl Strategy for ThreeCardStrategy {
    fn name(&self) -> &str {
        "Three Card"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Takes three number cards and stops, every time.",
            Complexity::Trivial,
            "Hits until it has three number cards. Does not care which ones.",
            "Freezes the player with the most cards. Gives Flip Three to them too.",
            &["Rarely busts", "Very steady scores"],
            &[
                "Stops just as happily on 1, 2 and 3",
                "Never sees a Flip 7 unless someone makes it draw",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        view.my_line().unique_numbers() < Self::CARDS
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        if card == Card::SecondChance {
            return trailer(view, options);
        }
        best_by(&rivals(view, options), |p| {
            view.table.lines[p].unique_numbers() as f64
        })
    }
}

/// Stops at a fixed number of points.
pub struct BankerStrategy;

impl BankerStrategy {
    const POINTS: i32 = 25;
}

impl Strategy for BankerStrategy {
    fn name(&self) -> &str {
        "Banker"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Has a number in mind and banks as soon as it gets there.",
            Complexity::Low,
            "Hits until the round is worth 25 points, then stays. Always hits \
             with a Second Chance in hand.",
            "Freezes whoever would be furthest ahead. Keeps an early Flip Three, \
             otherwise gives it to the player holding the most cards.",
            &[
                "Close to the best fixed rule there is",
                "Easy to copy at the table",
            ],
            &[
                "Ignores the bust chance: a line of low cards is stopped too late or too early",
                "Plays the same at 0 points as at 199",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        view.my_line().has_second_chance() || view.round_score(view.me) < Self::POINTS
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        match card {
            Card::Freeze => leader(view, options),
            Card::FlipThree
                if view.my_line().unique_numbers() <= 1 && options.contains(&view.me) =>
            {
                view.me
            }
            Card::FlipThree => best_by(&rivals(view, options), |p| {
                view.table.lines[p].unique_numbers() as f64
            }),
            _ => trailer(view, options),
        }
    }
}

/// Stops at the first sign of danger.
pub struct WorrierStrategy;

impl WorrierStrategy {
    const LIMIT: f64 = 0.12;
}

impl Strategy for WorrierStrategy {
    fn name(&self) -> &str {
        "Worrier"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Counts every card, and still loses its nerve.",
            Complexity::Low,
            "Works out the exact chance of busting and stays once it passes 12%.",
            "Gives Flip Three to whoever is most likely to bust, never itself. \
             Freezes the leader.",
            &["Almost never busts", "Never turns down a safe card"],
            &[
                "Banks too little to win a race",
                "One high card is enough to scare it",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        my_bust_chance(view) <= Self::LIMIT
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        match card {
            Card::Freeze => leader(view, options),
            Card::FlipThree => best_by(&rivals(view, options), |p| {
                flip_three_bust_chance(&view.table.lines[p], view.table.draw_pool(), &**view.rules)
            }),
            _ => trailer(view, options),
        }
    }
}

/// Stops at a fixed chance of busting.
pub struct CounterStrategy;

impl CounterStrategy {
    const LIMIT: f64 = 0.27;
}

impl Strategy for CounterStrategy {
    fn name(&self) -> &str {
        "Counter"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Remembers every card and plays the exact odds.",
            Complexity::Medium,
            "Hits while the chance of busting is 27% or less, whatever is at stake.",
            "Keeps Flip Three while it is unlikely to bust, otherwise gives it to \
             whoever is most likely to. Freezes the leader.",
            &["Sees that the deck has run out of 12s, or is full of them"],
            &["Risks 40 points as readily as 10"],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        my_bust_chance(view) <= Self::LIMIT
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        super::common::sensible_target(view, card, options)
    }
}

/// Goes after the leader.
pub struct BullyStrategy;

impl BullyStrategy {
    const POINTS: i32 = 20;
}

impl Strategy for BullyStrategy {
    fn name(&self) -> &str {
        "Bully"
    }

    fn describe(&self) -> StrategyDescription {
        description(
            self.name(),
            "Plays the leader, not the cards.",
            Complexity::Low,
            "Stays at 20 points, but keeps hitting while the leader is still in \
             the round and ahead of it.",
            "Every Freeze and every Flip Three goes to the leader. A spare Second \
             Chance goes to whoever is last.",
            &["Makes life hard for whoever is winning"],
            &[
                "Wastes a Flip Three on a leader with no cards to lose",
                "Often helps a third player more than itself",
            ],
        )
    }

    fn wants_hit(&self, view: &StrategyView, _rng: &mut dyn Rng) -> bool {
        if view.my_line().has_second_chance() || view.round_score(view.me) < Self::POINTS {
            return true;
        }
        let everyone: Vec<usize> = (0..view.table.num_players()).collect();
        let target = leader(view, &everyone);
        view.table.lines[target].is_active()
            && view.projected_total(target) > view.projected_total(view.me)
            && view.my_line().unique_numbers() < 5
    }

    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        _rng: &mut dyn Rng,
    ) -> usize {
        match card {
            Card::SecondChance => trailer(view, options),
            _ => leader(view, options),
        }
    }
}
