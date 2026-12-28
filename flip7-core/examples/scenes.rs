//! Write the scenes shown in the card gallery: real games on scripted decks,
//! with every event and the table after it.
//!
//! ```text
//! cargo run --release --example scenes > frontend/src/fixtures/scenes.json
//! ```

use std::sync::Arc;

use flip7_core::{
    ActionNeeded, Card, Event, GameView, InteractiveGame, PlayerAction, ScriptedStart,
    StandardRules, ViewOptions, all_strategies,
};
use serde::Serialize;

#[derive(Serialize)]
struct Scene {
    id: &'static str,
    title: &'static str,
    about: &'static str,
    start: GameView,
    steps: Vec<Step>,
}

#[derive(Serialize)]
struct Step {
    action: PlayerAction,
    events: Vec<Event>,
    view: GameView,
}

const HIT: PlayerAction = PlayerAction::Hit;
const STAY: PlayerAction = PlayerAction::Stay;

fn give(target: usize) -> PlayerAction {
    PlayerAction::ChooseTarget { target }
}

fn view(game: &InteractiveGame) -> GameView {
    game.view(ViewOptions { odds: true })
}

/// Three players; seat 0 is "You" and is dealt to first.
fn scene(
    id: &'static str,
    title: &'static str,
    about: &'static str,
    deck: &str,
    before: &[PlayerAction],
    shown: &[PlayerAction],
) -> Scene {
    let top: Vec<Card> = deck
        .split_whitespace()
        .map(|c| c.parse().expect("card code"))
        .collect();
    let names = ["You", "Mo", "Ada"].map(String::from).to_vec();
    let start = ScriptedStart { top, dealer: 2 };
    let mut game = InteractiveGame::scripted(Arc::new(StandardRules), names, 1, start)
        .expect("scripted deck is valid");
    for &action in before {
        game.apply_action(action).expect("legal");
    }
    let start = view(&game);
    let steps = shown
        .iter()
        .map(|&action| {
            let events = game.apply_action(action).expect("legal");
            Step {
                action,
                events,
                view: view(&game),
            }
        })
        .collect();
    Scene {
        id,
        title,
        about,
        start,
        steps,
    }
}

/// Eight bots in the third round, from a full deal to the end of the round.
fn full_table() -> Scene {
    let names = ["You", "Mo", "Ada", "Priya", "Jun", "Sol", "Noor", "Finn"];
    let bots = all_strategies();
    let mut game = InteractiveGame::new(
        Arc::new(StandardRules),
        names.map(String::from).to_vec(),
        21,
    )
    .expect("valid setup");
    let act = |game: &InteractiveGame| match game.action_needed().player() {
        // Skip the bots that never build a line.
        Some(seat) => game.bot_action(&*bots[2 + seat % (bots.len() - 2)]),
        None => Ok(PlayerAction::ContinueToNextRound),
    };
    while game.table().round_number < 4 {
        let action = act(&game).expect("bot answers");
        game.apply_action(action).expect("legal");
    }
    let start = view(&game);
    let mut steps = Vec::new();
    while !matches!(
        game.action_needed(),
        ActionNeeded::RoundOver { .. } | ActionNeeded::GameOver { .. }
    ) {
        let action = act(&game).expect("bot answers");
        let events = game.apply_action(action).expect("legal");
        steps.push(Step {
            action,
            events,
            view: view(&game),
        });
    }
    Scene {
        id: "table",
        title: "Full table",
        about: "Eight bots play out a round.",
        start,
        steps,
    }
}

fn main() {
    let scenes = vec![
        scene(
            "near-miss",
            "Near miss",
            "Five numbers down, two high cards in play, and you hit anyway.",
            "12 4 7 11 9 3 10 6",
            &[HIT, STAY, STAY, HIT, HIT],
            &[HIT, HIT],
        ),
        scene(
            "bust",
            "Bust",
            "The second 12 takes everything.",
            "12 4 7 9 8 +10 5 12",
            &[HIT, STAY, STAY, HIT, HIT],
            &[HIT, HIT],
        ),
        scene(
            "save",
            "Second Chance",
            "A duplicate turns up, and you are covered.",
            "12 4 7 second 11 12 8",
            &[HIT, STAY, STAY, HIT],
            &[HIT, HIT],
        ),
        scene(
            "freeze",
            "Freeze",
            "You draw it, Mo wears it.",
            "10 11 7 +4 12 9 freeze",
            &[HIT, HIT, HIT],
            &[HIT, give(1)],
        ),
        scene(
            "flip-three",
            "Flip Three",
            "Three cards for Mo, with a Freeze among them to play afterward.",
            "10 11 7 +4 12 flip3 5 freeze 9",
            &[HIT, HIT],
            &[HIT, give(1), give(0)],
        ),
        scene(
            "flip-seven",
            "Flip 7",
            "Seven different numbers. The round is over for everyone.",
            "8 11 7 5 12 9 3 10 6 4 1",
            &[HIT, HIT, STAY, HIT, STAY, HIT, HIT],
            &[HIT, HIT],
        ),
        full_table(),
    ];
    println!(
        "{}",
        serde_json::to_string(&scenes).expect("scenes serialize")
    );
}
