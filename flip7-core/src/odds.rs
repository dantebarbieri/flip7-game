//! Exact odds of the next card, and a short look-ahead built on them.
//!
//! These use the composition of the deck, which anyone who has watched every
//! card can work out, and never its order.

use serde::{Deserialize, Serialize};

use crate::card::{Card, CardCounts};
use crate::line::Line;
use crate::rules::Rules;

/// Chances for the next card, for one player.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DrawOdds {
    /// Cards the next draw could be.
    pub cards: usize,
    /// How many of them would bust the player.
    pub busts: usize,
    /// How many duplicates a Second Chance would absorb.
    pub saves: usize,
    /// How many would complete a Flip 7.
    pub flip_sevens: usize,
}

impl DrawOdds {
    pub fn bust_chance(&self) -> f64 {
        if self.cards == 0 {
            0.0
        } else {
            self.busts as f64 / self.cards as f64
        }
    }
}

pub fn draw_odds(line: &Line, pool: &CardCounts, rules: &dyn Rules) -> DrawOdds {
    let mask = line.number_mask();
    let (mut duplicates, mut fresh) = (0, 0);
    for n in 0..=12u8 {
        let count = pool.get(Card::Number(n));
        if mask & 1 << n != 0 {
            duplicates += count;
        } else {
            fresh += count;
        }
    }
    let saved = line.has_second_chance();
    DrawOdds {
        cards: pool.total(),
        busts: if saved { 0 } else { duplicates },
        saves: if saved { duplicates } else { 0 },
        flip_sevens: if line.unique_numbers() + 1 == rules.numbers_to_flip() {
            fresh
        } else {
            0
        },
    }
}

/// A line boiled down to what future draws depend on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hand {
    pub mask: u16,
    pub numbers: i32,
    pub plus: i32,
    pub doubled: bool,
    pub second_chance: bool,
}

impl Hand {
    pub fn of(line: &Line) -> Self {
        Self {
            mask: line.number_mask(),
            numbers: line.number_sum(),
            plus: line.plus_sum(),
            doubled: line.has(Card::TimesTwo),
            second_chance: line.has_second_chance(),
        }
    }

    pub fn count(&self) -> usize {
        self.mask.count_ones() as usize
    }

    fn points(&self) -> i32 {
        self.numbers * if self.doubled { 2 } else { 1 } + self.plus
    }
}

/// What the look-ahead is trying to maximize.
pub struct Outlook<'a> {
    pub rules: &'a dyn Rules,
    /// Worth of ending the round with a score.
    pub worth: &'a dyn Fn(i32) -> f64,
    /// Worth of busting. Separate from `worth(0)` so that the same code can
    /// compute the chance of a bust.
    pub bust: f64,
    /// Nobody else is active, so every action card is the player's own.
    pub alone: bool,
}

impl Outlook<'_> {
    pub fn stay(&self, hand: &Hand) -> f64 {
        (self.worth)(hand.points())
    }

    /// Worth of hitting once and then playing on well for up to `depth - 1`
    /// more cards.
    pub fn hit(&self, hand: &Hand, pool: &mut CardCounts, depth: usize) -> f64 {
        let flip_three = if self.alone && pool.get(Card::FlipThree) > 0 {
            self.forced(hand, pool, self.rules.flip_three_draws())
        } else {
            self.stay(hand)
        };
        self.hit_inner(hand, pool, depth, flip_three)
    }

    fn hit_inner(&self, hand: &Hand, pool: &mut CardCounts, depth: usize, flip_three: f64) -> f64 {
        self.average(hand, pool, flip_three, &mut |next, pool| {
            let stay = self.stay(next);
            if depth <= 1 {
                stay
            } else {
                stay.max(self.hit_inner(next, pool, depth - 1, flip_three))
            }
        })
    }

    /// Worth of being made to take `draws` cards and then stopping.
    pub fn forced(&self, hand: &Hand, pool: &mut CardCounts, draws: usize) -> f64 {
        if draws == 0 {
            return self.stay(hand);
        }
        self.average(hand, pool, f64::NAN, &mut |next, pool| {
            self.forced(next, pool, draws - 1)
        })
    }

    /// Average over the next card. `flip_three` is the worth of turning one up,
    /// or NaN to let it count as a blank.
    fn average(
        &self,
        hand: &Hand,
        pool: &mut CardCounts,
        flip_three: f64,
        then: &mut dyn FnMut(&Hand, &mut CardCounts) -> f64,
    ) -> f64 {
        let total = pool.total();
        if total == 0 {
            return self.stay(hand);
        }
        let mut sum = 0.0;
        for card in Card::ALL {
            let count = pool.get(card);
            if count == 0 {
                continue;
            }
            let mut next = *hand;
            let value = match card {
                Card::Number(n) if hand.mask & 1 << n != 0 => {
                    if hand.second_chance {
                        next.second_chance = false;
                        Some(None)
                    } else {
                        Some(Some(self.bust))
                    }
                }
                Card::Number(n) => {
                    next.mask |= 1 << n;
                    next.numbers += i32::from(n);
                    if next.count() == self.rules.numbers_to_flip() {
                        Some(Some((self.worth)(next.points() + self.rules.flip_bonus())))
                    } else {
                        Some(None)
                    }
                }
                Card::Plus(p) => {
                    next.plus += i32::from(p);
                    Some(None)
                }
                Card::TimesTwo => {
                    next.doubled = true;
                    Some(None)
                }
                Card::SecondChance => {
                    next.second_chance = true;
                    Some(None)
                }
                Card::FlipThree if !flip_three.is_nan() => Some(Some(flip_three)),
                Card::Freeze if !flip_three.is_nan() => Some(Some(self.stay(hand))),
                Card::Freeze | Card::FlipThree => None,
            };
            let value = match value {
                Some(Some(known)) => known,
                _ => {
                    pool.remove(card);
                    let value = then(&next, pool);
                    pool.add(card);
                    value
                }
            };
            sum += count as f64 * value;
        }
        sum / total as f64
    }
}

