//! "What if I had kept going?" after a round.

mod common;

use std::sync::Arc;

use common::Script;
use flip7_core::{
    ActionNeeded, Card, Event, InteractiveGame, LineStatus, PlayerAction, ReshuffleRules,
    SavedGame, StandardRules, ViewOptions, WhatIf, rules_by_name, strategy_by_name,
};

const ODDS: ViewOptions = ViewOptions { odds: true };

/// Seat 0 with a 5 and seat 1 with a 9 both stay; `deck` comes next.
fn both_stay(deck: &str) -> Script {
    let mut s = Script::with(Arc::new(ReshuffleRules), 2, &format!("5 9 {deck}"));
    s.stay(0).stay(1);
    s
}

fn first(s: &Script) -> WhatIf {
    s.game.view(ODDS).what_ifs.swap_remove(0)
}

fn codes(answer: &WhatIf) -> String {
    let cards: Vec<String> = answer.steps.iter().map(|s| s.card.to_string()).collect();
    cards.join(" ")
}

#[test]
fn a_bust_says_how_close_it_was_and_where_to_have_stopped() {
    let s = both_stay("10 +4 5 12");
    let answer = first(&s);
    assert_eq!(codes(&answer), "10 +4 5");
    assert_eq!(answer.status, LineStatus::Busted);
    assert_eq!((answer.banked, answer.total, answer.best), (5, 0, Some(1)));
    let totals: Vec<i32> = answer.steps.iter().map(|s| s.total).collect();
    assert_eq!(totals, [15, 19, 0]);
    // 92 cards were left. Four of them were 5s.
    let odds: Vec<_> = answer.steps.iter().map(|s| s.odds.unwrap()).collect();
    assert_eq!((odds[0].cards, odds[0].busts), (92, 4));
    assert_eq!((odds[1].cards, odds[1].busts), (91, 4 + 9));
    assert_eq!((odds[2].cards, odds[2].busts), (90, 4 + 9));
}

#[test]
fn everyone_who_stayed_is_shown_the_same_cards() {
    let s = both_stay("10 9 5 12");
    let answers = s.game.view(ODDS).what_ifs;
    assert_eq!(answers.len(), 2);
    assert_eq!(
        (codes(&answers[0]), codes(&answers[1])),
        ("10 9 5".into(), "10 9".into())
    );
    // Asking moves nothing.
    assert_eq!(s.game.table().deck.total(), 92);
}

#[test]
fn a_flip_7_counts_its_bonus() {
    let s = both_stay("1 2 3 4 6 7");
    let answer = first(&s);
    assert_eq!(answer.status, LineStatus::FlippedSeven);
    assert_eq!(answer.total, 5 + 1 + 2 + 3 + 4 + 6 + 7 + 15);
    assert_eq!(answer.steps.last().unwrap().total, answer.total);
    // Any 0 or 7 to 12 would have done: 58 cards, less the 9 in front of seat 1.
    assert_eq!(answer.steps.last().unwrap().odds.unwrap().flip_sevens, 57);
}

#[test]
fn a_freeze_stops_it_and_a_flip_three_is_forced() {
    let s = both_stay("10 freeze 12");
    let answer = first(&s);
    assert_eq!(codes(&answer), "10 freeze");
    assert_eq!((answer.status, answer.total), (LineStatus::Frozen, 15));

    // The freeze is played after the third card.
    let s = both_stay("flip3 10 freeze +6 12");
    let answer = first(&s);
    assert_eq!(codes(&answer), "flip3 10 freeze +6");
    assert_eq!((answer.status, answer.total), (LineStatus::Frozen, 21));
    let forced: Vec<bool> = answer.steps.iter().map(|s| s.forced).collect();
    assert_eq!(forced, [false, true, true, true]);
    assert_eq!(answer.best, None, "nobody can stop during a Flip Three");
}

#[test]
fn a_second_chance_saves_once_and_a_spare_one_is_lost() {
    let s = both_stay("second second 5 10 10");
    let answer = first(&s);
    assert_eq!(codes(&answer), "second second 5 10 10");
    let saved: Vec<bool> = answer.steps.iter().map(|s| s.saved).collect();
    assert_eq!(saved, [false, false, true, false, false]);
    assert_eq!(answer.steps[2].odds.unwrap().busts, 0);
    assert_eq!(answer.status, LineStatus::Busted);
    assert_eq!(answer.best, Some(3));
}

#[test]
fn only_those_who_chose_to_stay_have_an_answer() {
    // Seat 0 freezes seat 1.
    let mut s = Script::with(Arc::new(ReshuffleRules), 3, "5 9 8 freeze");
    s.hit(0).target(0, "freeze", &[0, 1, 2], 1).stay(2);
    assert!(s.game.view(ODDS).what_ifs.is_empty(), "too early");
    s.stay(0);
    let answers = s.game.view(ODDS).what_ifs;
    let players: Vec<usize> = answers.iter().map(|w| w.player).collect();
    assert_eq!(players, [0, 2]);
}

#[test]
fn there_is_no_answer_after_a_flip_7() {
    let mut s = Script::with(Arc::new(ReshuffleRules), 2, "5 9 1 2 3 4 6 7");
    s.hit(0).stay(1);
    for _ in 0..5 {
        s.hit(0);
    }
    assert!(matches!(
        s.game.action_needed(),
        ActionNeeded::RoundOver { .. }
    ));
    assert!(s.game.view(ODDS).what_ifs.is_empty());
}

#[test]
fn odds_are_left_out_where_the_table_does_not_show_them() {
    let plain = both_stay("10 5").game.view(ViewOptions::default());
    assert_eq!(plain.what_ifs[0].steps.len(), 2);
    assert!(!serde_json::to_string(&plain).unwrap().contains("busts"));
}

