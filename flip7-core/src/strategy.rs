use std::sync::Arc;

use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::card::Card;
use crate::line::Line;
use crate::rules::Rules;
use crate::table::PublicTable;

/// What a strategy may look at: its own seat number and the visible table.
/// The deck order and the game seed are not in here to be found.
#[derive(Clone, Copy)]
pub struct StrategyView<'a> {
    pub me: usize,
    pub table: &'a PublicTable,
    pub rules: &'a Arc<dyn Rules>,
}

impl StrategyView<'_> {
    pub fn my_line(&self) -> &Line {
        &self.table.lines[self.me]
    }

    /// Points `player` would bank by stopping now.
    pub fn round_score(&self, player: usize) -> i32 {
        self.rules.score(&self.table.lines[player]).total
    }

    /// Banked total plus the points on the table.
    pub fn projected_total(&self, player: usize) -> i32 {
        self.table.totals[player] + self.round_score(player)
    }

    /// Whether everyone else is out of the round.
    pub fn is_alone(&self) -> bool {
        self.table.active_players().all(|p| p == self.me)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Complexity {
    Trivial,
    Low,
    Medium,
    High,
}

/// Plain-language account of a strategy, kept beside its code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StrategyDescription {
    pub name: String,
    pub summary: String,
    pub complexity: Complexity,
    /// How it decides to hit or stay.
    pub hit_or_stay: String,
    /// How it picks targets for Freeze, Flip Three and a spare Second Chance.
    pub targets: String,
    pub strengths: Vec<String>,
    pub weaknesses: Vec<String>,
}

/// A way of playing. Randomness must come from the `rng` passed in, so that a
/// game can be reproduced.
pub trait Strategy: Send + Sync {
    fn name(&self) -> &str;

    fn describe(&self) -> StrategyDescription;

    /// True to hit, false to stay. Only asked when staying is allowed.
    fn wants_hit(&self, view: &StrategyView, rng: &mut dyn Rng) -> bool;

    /// Pick one of `options` to receive `card`. There are always at least two.
    fn choose_target(
        &self,
        view: &StrategyView,
        card: Card,
        options: &[usize],
        rng: &mut dyn Rng,
    ) -> usize;
}
