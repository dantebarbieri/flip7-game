//! How long each bot takes to decide, on one thread.

use std::sync::Arc;
use std::time::{Duration, Instant};

use flip7_core::{InteractiveGame, PlayerAction, StandardRules, all_strategies};

fn main() {
    for players in [4, 8] {
        println!("{players} players");
        for bot in all_strategies() {
            let (mut total, mut worst, mut count) = (Duration::ZERO, Duration::ZERO, 0);
            for seed in 0..5 {
                let names = vec![bot.name().to_string(); players];
                let mut game =
                    InteractiveGame::new(Arc::new(StandardRules), names, seed).expect("valid");
                while !game.is_over() && count < 3000 {
                    let action = match game.action_needed().player() {
                        None => PlayerAction::ContinueToNextRound,
                        Some(_) => {
                            let start = Instant::now();
                            let action = game.bot_action(&*bot).expect("bot answers");
                            let took = start.elapsed();
                            total += took;
                            worst = worst.max(took);
                            count += 1;
                            action
                        }
                    };
                    game.apply_action(action).expect("legal");
                }
            }
            println!(
                "  {:12} average {:>10.1?}  worst {:>10.1?}",
                bot.name(),
                total / count,
                worst
            );
        }
    }
}
