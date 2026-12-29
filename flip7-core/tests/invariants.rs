//! Properties that hold in every game, checked over many random ones.

mod common;

use std::sync::Arc;

use flip7_core::odds::Hand;
use flip7_core::strategies::RandomStrategy;
use flip7_core::{
    ActionNeeded, Card, CardCounts, DrawReason, Event, Frame, GameHistory, InteractiveGame, Line,
    LineStatus, PlayerAction, Rules, SavedGame, ScriptedStart, Seed, Simulator, StandardRules,
    Strategy, Table, ViewOptions, all_strategies, play_game, standard_deck, strategy_by_name,
};
use rand::Rng;

fn names(n: usize) -> Vec<String> {
    (0..n).map(|p| format!("P{p}")).collect()
}

fn random_action(game: &InteractiveGame) -> PlayerAction {
    // Mostly hit, so that lines get long and decks run out.
    match game.action_needed() {
        ActionNeeded::HitOrStay { can_stay, .. } => {
            let mut rng = flip7_core::rng::strategy_rng(99.into(), game.action_count(), 0);
            if can_stay && rng.next_u32().is_multiple_of(5) {
                PlayerAction::Stay
            } else {
                PlayerAction::Hit
            }
        }
        _ => game.bot_action(&RandomStrategy).unwrap(),
    }
}

#[test]
fn every_card_is_always_accounted_for() {
    let full = CardCounts::of(&standard_deck());
    let mut reshuffled_during_flip_three = 0;
    let mut deepest_stack = 0;
    for players in 2..=8 {
        for seed in 0..60 {
            let mut game =
                InteractiveGame::new(Arc::new(StandardRules), names(players), seed).unwrap();
            while !game.is_over() {
                assert_eq!(game.count_all_cards(), full);
                let table = game.table();
                deepest_stack = deepest_stack.max(table.stack.len());
                for line in &table.lines {
                    let count = line.numbers().count();
                    let second_chances = line.cards.iter().filter(|&&c| c == Card::SecondChance);
                    assert!(second_chances.count() <= 1);
                    assert!(count <= 7);
                    let duplicate = count != line.unique_numbers();
                    assert_eq!(duplicate, line.status == LineStatus::Busted);
                }
                if let ActionNeeded::ChooseTarget { options, card, .. } = game.action_needed() {
                    assert!(options.len() >= 2);
                    for p in options {
                        assert!(table.lines[p].is_active());
                        assert!(card != Card::SecondChance || !table.lines[p].has_second_chance());
                    }
                }
                let events = game.apply_action(random_action(&game)).unwrap();
                for pair in events.windows(2) {
                    if let [
                        Event::Reshuffled { .. },
                        Event::Drew {
                            reason: DrawReason::FlipThree,
                            ..
                        },
                    ] = pair
                    {
                        reshuffled_during_flip_three += 1;
                    }
                }
            }
            assert_eq!(game.count_all_cards(), full);
        }
    }
    assert!(reshuffled_during_flip_three > 10);
    assert!(deepest_stack >= 3, "deepest stack was {deepest_stack}");
}

/// Rebuild every line from the events alone and score it with the rules: the
/// score announced with an event must fit the cards on the table at that moment.
#[test]
fn announced_scores_always_match_the_cards_shown() {
    let mut announced = 0;
    for seed in 0..80 {
        let players = 2 + seed as usize % 7;
        let mut game = InteractiveGame::new(Arc::new(StandardRules), names(players), seed).unwrap();
        while !game.is_over() {
            game.apply_action(random_action(&game)).unwrap();
        }
        for round in &game.history().rounds {
            let mut lines = vec![Line::default(); players];
            let mut drawn = None;
            for event in &round.events {
                let (player, score) = match *event {
                    Event::Drew {
                        player,
                        card,
                        score,
                        ..
                    } => {
                        drawn = Some(card);
                        let Some(score) = score else { continue };
                        lines[player].cards.push(card);
                        assert_eq!(score.bonus, 0);
                        (player, score)
                    }
                    Event::Busted {
                        player,
                        number,
                        score,
                    } => {
                        assert_eq!(drawn, Some(Card::Number(number)));
                        lines[player].cards.push(Card::Number(number));
                        lines[player].status = LineStatus::Busted;
                        assert_eq!(score.total, 0);
                        (player, score)
                    }
                    Event::SecondChanceUsed { player, score, .. } => {
                        lines[player].cards.retain(|&c| c != Card::SecondChance);
                        (player, score)
                    }
                    Event::SecondChanceGiven { to, score, .. } => {
                        lines[to].cards.push(Card::SecondChance);
                        (to, score)
                    }
                    Event::Played {
                        target,
                        card,
                        score,
                        ..
                    } => {
                        lines[target].cards.push(card);
                        (target, score)
                    }
                    Event::FlippedSeven { player, score } => {
                        assert_eq!(score.bonus, 15);
                        (player, score)
                    }
                    _ => continue,
                };
                let expected = StandardRules.score(&lines[player]);
                assert_eq!(
                    score.total - score.bonus,
                    expected.total - expected.bonus,
                    "{event:?}"
                );
                announced += 1;
            }
            let result = round.result.as_ref().unwrap();
            for (line, &score) in lines.iter().zip(&result.round_scores) {
                assert_eq!(StandardRules.score(line).total, score);
            }
        }
    }
    assert!(announced > 5000, "only {announced} scores checked");
}

