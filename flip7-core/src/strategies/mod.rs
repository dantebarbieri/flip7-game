pub mod common;
mod lookahead;
mod simple;
mod strategist;

pub use lookahead::{AccountantStrategy, RacerStrategy};
pub use simple::{
    BankerStrategy, BullyStrategy, CounterStrategy, DaredevilStrategy, RandomStrategy,
    ThreeCardStrategy, WorrierStrategy,
};
pub use strategist::StrategistStrategy;

use crate::strategy::Strategy;

/// Every bot, roughly from weakest to strongest.
pub fn all_strategies() -> Vec<Box<dyn Strategy>> {
    vec![
        Box::new(RandomStrategy),
        Box::new(DaredevilStrategy),
        Box::new(WorrierStrategy),
        Box::new(ThreeCardStrategy),
        Box::new(BullyStrategy),
        Box::new(BankerStrategy),
        Box::new(CounterStrategy),
        Box::new(AccountantStrategy),
        Box::new(RacerStrategy),
        Box::new(StrategistStrategy::default()),
    ]
}

pub fn strategy_by_name(name: &str) -> Option<Box<dyn Strategy>> {
    all_strategies().into_iter().find(|s| s.name() == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn descriptions_match_and_names_are_unique() {
        let all = all_strategies();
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
