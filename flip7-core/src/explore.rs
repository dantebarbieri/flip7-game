//! What a pretend line is worth and how risky the next card is, for the rules
//! page. Uses the same scoring and odds as a game.

use serde::{Deserialize, Serialize};

use crate::card::{Card, CardCounts};
use crate::error::{Flip7Error, Result};
use crate::line::{Line, LineStatus};
use crate::odds::{DrawOdds, draw_odds, flip_three_bust_chance, flip_three_value};
use crate::rules::{Rules, ScoreBreakdown};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Exploration {
    /// The cards left in the line: a Second Chance and the duplicate it
    /// canceled are gone.
    #[serde(flatten)]
    pub line: Line,
    pub score: ScoreBreakdown,
    pub odds: DrawOdds,
    /// Chance that a Flip Three busts this line.
    pub flip_three_bust: f64,
    /// Average round score after taking one more card and then staying.
    pub hit_value: f64,
    /// Average round score after a Flip Three.
    pub flip_three_value: f64,
}

/// Take `cards` one by one from a full deck, stopping at a bust or a Flip 7.
/// Freeze and Flip Three cards only leave the deck.
pub fn explore(cards: &[Card], rules: &dyn Rules) -> Result<Exploration> {
    let mut pool = CardCounts::of(&rules.build_deck());
    let mut line = Line::default();
    for &card in cards {
        if pool.get(card) == 0 {
            return Err(Flip7Error::InvalidScriptedDeck { card });
        }
        if !line.is_active() {
            break;
        }
        pool.remove(card);
        match card {
            Card::Freeze | Card::FlipThree => {}
            Card::Number(n) if line.has_number(n) => {
                if let Some(at) = line.cards.iter().position(|&c| c == Card::SecondChance) {
                    line.cards.remove(at);
                } else {
                    line.cards.push(card);
                    line.status = LineStatus::Busted;
                }
            }
            _ => {
                line.cards.push(card);
                if line.unique_numbers() == rules.numbers_to_flip() {
                    line.status = LineStatus::FlippedSeven;
                }
            }
        }
    }
    let score = rules.score(&line);
    Ok(Exploration {
        score,
        odds: draw_odds(&line, &pool, rules),
        flip_three_bust: flip_three_bust_chance(&line, &pool, rules),
        hit_value: next_card_value(&line, &pool, rules),
        flip_three_value: flip_three_value(&line, &pool, rules),
        line,
    })
}

fn next_card_value(line: &Line, pool: &CardCounts, rules: &dyn Rules) -> f64 {
    let sum: f64 = pool
        .iter()
        .map(|(card, count)| {
            let duplicate = matches!(card, Card::Number(n) if line.has_number(n));
            let total = match card {
                _ if duplicate && !line.has_second_chance() => 0,
                Card::Freeze | Card::FlipThree => rules.score(line).total,
                _ if duplicate => rules.score(line).total,
                _ => {
                    let mut next = line.clone();
                    next.cards.push(card);
                    rules.score(&next).total
                }
            };
            count as f64 * f64::from(total)
        })
        .sum();
    sum / pool.total().max(1) as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::StandardRules;

    fn see(codes: &str) -> Exploration {
        let cards: Vec<Card> = codes
            .split_whitespace()
            .map(|c| c.parse().unwrap())
            .collect();
        explore(&cards, &StandardRules).unwrap()
    }

    #[test]
    fn one_high_card_is_riskier_than_two_low_ones() {
        let twelve = see("12");
        assert_eq!((twelve.odds.busts, twelve.odds.cards), (11, 93));
        let low = see("1 2");
        assert_eq!((low.odds.busts, low.odds.cards), (1, 92));
        assert!(see("12 11 10").flip_three_bust > twelve.flip_three_bust);
    }

    #[test]
    fn a_duplicate_busts_unless_covered() {
        let bust = see("12 5 12");
        assert_eq!(
            (bust.line.status, bust.score.total),
            (LineStatus::Busted, 0)
        );
        let saved = see("12 second 12");
        assert_eq!(saved.line.cards, [Card::Number(12)]);
        assert_eq!((saved.odds.busts, saved.odds.saves), (10, 0));
        assert_eq!(see("12 second").odds.saves, 11);
    }

    #[test]
    fn seven_numbers_stop_the_line_and_score_the_bonus() {
        let seven = see("1 2 3 4 5 6 7 8");
        assert_eq!(seven.line.status, LineStatus::FlippedSeven);
        assert_eq!(seven.score.total, 28 + 15);
    }

    #[test]
    fn refuses_cards_the_deck_does_not_have() {
        assert!(explore(&[Card::Number(1); 2], &StandardRules).is_err());
    }
}
