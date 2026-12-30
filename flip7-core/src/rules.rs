use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::card::{Card, standard_deck};
use crate::line::{Line, LineStatus};

/// A round score, broken down the way the rulebook adds it up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ScoreBreakdown {
    /// Sum of the number cards.
    pub numbers: i32,
    /// 2 with an x2 card, otherwise 1.
    pub multiplier: i32,
    /// Sum of the + cards.
    pub plus: i32,
    /// Flip 7 bonus.
    pub bonus: i32,
    pub total: i32,
}

/// Everything that can differ between rule sets.
pub trait Rules: Send + Sync {
    fn name(&self) -> &str;

    fn min_players(&self) -> usize;

    fn max_players(&self) -> usize;

    fn build_deck(&self) -> Vec<Card>;

    /// Total that triggers the end of the game.
    fn target_score(&self) -> i32;

    /// How many different numbers end the round.
    fn numbers_to_flip(&self) -> usize;

    /// Points for reaching [`Rules::numbers_to_flip`].
    fn flip_bonus(&self) -> i32;

    /// How many cards a Flip Three makes its target take.
    fn flip_three_draws(&self) -> usize;

    /// Whether every round starts from a full, freshly shuffled deck. Otherwise
    /// the deck lasts until it runs out, and only the discards are shuffled.
    fn reshuffles_every_round(&self) -> bool;

    /// Whether a player with this line may stay.
    fn may_stay(&self, line: &Line) -> bool;

    /// What the line is worth, whatever the player's status except bust.
    fn score(&self, line: &Line) -> ScoreBreakdown;

    /// Seats that have won, given the totals after a complete round, or `None`
    /// if another round is needed.
    fn winners(&self, totals: &[i32]) -> Option<Vec<usize>>;
}

/// The published rules (Ruleset Edition 3.1), with ties settled by another
/// round as in the FAQ on Dized. See `docs/design.md`.
#[derive(Debug, Clone, Copy, Default)]
pub struct StandardRules;

impl Rules for StandardRules {
    fn name(&self) -> &str {
        "Standard"
    }

    fn min_players(&self) -> usize {
        2
    }

    fn max_players(&self) -> usize {
        8
    }

    fn build_deck(&self) -> Vec<Card> {
        standard_deck()
    }

    fn target_score(&self) -> i32 {
        200
    }

    fn numbers_to_flip(&self) -> usize {
        7
    }

    fn flip_bonus(&self) -> i32 {
        15
    }

    fn flip_three_draws(&self) -> usize {
        3
    }

    fn reshuffles_every_round(&self) -> bool {
        false
    }

    fn may_stay(&self, line: &Line) -> bool {
        !line.cards.is_empty()
    }

    fn score(&self, line: &Line) -> ScoreBreakdown {
        let multiplier = if line.has(Card::TimesTwo) { 2 } else { 1 };
        if line.status == LineStatus::Busted {
            return ScoreBreakdown {
                multiplier,
                ..Default::default()
            };
        }
        let numbers = line.number_sum();
        let plus = line.plus_sum();
        let bonus = if line.unique_numbers() >= self.numbers_to_flip() {
            self.flip_bonus()
        } else {
            0
        };
        ScoreBreakdown {
            numbers,
            multiplier,
            plus,
            bonus,
            total: numbers * multiplier + plus + bonus,
        }
    }

    fn winners(&self, totals: &[i32]) -> Option<Vec<usize>> {
        let best = *totals.iter().max()?;
        if best < self.target_score() {
            return None;
        }
        let leaders: Vec<usize> = (0..totals.len()).filter(|&p| totals[p] == best).collect();
        (leaders.len() == 1).then_some(leaders)
    }
}

/// The published rules, except that all the cards are shuffled together before
/// every round. Counting cards from one round to the next is then no help.
#[derive(Debug, Clone, Copy, Default)]
pub struct ReshuffleRules;

impl Rules for ReshuffleRules {
    fn name(&self) -> &str {
        "Reshuffle"
    }

    fn min_players(&self) -> usize {
        StandardRules.min_players()
    }

    fn max_players(&self) -> usize {
        StandardRules.max_players()
    }

    fn build_deck(&self) -> Vec<Card> {
        StandardRules.build_deck()
    }

    fn target_score(&self) -> i32 {
        StandardRules.target_score()
    }

    fn numbers_to_flip(&self) -> usize {
        StandardRules.numbers_to_flip()
    }

    fn flip_bonus(&self) -> i32 {
        StandardRules.flip_bonus()
    }

    fn flip_three_draws(&self) -> usize {
        StandardRules.flip_three_draws()
    }

    fn reshuffles_every_round(&self) -> bool {
        true
    }

    fn may_stay(&self, line: &Line) -> bool {
        StandardRules.may_stay(line)
    }

    fn score(&self, line: &Line) -> ScoreBreakdown {
        StandardRules.score(line)
    }

    fn winners(&self, totals: &[i32]) -> Option<Vec<usize>> {
        StandardRules.winners(totals)
    }
}

/// The rule set that calls itself `name`.
pub fn rules_by_name(name: &str) -> Option<Arc<dyn Rules>> {
    let all: [Arc<dyn Rules>; 2] = [Arc::new(StandardRules), Arc::new(ReshuffleRules)];
    all.into_iter().find(|rules| rules.name() == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(codes: &str) -> Line {
        Line {
            cards: codes
                .split_whitespace()
                .map(|c| c.parse().unwrap())
                .collect(),
            status: LineStatus::Active,
        }
    }

    fn total(codes: &str) -> i32 {
        StandardRules.score(&line(codes)).total
    }

    #[test]
    fn rulebook_scoring_examples() {
        assert_eq!(total("11 5 12 +4"), 32);
        assert_eq!(total("3 11 5 7 10"), 36);
        assert_eq!(total("3 11 5 7 10 x2"), 72);
        assert_eq!(total("3 11 5 7 10 +10"), 46);
        assert_eq!(total("3 11 5 7 10 9 4"), 64);
    }

    #[test]
    fn times_two_doubles_only_the_numbers() {
        assert_eq!(total("+10 3 11 5 x2 7 10 9 4"), 49 * 2 + 10 + 15);
        assert_eq!(total("x2"), 0);
        assert_eq!(total("x2 +8"), 8);
        assert_eq!(total("0 second"), 0);
    }

    #[test]
    fn busting_scores_nothing() {
        let mut busted = line("12 12 +10 x2");
        busted.status = LineStatus::Busted;
        assert_eq!(StandardRules.score(&busted).total, 0);
    }

    #[test]
    fn staying_needs_any_card() {
        assert!(!StandardRules.may_stay(&line("")));
        assert!(StandardRules.may_stay(&line("+2")));
        assert!(StandardRules.may_stay(&line("second")));
    }

    #[test]
    fn game_ends_with_a_single_leader_at_the_target() {
        assert_eq!(StandardRules.winners(&[199, 150]), None);
        assert_eq!(StandardRules.winners(&[200, 150]), Some(vec![0]));
        assert_eq!(StandardRules.winners(&[201, 230, 90]), Some(vec![1]));
        assert_eq!(StandardRules.winners(&[210, 210, 205]), None);
    }
}
