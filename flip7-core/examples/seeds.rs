//! Find a short game for the online browser test (`e2e-online.mjs`), in which
//! somebody has to give a card away in the middle of a Flip Three.
//!
//! Two people and a Banker play. The people bank at 25 points or more and give
//! every card to the last seat that may have it, as the test does. If a change
//! to the engine or the Banker breaks the test, run this and put the first seed
//! in the test.

use std::sync::Arc;

use flip7_core::table::Frame;
use flip7_core::{ActionNeeded, InteractiveGame, PlayerAction, StandardRules, strategy_by_name};

const ENOUGH: i32 = 25;

/// Rounds, actions, and the round of the choice, if there is one.
fn play(seed: u64) -> (usize, u64, Option<usize>) {
    let banker = strategy_by_name("Banker").expect("the Banker exists");
    let names = vec![String::from("Player"); 3];
    let mut game = InteractiveGame::new(Arc::new(StandardRules), names, seed).expect("valid");
    let mut choice = None;
    loop {
        let table = game.table();
        let action = match game.action_needed() {
            ActionNeeded::GameOver { result, .. } => {
                return (result.round_number, game.action_count(), choice);
            }
            ActionNeeded::RoundOver { .. } => PlayerAction::ContinueToNextRound,
            ActionNeeded::HitOrStay { player: 2, .. }
            | ActionNeeded::ChooseTarget { player: 2, .. } => {
                game.bot_action(&*banker).expect("bot answers")
            }
            ActionNeeded::HitOrStay { player, can_stay } => {
                if can_stay && game.rules().score(&table.lines[player]).total >= ENOUGH {
                    PlayerAction::Stay
                } else {
                    PlayerAction::Hit
                }
            }
            ActionNeeded::ChooseTarget { options, .. } => {
                let unfinished = |frame: &Frame| match frame {
                    Frame::FlipThree { remaining, .. } => *remaining > 0,
                    Frame::Resolve { .. } => true,
                    Frame::Deal { .. } => false,
                };
                if table.stack.iter().any(unfinished) {
                    choice = choice.or(Some(table.round_number));
                }
                let target = options.into_iter().max().expect("someone may have it");
                PlayerAction::ChooseTarget { target }
            }
        };
        game.apply_action(action).expect("legal");
    }
}

fn main() {
    let mut found: Vec<_> = (0..200_000)
        .filter_map(|seed| {
            let (rounds, actions, choice) = play(seed);
            (choice? <= 2 && rounds >= 3).then_some((actions, rounds, choice?, seed))
        })
        .collect();
    found.sort_unstable();
    for (actions, rounds, choice, seed) in found.iter().take(8) {
        println!(
            "seed {seed}: {actions} actions, {rounds} rounds, the choice is in round {choice}"
        );
    }
}
