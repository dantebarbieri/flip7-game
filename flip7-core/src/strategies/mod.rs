pub mod common;
mod grandmaster;
pub use grandmaster::Grandmaster;
pub(crate) use grandmaster::policy as grandmaster_policy;
mod lookahead;
mod simple;
pub(crate) mod strategist;

pub use lookahead::{AccountantStrategy, RacerStrategy};
pub use simple::{
    BankerStrategy, BullyStrategy, DaredevilStrategy, RandomStrategy, ThreeCardStrategy,
    WorrierStrategy,
};
pub use strategist::StrategistStrategy;

use crate::strategy::Strategy;

/// The original unrestricted pool. Its ordering determines calibration deals.
pub fn all_strategies() -> Vec<Box<dyn Strategy>> {
    vec![
        Box::new(RandomStrategy),
        Box::new(DaredevilStrategy),
        Box::new(WorrierStrategy),
        Box::new(ThreeCardStrategy),
        Box::new(BullyStrategy),
        Box::new(BankerStrategy::default()),
        Box::new(AccountantStrategy),
        Box::new(RacerStrategy),
        Box::new(StrategistStrategy::default()),
    ]
}

pub fn playable_strategies() -> Vec<Box<dyn Strategy>> {
    let mut bots = all_strategies();
    bots.push(Box::new(Grandmaster));
    bots
}

pub fn supported(name: &str, players: usize, rules: &str) -> bool {
    name != "Grandmaster" || (players == 2 && rules == "Standard")
}

pub fn strategy_by_name(name: &str) -> Option<Box<dyn Strategy>> {
    if name == "Grandmaster" {
        return Some(Box::new(Grandmaster));
    }
    all_strategies().into_iter().find(|s| s.name() == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn descriptions_match_and_names_are_unique() {
        let all = playable_strategies();
        for strategy in &all {
            let description = strategy.describe();
            assert_eq!(description.name, strategy.name());
            assert!(!description.summary.is_empty());
            assert!(!description.strengths.is_empty() && !description.weaknesses.is_empty());
            assert_eq!(
                all.iter().filter(|s| s.name() == strategy.name()).count(),
                1
            );
            assert!(strategy_by_name(strategy.name()).is_some());
        }
        assert!(strategy_by_name("Nobody").is_none());
    }
}
