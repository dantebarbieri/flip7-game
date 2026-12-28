//! Target choices and small calculations shared by several strategies.

use rand::Rng;

use crate::card::Card;
use crate::odds::{Hand, Outlook, flip_three_bust_chance};
use crate::strategy::StrategyView;

pub fn pick<T: Copy>(options: &[T], rng: &mut dyn Rng) -> T {
    options[rng.next_u32() as usize % options.len()]
}

/// The option with the highest value. The first wins a tie.
pub fn best_by(options: &[usize], mut value: impl FnMut(usize) -> f64) -> usize {
    let mut best = (options[0], f64::NEG_INFINITY);
    for &option in options {
        let value = value(option);
        if value > best.1 {
            best = (option, value);
        }
    }
    best.0
}

/// Options other than me, or everything if I am the only one.
pub fn rivals(view: &StrategyView, options: &[usize]) -> Vec<usize> {
    let others: Vec<usize> = options.iter().copied().filter(|&p| p != view.me).collect();
    if others.is_empty() {
        options.to_vec()
    } else {
        others
    }
}

/// The rival who would be furthest ahead if the round ended now.
pub fn leader(view: &StrategyView, options: &[usize]) -> usize {
    best_by(&rivals(view, options), |p| {
        f64::from(view.projected_total(p))
    })
}

/// The rival furthest behind, who can best be trusted with a gift.
pub fn trailer(view: &StrategyView, options: &[usize]) -> usize {
    best_by(&rivals(view, options), |p| {
        -f64::from(view.projected_total(p))
    })
}

/// Chance that my next card busts me.
pub fn my_bust_chance(view: &StrategyView) -> f64 {
    crate::odds::draw_odds(view.my_line(), view.table.draw_pool(), &**view.rules).bust_chance()
}

/// Expected points gained by the best plan that starts with a hit, minus
/// stopping now. `worth` turns a round score into whatever is being maximized.
pub fn hit_margin(view: &StrategyView, depth: usize, worth: &dyn Fn(i32) -> f64) -> f64 {
    let hand = Hand::of(view.my_line());
    let outlook = Outlook {
        rules: &**view.rules,
        worth,
        bust: worth(0),
        alone: view.is_alone(),
    };
    let mut pool = *view.table.draw_pool();
    outlook.hit(&hand, &mut pool, depth) - outlook.stay(&hand)
}

/// Sound targets for someone who thinks in round points: use a card on myself
/// when it helps me more than it hurts the best target.
pub fn sensible_target(view: &StrategyView, card: Card, options: &[usize]) -> usize {
    let pool = view.table.draw_pool();
    match card {
        // Freezing denies whatever the target would still have gained. That is
        // most for someone with few cards, and matters most near the top.
        Card::Freeze => best_by(&rivals(view, options), |p| {
            f64::from(view.table.totals[p]) - f64::from(view.round_score(p))
        }),
        Card::FlipThree => best_by(options, |p| {
            let risk = flip_three_bust_chance(&view.table.lines[p], pool, &**view.rules);
            if p == view.me {
                // Three free cards are good while a bust is unlikely.
                0.45 - risk
            } else {
                risk - 0.55 + f64::from(view.projected_total(p)) / 1000.0
            }
        }),
        _ => trailer(view, options),
    }
}