#[test]
fn every_bot_finishes_games_at_every_table_size() {
    let bots = all_strategies();
    for players in 2..=8 {
        for offset in 0..bots.len() {
            let seated: Vec<&dyn Strategy> = (0..players)
                .map(|p| &*bots[(p + offset) % bots.len()])
                .collect();
            let history =
                play_game(Arc::new(StandardRules), &seated, offset as u64, 1000, true).unwrap();
            assert!(!history.truncated);
            assert_eq!(history.winners.len(), 1);
            let best = history.final_scores.iter().max().unwrap();
            assert!(*best >= 200);
            assert_eq!(history.final_scores[history.winners[0]], *best);
        }
    }
}

#[test]
fn a_record_replays_to_the_same_game_after_json() {
    let bots = all_strategies();
    let seated: Vec<&dyn Strategy> = bots.iter().take(5).map(|b| &**b).collect();
    for seed in 0..20 {
        let history = play_game(Arc::new(StandardRules), &seated, seed, 1000, true).unwrap();
        let json = serde_json::to_string(&history).unwrap();
        let stored: GameHistory = serde_json::from_str(&json).unwrap();
        assert_eq!(stored, history);
        let replayed = InteractiveGame::replay(Arc::new(StandardRules), &stored).unwrap();
        assert_eq!(replayed.history(), &history);
    }
}

#[test]
fn a_game_resumes_from_any_point() {
    let bots = all_strategies();
    let play_on = |mut game: InteractiveGame| {
        while !game.is_over() {
            let seat = game.action_needed().player().unwrap_or(0);
            let action = game.bot_action(&*bots[seat + 3]).unwrap();
            game.apply_action(action).unwrap();
        }
        game
    };
    let whole = play_on(InteractiveGame::new(Arc::new(StandardRules), names(4), 11).unwrap());
    let actions = whole.history().actions.clone();
    for cut in (0..actions.len()).step_by(7) {
        let mut partial = whole.history().clone();
        partial.actions.truncate(cut);
        let resumed = InteractiveGame::replay(Arc::new(StandardRules), &partial).unwrap();
        let finished = play_on(resumed);
        assert_eq!(finished.state_hash(), whole.state_hash());
        assert_eq!(finished.history(), whole.history());
    }
}

/// Two games that look the same but whose remaining decks are in opposite
/// orders.
fn twins(seed: u64, players: usize, drawn: usize) -> [InteractiveGame; 2] {
    let mut rng = flip7_core::rng::shuffle_rng(seed.into(), 5);
    let mut deck = standard_deck();
    for i in (1..deck.len()).rev() {
        deck.swap(i, rng.next_u32() as usize % (i + 1));
    }
    let mut other = deck.clone();
    other[drawn..].reverse();
    [deck, other].map(|top| {
        let start = ScriptedStart { top, dealer: 0 };
        InteractiveGame::scripted(Arc::new(StandardRules), names(players), seed, start).unwrap()
    })
}

#[test]
fn neither_views_nor_bots_can_tell_the_deck_order() {
    let bots = all_strategies();
    let mut compared = 0;
    for seed in 0..40 {
        for drawn in [12, 20, 28] {
            let [mut a, mut b] = twins(seed, 4, drawn);
            // Play the shared part of the deck.
            loop {
                let used = 94 - a.table().deck.total();
                if used > drawn || a.table().is_round_over() {
                    break;
                }
                assert_eq!(a.table(), b.table());
                for odds in [false, true] {
                    let views = [&a, &b]
                        .map(|g| serde_json::to_string(&g.view(ViewOptions { odds })).unwrap());
                    assert_eq!(views[0], views[1]);
                }
                for bot in &bots {
                    assert_eq!(a.bot_action(&**bot), b.bot_action(&**bot), "{}", bot.name());
                }
                assert_ne!(a.state_hash(), b.state_hash());
                compared += 1;
                let action = random_action(&a);
                a.apply_action(action).unwrap();
                b.apply_action(action).unwrap();
            }
        }
    }
    assert!(compared > 500, "only compared {compared} positions");
}