/// Chance that being made to take a Flip Three busts this line.
pub fn flip_three_bust_chance(line: &Line, pool: &CardCounts, rules: &dyn Rules) -> f64 {
    let outlook = Outlook {
        rules,
        worth: &|_| 0.0,
        bust: 1.0,
        alone: false,
    };
    let mut pool = *pool;
    outlook.forced(&Hand::of(line), &mut pool, rules.flip_three_draws())
}

/// Average round score after a Flip Three, counting a bust as zero.
pub fn flip_three_value(line: &Line, pool: &CardCounts, rules: &dyn Rules) -> f64 {
    let outlook = Outlook {
        rules,
        worth: &f64::from,
        bust: 0.0,
        alone: false,
    };
    let mut pool = *pool;
    outlook.forced(&Hand::of(line), &mut pool, rules.flip_three_draws())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::line::LineStatus;
    use crate::rules::StandardRules;

    fn cards(codes: &str) -> Vec<Card> {
        codes
            .split_whitespace()
            .map(|c| c.parse().unwrap())
            .collect()
    }

    fn line(codes: &str) -> Line {
        Line {
            cards: cards(codes),
            status: LineStatus::Active,
        }
    }

    #[test]
    fn odds_count_duplicates_and_saves() {
        let pool = CardCounts::of(&cards("12 12 5 +4"));
        let odds = draw_odds(&line("12 3"), &pool, &StandardRules);
        assert_eq!((odds.cards, odds.busts, odds.saves), (4, 2, 0));
        assert_eq!(odds.bust_chance(), 0.5);
        let odds = draw_odds(&line("12 3 second"), &pool, &StandardRules);
        assert_eq!((odds.busts, odds.saves), (0, 2));
        let odds = draw_odds(&line("12 3 4 6 7 8"), &pool, &StandardRules);
        assert_eq!(odds.flip_sevens, 1);
    }

    #[test]
    fn hit_value_is_the_average_over_the_pool() {
        let outlook = Outlook {
            rules: &StandardRules,
            worth: &f64::from,
            bust: 0.0,
            alone: false,
        };
        let hand = Hand::of(&line("10"));
        let mut pool = CardCounts::of(&cards("10 5 +4 x2"));
        // Bust, 15, 14 and 20.
        assert_eq!(outlook.hit(&hand, &mut pool, 1), 49.0 / 4.0);
        assert_eq!(pool.total(), 4);
    }

    #[test]
    fn flip_three_odds_on_a_tiny_deck() {
        // Any order of these three contains the 12.
        let pool = CardCounts::of(&cards("12 5 6"));
        let chance = flip_three_bust_chance(&line("12"), &pool, &StandardRules);
        assert!((chance - 1.0).abs() < 1e-12);
        let value = flip_three_value(&line("1"), &pool, &StandardRules);
        assert!((value - 24.0).abs() < 1e-12);
    }

    #[test]
    fn completing_seven_scores_the_bonus_and_stops() {
        let pool = CardCounts::of(&cards("7 1 1"));
        let six = line("1 2 3 4 5 6 second");
        // 7 first ends it on 43; a 1 first is saved, then 7 ends it or a 1 busts.
        let value = flip_three_value(&six, &pool, &StandardRules);
        let expected = 43.0 / 3.0 + 2.0 / 3.0 * (43.0 / 2.0);
        assert!((value - expected).abs() < 1e-12);
    }
}
