use serde::{Deserialize, Serialize};

use crate::card::Card;

/// Where a player stands in the current round.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineStatus {
    /// Still drawing: may be offered a card and may be targeted.
    Active,
    Stayed,
    Frozen,
    Busted,
    FlippedSeven,
}

/// The cards face up in front of one player this round, in the order they
/// arrived. After a bust the duplicate is the last number card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Line {
    pub cards: Vec<Card>,
    pub status: LineStatus,
}

impl Default for Line {
    fn default() -> Self {
        Self {
            cards: Vec::with_capacity(12),
            status: LineStatus::Active,
        }
    }
}

impl Line {
    pub fn is_active(&self) -> bool {
        self.status == LineStatus::Active
    }

    pub fn numbers(&self) -> impl Iterator<Item = u8> + '_ {
        self.cards.iter().filter_map(|card| match card {
            Card::Number(n) => Some(*n),
            _ => None,
        })
    }

    /// Bit `n` is set when the line holds number `n`.
    pub fn number_mask(&self) -> u16 {
        self.numbers().fold(0, |mask, n| mask | 1 << n)
    }

    pub fn has_number(&self, n: u8) -> bool {
        self.numbers().any(|held| held == n)
    }

    /// How many different numbers the line holds.
    pub fn unique_numbers(&self) -> usize {
        self.number_mask().count_ones() as usize
    }

    pub fn number_sum(&self) -> i32 {
        self.numbers().map(i32::from).sum()
    }

    pub fn plus_sum(&self) -> i32 {
        self.cards
            .iter()
            .map(|card| match card {
                Card::Plus(p) => i32::from(*p),
                _ => 0,
            })
            .sum()
    }

    pub fn has(&self, card: Card) -> bool {
        self.cards.contains(&card)
    }

    pub fn has_second_chance(&self) -> bool {
        self.has(Card::SecondChance)
    }

    pub(crate) fn copy_from(&mut self, other: &Line) {
        self.cards.clone_from(&other.cards);
        self.status = other.status;
    }
}