#[test]
fn views_carry_no_seed_and_hide_odds_unless_asked() {
    let game = InteractiveGame::new(Arc::new(StandardRules), names(3), 0xDEAD_BEEF).unwrap();
    let plain = serde_json::to_value(game.view(ViewOptions::default())).unwrap();
    let text = plain.to_string();
    assert!(!text.contains("seed") && !text.contains(&0xDEAD_BEEF_u64.to_string()));
    assert!(!text.contains("odds") && !text.contains("deck_counts"));
    // The discards' make-up would give the deck's away.
    assert!(plain["discard_size"].is_u64() && !text.contains("discards"));
    let helped = game.view(ViewOptions { odds: true });
    assert_eq!(helped.deck_counts.unwrap().total(), helped.deck_size);
    assert!(helped.players.iter().any(|p| p.odds.is_some()));
}

#[test]
fn imagined_tables_match_what_is_visible() {
    let rules: Arc<dyn Rules> = Arc::new(StandardRules);
    let mut game = InteractiveGame::new(Arc::clone(&rules), names(5), 3).unwrap();
    for _ in 0..60 {
        let mut rng = flip7_core::rng::strategy_rng(1.into(), game.action_count(), 0);
        let imagined = Table::imagine(Arc::clone(&rules), game.table(), &mut rng);
        assert_eq!(imagined.public(), game.table());
        assert_eq!(imagined.count_all_cards(), game.count_all_cards());
        game.apply_action(random_action(&game)).unwrap();
        if game.is_over() {
            break;
        }
    }
}

#[test]
fn look_ahead_scoring_agrees_with_the_rules() {
    let bots = all_strategies();
    let seated: Vec<&dyn Strategy> = bots.iter().take(4).map(|b| &**b).collect();
    let mut checked = 0;
    for seed in 0..10 {
        let history = play_game(Arc::new(StandardRules), &seated, seed, 1000, true).unwrap();
        let mut game = InteractiveGame::new(Arc::new(StandardRules), names(4), seed).unwrap();
        for action in history.actions {
            for line in game.table().lines.iter().filter(|l| l.is_active()) {
                let worth = |score| f64::from(score);
                let outlook = flip7_core::odds::Outlook {
                    rules: &StandardRules,
                    worth: &worth,
                    bust: 0.0,
                    alone: false,
                };
                let total = StandardRules.score(line).total;
                assert_eq!(outlook.stay(&Hand::of(line)), f64::from(total));
                checked += 1;
            }
            game.apply_action(action).unwrap();
        }
    }
    assert!(checked > 100);
}

#[test]
fn simulator_results_do_not_depend_on_how_games_are_split() {
    let make = || {
        let entrants = all_strategies().into_iter().skip(2).take(4).collect();
        Simulator::new(Arc::new(StandardRules), entrants, 5)
    };
    let whole = make().run(0..40).unwrap();
    let mut parts = make().run(0..13).unwrap();
    parts.merge(&make().run(13..40).unwrap());
    assert_eq!(whole, parts);
    assert_eq!(whole.wins.iter().sum::<usize>(), 40);

    let simulator = make();
    let history = simulator.history(7).unwrap();
    let stats = simulator.stats(7).unwrap();
    let seating = simulator.seating(7);
    assert_eq!(stats.rounds, history.rounds.len());
    for (seat, &entrant) in seating.iter().enumerate() {
        assert_eq!(stats.final_scores[entrant], history.final_scores[seat]);
    }
}

#[test]
fn stacks_survive_serialization_mid_action() {
    let mut s = common::Script::new(3, "1 2 3 flip3 flip3 4 freeze 5 6 7");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    let table = s.game.table();
    assert_eq!(
        table.stack,
        [Frame::Resolve {
            player: 1,
            queue: vec![Card::Freeze]
        }]
    );
    let json = serde_json::to_string(table).unwrap();
    let back: flip7_core::PublicTable = serde_json::from_str(&json).unwrap();
    assert_eq!(&back, table);
}

#[test]
fn a_saved_game_comes_back_the_same_and_carries_on() {
    for seed in 0..20 {
        let mut game = InteractiveGame::new(Arc::new(StandardRules), names(4), seed).unwrap();
        for _ in 0..60 {
            if !game.is_over() {
                game.apply_action(random_action(&game)).unwrap();
            }
        }
        let json = serde_json::to_string(&game.save()).unwrap();
        let saved: SavedGame = serde_json::from_str(&json).unwrap();
        let mut restored = InteractiveGame::restore(Arc::new(StandardRules), &saved).unwrap();
        assert_eq!(Some(restored.state_hash()), saved.state_hash);
        assert_eq!(restored.history(), game.history());
        while !game.is_over() {
            let action = random_action(&game);
            assert_eq!(game.apply_action(action), restored.apply_action(action));
        }
        assert!(json.len() < 40 * (60 + 20), "{} bytes", json.len());
    }
}

