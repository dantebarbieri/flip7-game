//! How often do two bots make the same decision? Shows every bot the same
//! positions, taken from games between all of them, and prints the share of
//! hit-or-stay decisions (above the diagonal) and target choices (below) on
//! which each pair differs.

use std::sync::Arc;

use flip7_core::{
    ActionNeeded, InteractiveGame, PlayerAction, Simulator, StandardRules, all_strategies,
};

fn main() {
    let bots = all_strategies();
    let n = bots.len();
    let mut differ = vec![vec![0_u32; n]; n];
    let (mut turns, mut targets) = (0, 0);
    let mut hits = vec![0_u32; n];
    for group in 0..n {
        let seated = (0..4)
            .map(|i| all_strategies().swap_remove((group + 3 * i) % n))
            .collect();
        let simulator = Simulator::new(Arc::new(StandardRules), seated, 40 + group as u64 * 1000);
        for index in 0..40 {
            let history = simulator.history(index).expect("game plays");
            let mut start = history.clone();
            start.actions.clear();
            let mut game = InteractiveGame::replay(Arc::new(StandardRules), &start).expect("valid");
            for action in history.actions {
                let is_turn = match game.action_needed() {
                    ActionNeeded::HitOrStay { can_stay: true, .. } => true,
                    ActionNeeded::ChooseTarget { .. } => false,
                    _ => {
                        game.apply_action(action).expect("legal");
                        continue;
                    }
                };
                let answers: Vec<PlayerAction> = bots
                    .iter()
                    .map(|b| game.bot_action(&**b).expect("bot answers"))
                    .collect();
                if is_turn {
                    turns += 1;
                } else {
                    targets += 1;
                }
                for a in 0..n {
                    if is_turn {
                        hits[a] += u32::from(answers[a] == PlayerAction::Hit);
                    }
                    for b in 0..n {
                        let counts = if is_turn { a < b } else { a > b };
                        differ[a][b] += u32::from(counts && answers[a] != answers[b]);
                    }
                }
                game.apply_action(action).expect("legal");
            }
        }
    }
    println!("{turns} hit-or-stay decisions, {targets} target choices; % that differ");
    print!("{:12}", "");
    for bot in &bots {
        print!("{:>7}", &bot.name()[..bot.name().len().min(6)]);
    }
    println!("   hits");
    for a in 0..n {
        print!("{:12}", bots[a].name());
        for (b, &count) in differ[a].iter().enumerate() {
            let out_of = if a < b { turns } else { targets };
            if a == b {
                print!("{:>7}", "-");
            } else {
                print!("{:7.1}", 100.0 * f64::from(count) / f64::from(out_of));
            }
        }
        println!("{:6.0}%", 100.0 * f64::from(hits[a]) / f64::from(turns));
    }
}
