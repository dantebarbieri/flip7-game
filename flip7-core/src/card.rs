use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::Flip7Error;

/// One card. Serialized as a short code: `"0"` to `"12"`, `"+2"` to `"+10"`,
/// `"x2"`, `"freeze"`, `"flip3"` and `"second"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Card {
    Number(u8),
    /// Bonus points: 2, 4, 6, 8 or 10.
    Plus(u8),
    TimesTwo,
    Freeze,
    FlipThree,
    SecondChance,
}

/// Number of distinct card faces.
pub const NUM_KINDS: usize = 22;

impl Card {
    /// Every distinct face, in [`Card::kind`] order.
    pub const ALL: [Card; NUM_KINDS] = [
        Card::Number(0),
        Card::Number(1),
        Card::Number(2),
        Card::Number(3),
        Card::Number(4),
        Card::Number(5),
        Card::Number(6),
        Card::Number(7),
        Card::Number(8),
        Card::Number(9),
        Card::Number(10),
        Card::Number(11),
        Card::Number(12),
        Card::Plus(2),
        Card::Plus(4),
        Card::Plus(6),
        Card::Plus(8),
        Card::Plus(10),
        Card::TimesTwo,
        Card::Freeze,
        Card::FlipThree,
        Card::SecondChance,
    ];

    /// Index of this face in [`Card::ALL`].
    pub fn kind(self) -> usize {
        match self {
            Card::Number(n) => n as usize,
            Card::Plus(p) => 12 + p as usize / 2,
            Card::TimesTwo => 18,
            Card::Freeze => 19,
            Card::FlipThree => 20,
            Card::SecondChance => 21,
        }
    }
}

impl fmt::Display for Card {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Card::Number(n) => write!(f, "{n}"),
            Card::Plus(p) => write!(f, "+{p}"),
            Card::TimesTwo => f.write_str("x2"),
            Card::Freeze => f.write_str("freeze"),
            Card::FlipThree => f.write_str("flip3"),
            Card::SecondChance => f.write_str("second"),
        }
    }
}

impl From<Card> for String {
    fn from(card: Card) -> String {
        card.to_string()
    }
}

impl FromStr for Card {
    type Err = Flip7Error;

    fn from_str(code: &str) -> Result<Self, Self::Err> {
        Card::ALL
            .into_iter()
            .find(|card| card.to_string() == code)
            .ok_or_else(|| Flip7Error::UnknownCard(code.to_string()))
    }
}

impl TryFrom<String> for Card {
    type Error = Flip7Error;

    fn try_from(code: String) -> Result<Self, Self::Error> {
        code.parse()
    }
}

/// How many of each face are in some pile, indexed by [`Card::kind`]. Says
/// nothing about their order, so it is safe to show for a face-down pile whose
/// contents can be worked out from the cards already seen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CardCounts([u8; NUM_KINDS]);

impl CardCounts {
    pub fn of(cards: &[Card]) -> Self {
        let mut counts = Self::default();
        for &card in cards {
            counts.add(card);
        }
        counts
    }

    pub fn get(&self, card: Card) -> usize {
        self.0[card.kind()] as usize
    }

    pub fn add(&mut self, card: Card) {
        self.0[card.kind()] += 1;
    }

    /// Remove one copy. Panics if there is none, which would mean the engine
    /// lost track of a card.
    pub fn remove(&mut self, card: Card) {
        let count = &mut self.0[card.kind()];
        *count = count
            .checked_sub(1)
            .expect("removed a card not in the pile");
    }

    pub fn total(&self) -> usize {
        self.0.iter().map(|&c| c as usize).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.0.iter().all(|&c| c == 0)
    }

    pub fn clear(&mut self) {
        self.0 = [0; NUM_KINDS];
    }

    /// Faces present in the pile with their counts.
    pub fn iter(&self) -> impl Iterator<Item = (Card, usize)> + '_ {
        Card::ALL
            .into_iter()
            .zip(self.0)
            .filter(|&(_, count)| count > 0)
            .map(|(card, count)| (card, count as usize))
    }

    /// Append every card in canonical (unshuffled) order.
    pub fn write_cards(&self, out: &mut Vec<Card>) {
        for (card, count) in self.iter() {
            out.extend(std::iter::repeat_n(card, count));
        }
    }
}

/// The 94-card deck: n copies of each number from 1 to 12, one 0, three of each
/// action card and one of each score modifier.
pub fn standard_deck() -> Vec<Card> {
    let mut deck = Vec::with_capacity(94);
    for card in Card::ALL {
        let copies = match card {
            Card::Number(0) => 1,
            Card::Number(n) => n as usize,
            Card::Plus(_) | Card::TimesTwo => 1,
            Card::Freeze | Card::FlipThree | Card::SecondChance => 3,
        };
        deck.extend(std::iter::repeat_n(card, copies));
    }
    deck
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deck_matches_the_rulebook() {
        let deck = standard_deck();
        assert_eq!(deck.len(), 94);
        let numbers = deck.iter().filter(|c| matches!(c, Card::Number(_)));
        assert_eq!(numbers.count(), 79);
        let counts = CardCounts::of(&deck);
        assert_eq!(counts.get(Card::Number(0)), 1);
        assert_eq!(counts.get(Card::Number(1)), 1);
        assert_eq!(counts.get(Card::Number(12)), 12);
        assert_eq!(counts.get(Card::Freeze), 3);
        assert_eq!(counts.get(Card::FlipThree), 3);
        assert_eq!(counts.get(Card::SecondChance), 3);
        for plus in [2, 4, 6, 8, 10] {
            assert_eq!(counts.get(Card::Plus(plus)), 1);
        }
        assert_eq!(counts.get(Card::TimesTwo), 1);
    }

    #[test]
    fn kinds_and_codes_round_trip() {
        for (i, card) in Card::ALL.into_iter().enumerate() {
            assert_eq!(card.kind(), i);
            let json = serde_json::to_string(&card).unwrap();
            assert_eq!(serde_json::from_str::<Card>(&json).unwrap(), card);
        }
        assert!("13".parse::<Card>().is_err());
        assert!("+3".parse::<Card>().is_err());
    }

    #[test]
    fn counts_expand_back_to_the_same_cards() {
        let deck = standard_deck();
        let mut out = Vec::new();
        CardCounts::of(&deck).write_cards(&mut out);
        assert_eq!(out, deck);
    }
}