#[test]
fn timeouts_follow_the_fixed_rule_and_always_finish_a_game() {
    let mut targets = 0;
    for seed in 0..40 {
        let mut game = InteractiveGame::new(Arc::new(StandardRules), names(5), seed).unwrap();
        while !game.is_over() && game.table().round_number < 200 {
            let action = game.timeout_action().unwrap();
            let table = game.table();
            let worth = |p: usize| table.totals[p] + StandardRules.score(&table.lines[p]).total;
            match game.action_needed() {
                ActionNeeded::HitOrStay { can_stay, .. } => {
                    let expected = if can_stay {
                        PlayerAction::Stay
                    } else {
                        PlayerAction::Hit
                    };
                    assert_eq!(action, expected);
                }
                ActionNeeded::ChooseTarget {
                    player,
                    card,
                    options,
                } => {
                    targets += 1;
                    let PlayerAction::ChooseTarget { target } = action else {
                        panic!("{action:?}");
                    };
                    assert!(target != player || options == [player]);
                    for other in options.into_iter().filter(|&p| p != player) {
                        if card == Card::SecondChance {
                            assert!(worth(target) <= worth(other));
                        } else {
                            assert!(worth(target) >= worth(other));
                        }
                    }
                }
                _ => assert_eq!(action, PlayerAction::ContinueToNextRound),
            }
            game.apply_action(action).unwrap();
        }
        assert!(game.is_over());
        assert!(game.timeout_action().is_err());
    }
    assert!(targets > 50);
}

#[test]
fn a_secret_seed_replays_and_never_shows() {
    let key: [u8; 32] = std::array::from_fn(|i| (i * 7 + 129) as u8);
    let hex: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    let rules: Arc<dyn Rules> = Arc::new(StandardRules);
    let mut game = InteractiveGame::new(Arc::clone(&rules), names(3), Seed::Secret(key)).unwrap();
    let bot = strategy_by_name("Racer").unwrap();
    while !game.is_over() {
        let action = match game.action_needed() {
            ActionNeeded::RoundOver { .. } => PlayerAction::ContinueToNextRound,
            _ => game.bot_action(&*bot).unwrap(),
        };
        let events = game.apply_action(action).unwrap();
        let view = game.view(ViewOptions { odds: true });
        let shown = serde_json::to_string(&(events, view)).unwrap();
        assert!(!shown.contains(&hex) && !shown.contains("seed"));
    }
    let saved = game.save();
    assert!(serde_json::to_string(&saved).unwrap().contains(&hex));
    let again = InteractiveGame::restore(rules, &saved).unwrap();
    assert_eq!(again.state_hash(), game.state_hash());
}

/// Saves and online games in progress are checked against stored hashes, so a
/// change here breaks them. New facts for the players must stay out of the hash.
#[test]
fn the_hash_of_a_known_game_never_changes() {
    let bots = all_strategies();
    let bot = |name: &str| bots.iter().find(|b| b.name() == name).unwrap();
    let seats = [bot("Banker"), bot("Bully"), bot("Accountant")];
    let names = seats.iter().map(|b| b.name().to_string()).collect();
    let mut game = InteractiveGame::new(Arc::new(StandardRules), names, 7).unwrap();
    let mut hashes = vec![game.state_hash()];
    while !game.is_over() {
        let action = match game.action_needed().player() {
            Some(seat) => game.bot_action(&**seats[seat]).unwrap(),
            None => PlayerAction::ContinueToNextRound,
        };
        game.apply_action(action).unwrap();
        if let ActionNeeded::RoundOver { result } | ActionNeeded::GameOver { result, .. } =
            game.action_needed()
        {
            for (seat, status) in result.statuses.iter().enumerate() {
                assert_ne!(*status, LineStatus::Active);
                assert_eq!(*status == LineStatus::Busted, result.busted.contains(&seat));
                assert_eq!(
                    *status == LineStatus::FlippedSeven,
                    result.flipped_seven == Some(seat)
                );
            }
            hashes.push(game.state_hash());
        }
    }
    assert_eq!(
        hashes,
        [
            "f5d16cae006b218b",
            "6222c87c7943c74d",
            "a17ff1905967723a",
            "f14326e171175964",
            "00680e4ea015b2e3",
            "f8a9c13209f57040",
            "837c087d4b637c34",
            "949a5d53585e3659",
            "2399194d6f85316e"
        ]
    );
}
