//! cargo run --release -p flip7-core --example review_calibration
use flip7_core::{InteractiveGame, PlayerAction, StandardRules, all_strategies, review::review};
use std::sync::Arc;

fn main() {
    let bots = all_strategies();
    for size in [2, 4, 7] {
        let mut losses = vec![Vec::new(); bots.len()];
        for trial in 0..(540 / size) {
            let lineup: Vec<_> = (0..size)
                .map(|i| (trial + i * [1, 2, 4, 5, 7, 8][trial / 9 % 6]) % bots.len())
                .collect();
            let mut game = InteractiveGame::new(
                Arc::new(StandardRules),
                lineup.iter().map(|&b| bots[b].name().to_owned()).collect(),
                (100000 * size + trial) as u64,
            )
            .unwrap();
            while !game.is_over() {
                let action = match game.action_needed().player() {
                    Some(p) => game.bot_action(&*bots[lineup[p]]).unwrap(),
                    None => PlayerAction::ContinueToNextRound,
                };
                game.apply_action(action).unwrap();
            }
            for (r, b) in review(&game.save()).unwrap().iter().zip(lineup) {
                if let Some(x) = r.loss() {
                    losses[b].push(x);
                }
            }
        }
        for (bot, l) in bots.iter().zip(losses) {
            let n = l.len() as f64;
            let mean = l.iter().sum::<f64>() / n;
            let sd = (l.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (n - 1.)).sqrt();
            println!("{size} {} {n} {mean:.3} {sd:.3}", bot.name());
        }
    }
}