/// Whole games under both rule sets. With the published ones the cards left are
/// dealt next, so before the end an answer may show only what that deal turns
/// over before anyone chooses.
#[test]
fn whole_games_answer_only_when_it_gives_nothing_away() {
    let bot = strategy_by_name("Banker").unwrap();
    for name in ["Standard", "Reshuffle"] {
        let rules = rules_by_name(name).unwrap();
        let fresh = rules.reshuffles_every_round();
        let (mut between, mut at_the_end, mut cut) = (0, 0, 0);
        for seed in 0..80 {
            let players = 2 + seed as usize % 7;
            let names = (0..players).map(|p| format!("P{p}")).collect();
            let mut game = InteractiveGame::new(Arc::clone(&rules), names, seed).unwrap();
            loop {
                let (hash, view) = (game.state_hash(), game.view(ODDS));
                assert_eq!(game.state_hash(), hash);
                for answer in &view.what_ifs {
                    let end = answer.steps.last().unwrap().odds.unwrap();
                    match answer.status {
                        LineStatus::Busted => assert!(end.busts > 0),
                        LineStatus::FlippedSeven => assert!(end.flip_sevens > 0),
                        LineStatus::Frozen => {
                            assert!(answer.steps.iter().any(|s| s.card == Card::Freeze));
                        }
                        LineStatus::Active if !fresh => cut += 1,
                        other => panic!("{other:?} is no ending"),
                    }
                }
                let action = match game.action_needed() {
                    ActionNeeded::GameOver { .. } => {
                        at_the_end += view.what_ifs.len();
                        break;
                    }
                    ActionNeeded::RoundOver { .. } => {
                        between += view.what_ifs.len();
                        PlayerAction::ContinueToNextRound
                    }
                    _ => {
                        assert!(view.what_ifs.is_empty());
                        game.bot_action(&*bot).unwrap()
                    }
                };
                let events = game.apply_action(action).unwrap();
                assert_eq!(game.count_all_cards().total(), 94);
                if action == PlayerAction::ContinueToNextRound {
                    // The other deck can also run out just then, but seldom.
                    let full = matches!(events[1], Event::Reshuffled { cards: 94 });
                    assert!(full || !fresh);
                    if !fresh {
                        // Everything up to the first choice of the new round.
                        let dealt: Vec<Card> = events
                            .iter()
                            .take_while(|e| !matches!(e, Event::Reshuffled { .. }))
                            .filter_map(|e| match e {
                                Event::Drew { card, .. } => Some(*card),
                                _ => None,
                            })
                            .collect();
                        for answer in &view.what_ifs {
                            let shown: Vec<Card> = answer.steps.iter().map(|s| s.card).collect();
                            assert!(shown.len() <= players);
                            assert!(dealt.starts_with(&shown), "{shown:?} before {dealt:?}");
                        }
                    }
                }
            }
            let json = serde_json::to_string(&game.save()).unwrap();
            let saved: SavedGame = serde_json::from_str(&json).unwrap();
            let again = InteractiveGame::restore(Arc::clone(&rules), &saved).unwrap();
            assert_eq!(Some(again.state_hash()), saved.state_hash);
        }
        assert!(at_the_end > 50);
        assert!(between > 500, "{name}: {between}");
        assert_eq!(cut > 100, !fresh, "{name}: {cut}");
    }
}

/// Seats 0 and 1 stay on a 5 and a 9 while seat 2 busts on a second 8, with the
/// published rules: `deck` opens the next round.
fn standard_three(deck: &str) -> Script {
    let mut s = Script::with(Arc::new(StandardRules), 3, &format!("5 9 8 8 {deck}"));
    s.stay(0).stay(1).hit(2);
    assert!(matches!(
        s.game.action_needed(),
        ActionNeeded::RoundOver { .. }
    ));
    s
}

#[test]
fn a_lasting_deck_shows_one_card_for_each_player() {
    let s = standard_three("10 +4 2 3 12");
    let answer = first(&s);
    assert_eq!(codes(&answer), "10 +4 2");
    assert_eq!(answer.status, LineStatus::Active);
    assert_eq!((answer.banked, answer.total, answer.best), (5, 21, Some(2)));

    // It can end sooner.
    let answer = first(&standard_three("10 5 3"));
    assert_eq!(
        (codes(&answer), answer.status),
        ("10 5".into(), LineStatus::Busted)
    );
}

#[test]
fn a_lasting_deck_shows_nothing_past_the_first_choice() {
    let answer = first(&standard_three("10 freeze 3"));
    assert_eq!(
        (codes(&answer), answer.status),
        ("10 freeze".into(), LineStatus::Frozen)
    );

    // Whoever is dealt it picks a target knowing nothing more.
    let answer = first(&standard_three("flip3 10 3 4"));
    assert_eq!(codes(&answer), "flip3");
    assert_eq!((answer.status, answer.total), (LineStatus::Active, 5));
    assert_eq!(answer.best, None);
}

#[test]
fn a_fresh_deck_holds_the_cards_of_the_last_round_again() {
    let mut s = Script::with(Arc::new(ReshuffleRules), 2, "0 1");
    s.stay(0).stay(1).next_round();
    let table = s.game.table();
    assert_eq!(s.game.count_all_cards().total(), 94);
    let seen = |card| {
        table.deck.get(card)
            + usize::from(
                s.events
                    .iter()
                    .any(|e| matches!(e, Event::Drew { card: c, .. } if *c == card)),
            )
    };
    assert_eq!((seen(Card::Number(0)), seen(Card::Number(1))), (1, 1));
}
