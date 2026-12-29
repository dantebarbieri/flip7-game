//! Print the round-score distribution used by `race.rs`: four Accountants,
//! who play the odds and ignore the scoreboard.

use std::sync::Arc;

use flip7_core::strategies::AccountantStrategy;
use flip7_core::{Simulator, StandardRules, Strategy};

fn main() {
    let entrants = (0..4)
        .map(|_| Box::new(AccountantStrategy) as Box<dyn Strategy>)
        .collect();
    let simulator = Simulator::new(Arc::new(StandardRules), entrants, 1);
    let mut halves = [0_u32; 72];
    let (mut sum, mut count) = (0_i64, 0_i64);
    for index in 0..4_000 {
        let history = simulator.history(index).expect("game plays");
        for result in history.rounds.iter().filter_map(|r| r.result.as_ref()) {
            for &score in &result.round_scores {
                halves[(score as usize / 2).min(70)] += 1;
                halves[(score as usize).div_ceil(2).min(70)] += 1;
                sum += i64::from(score);
                count += 1;
            }
        }
    }
    println!(
        "{count} round scores, average {:.2}",
        sum as f64 / count as f64
    );
    println!("{:?}", &halves[..71]);
}
