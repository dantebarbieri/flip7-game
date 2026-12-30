//! The rulebook, one scripted deck at a time. The last seat deals, so cards go
//! to seat 0 first.

mod common;

use std::sync::Arc;

use common::{Script, cards};
use flip7_core::{
    ActionNeeded, Card, Event, Flip7Error, InteractiveGame, Line, LineStatus, PlayerAction, Rules,
    ScoreBreakdown, ScriptedStart, StandardRules,
};

impl Script {
    fn status(&self, player: usize) -> LineStatus {
        self.game.table().lines[player].status
    }

    fn assert_lines(&self, expected: &[&str]) {
        let lines: Vec<String> = (0..expected.len()).map(|p| self.line(p)).collect();
        assert_eq!(lines, expected);
    }

    fn assert_turn(&self, player: usize) {
        assert_eq!(self.game.action_needed().player(), Some(player));
        assert!(matches!(
            self.game.action_needed(),
            ActionNeeded::HitOrStay { .. }
        ));
    }

    fn discards(&self, code: &str) -> usize {
        self.game.table().discards.get(code.parse().unwrap())
    }
}

/// The score an event announces, if it announces one.
fn running_total(event: &Event) -> Option<i32> {
    match event {
        Event::Drew { score, .. } => score.map(|s| s.total),
        Event::Busted { score, .. }
        | Event::SecondChanceUsed { score, .. }
        | Event::SecondChanceGiven { score, .. }
        | Event::Played { score, .. }
        | Event::FlippedSeven { score, .. } => Some(score.total),
        _ => None,
    }
}

#[test]
fn deals_one_card_each_from_the_dealers_left() {
    let s = Script::new(3, "1 2 3");
    s.assert_lines(&["1", "2", "3"]);
    assert_eq!(s.game.table().dealer, 2);
    s.assert_turn(0);
}

#[test]
fn a_duplicate_busts_and_turns_skip_the_busted_player() {
    let mut s = Script::new(3, "5 2 3 5 4 6");
    s.hit(0);
    assert_eq!(s.status(0), LineStatus::Busted);
    assert_eq!(s.line(0), "5 5");
    s.hit(1).hit(2).stay(1).stay(2);
    assert_eq!(s.round_scores(), [0, 6, 9]);
}

#[test]
fn a_flip_seven_ends_the_round_and_everyone_else_keeps_their_points() {
    let mut s = Script::new(2, "0 12 1 +2 2 +4 3 +6 4 11 5 10 6");
    for _ in 0..5 {
        s.hit(0).hit(1);
    }
    s.hit(0);
    assert_eq!(s.status(0), LineStatus::FlippedSeven);
    let running: Vec<i32> = s.events.iter().filter_map(running_total).collect();
    assert_eq!(running, [21, 36]);
    // Player 1 had neither stayed nor busted.
    assert_eq!(s.round_scores(), [21 + 15, 33 + 12]);
}

#[test]
fn modifiers_and_actions_do_not_count_toward_seven() {
    let mut s = Script::new(2, "1 2 +2 +4 +6 +8 +10 x2");
    s.stay_out(1);
    for _ in 0..5 {
        s.hit(0);
    }
    assert_eq!(s.status(0), LineStatus::Active);
    s.stay(0);
    assert_eq!(s.round_scores(), [2 + 30, 2]);
}

impl Script {
    /// Seat 0 hits once so that `player` can stay.
    fn stay_out(&mut self, player: usize) {
        self.hit(0).stay(player);
    }
}

#[test]
fn a_player_without_cards_must_hit() {
    let mut s = Script::new(3, "freeze 4 5");
    s.target(0, "freeze", &[0, 1, 2], 2);
    // Player 2 was frozen before the deal reached them and gets no card.
    s.assert_lines(&["", "4", "freeze"]);
    assert_eq!(s.status(2), LineStatus::Frozen);
    assert_eq!(
        s.game.action_needed(),
        ActionNeeded::HitOrStay {
            player: 0,
            can_stay: false
        }
    );
    assert_eq!(
        s.game.apply_action(PlayerAction::Stay),
        Err(Flip7Error::CannotStayWithoutCards)
    );
    s.hit(0).stay(1).stay(0);
    assert_eq!(s.round_scores(), [5, 4, 0]);
}

#[test]
fn freezing_banks_the_targets_points() {
    let mut s = Script::new(3, "10 11 12 freeze");
    s.hit(0).target(0, "freeze", &[0, 1, 2], 1);
    assert_eq!(s.status(1), LineStatus::Frozen);
    s.assert_turn(2);
    s.stay(2).stay(0);
    assert_eq!(s.round_scores(), [10, 11, 12]);
}

#[test]
fn a_player_may_freeze_themselves() {
    let mut s = Script::new(2, "10 11 freeze");
    s.hit(0).target(0, "freeze", &[0, 1], 0);
    assert_eq!(s.status(0), LineStatus::Frozen);
    s.stay(1);
    assert_eq!(s.round_scores(), [10, 11]);
}

#[test]
fn the_last_active_player_takes_their_own_actions() {
    let mut s = Script::new(2, "10 11 1 flip3 2 3 4 freeze");
    s.hit(0).stay(1);
    s.hit(0);
    s.assert_lines(&["10 1 flip3 2 3 4", "11"]);
    s.hit(0);
    assert_eq!(s.status(0), LineStatus::Frozen);
    assert_eq!(s.round_scores(), [20, 11]);
}

#[test]
fn after_a_flip_three_play_continues_from_whoever_drew_it() {
    let mut s = Script::new(3, "1 2 3 flip3 4 5 6");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 2);
    s.assert_lines(&["1", "2", "3 flip3 4 5 6"]);
    s.assert_turn(1);
    let countdown: Vec<usize> = s
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Drew { still_to_flip, .. } => Some(*still_to_flip),
            _ => None,
        })
        .collect();
    assert_eq!(countdown, [2, 1, 0]);
}

#[test]
fn a_flip_three_stops_at_a_bust_and_drops_what_was_set_aside() {
    let mut s = Script::new(3, "1 2 3 flip3 freeze 2 9");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    assert_eq!(s.status(1), LineStatus::Busted);
    assert_eq!(s.discards("freeze"), 1);
    assert!(s.events.contains(&Event::Discarded {
        player: 1,
        card: Card::Freeze
    }));
    // The third card was never drawn.
    s.assert_turn(2);
    s.hit(2);
    assert_eq!(s.line(2), "3 9");
}

#[test]
fn a_flip_three_stops_at_a_flip_seven() {
    let mut s = Script::new(2, "0 12 1 2 3 4 5 flip3 freeze 6 9");
    s.stay_out(1);
    for _ in 0..5 {
        s.hit(0);
    }
    assert_eq!(s.line(0), "0 1 2 3 4 5 flip3 6");
    assert_eq!(s.status(0), LineStatus::FlippedSeven);
    assert_eq!(s.discards("freeze"), 1);
    assert_eq!(s.round_scores(), [36, 12]);
    // The third card is still on the deck.
    s.next_round();
    assert_eq!(s.line(1), "9");
}

#[test]
fn a_second_chance_found_in_a_flip_three_works_at_once() {
    let mut s = Script::new(2, "1 2 flip3 second 2 7 8");
    s.hit(0).target(0, "flip3", &[0, 1], 1);
    s.assert_lines(&["1", "2 flip3 7"]);
    assert_eq!(s.status(1), LineStatus::Active);
    assert_eq!((s.discards("second"), s.discards("2")), (1, 1));
    // The canceled duplicate counted as one of the three.
    s.hit(1);
    assert_eq!(s.line(1), "2 flip3 7 8");
}

#[test]
fn a_flip_three_inside_a_flip_three_waits_its_turn() {
    let mut s = Script::new(3, "1 2 3 flip3 flip3 4 freeze 5 6 7");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    s.assert_lines(&["1", "2 flip3 4", "3"]);
    // First drawn, first played, by the player who drew them.
    s.target(1, "flip3", &[0, 1, 2], 2);
    s.assert_lines(&["1", "2 flip3 4", "3 flip3 5 6 7"]);
    s.target(1, "freeze", &[0, 1, 2], 0);
    assert_eq!(s.status(0), LineStatus::Frozen);
    s.assert_turn(1);
}

#[test]
fn flip_threes_nest_three_deep() {
    let mut s = Script::new(2, "1 2 flip3 flip3 3 4 flip3 5 6 7 8 9");
    s.hit(0).target(0, "flip3", &[0, 1], 1);
    s.target(1, "flip3", &[0, 1], 0);
    // Player 0 drew the last Flip Three as part of their three.
    s.target(0, "flip3", &[0, 1], 1);
    s.assert_lines(&["1 flip3 5 6", "2 flip3 3 4 flip3 7 8 9"]);
    s.assert_turn(1);
}

#[test]
fn busting_on_your_own_nested_flip_three_loses_the_rest() {
    let mut s = Script::new(3, "1 2 3 flip3 flip3 freeze 4 4 9");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    s.target(1, "flip3", &[0, 1, 2], 1);
    assert_eq!(s.line(1), "2 flip3 4 flip3 4");
    assert_eq!(s.status(1), LineStatus::Busted);
    assert_eq!(s.discards("freeze"), 1);
    s.assert_turn(2);
}

#[test]
fn someone_elses_bust_does_not_cancel_your_cards() {
    let mut s = Script::new(3, "1 2 3 flip3 flip3 freeze 4 3");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    s.target(1, "flip3", &[0, 1, 2], 2);
    assert_eq!(s.status(2), LineStatus::Busted);
    // The busted player is no longer a target.
    s.target(1, "freeze", &[0, 1], 0);
    s.assert_turn(1);
}

#[test]
fn freezing_yourself_does_not_cancel_your_other_cards() {
    let mut s = Script::new(3, "1 2 3 flip3 freeze flip3 4 5 6 7");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    s.target(1, "freeze", &[0, 1, 2], 1);
    s.target(1, "flip3", &[0, 2], 2);
    s.assert_lines(&["1", "2 flip3 4 freeze", "3 flip3 5 6 7"]);
}

#[test]
fn an_action_with_nobody_left_to_take_it_is_discarded() {
    let mut s = Script::new(2, "1 2 3 flip3 freeze flip3 4");
    s.stay_out(1);
    s.hit(0);
    assert_eq!(s.line(0), "1 3 flip3 4 freeze");
    assert_eq!(s.discards("flip3"), 1);
    assert_eq!(s.round_scores(), [8, 2]);
}

#[test]
fn actions_in_the_opening_deal_are_resolved_before_it_goes_on() {
    let mut s = Script::new(3, "flip3 1 2 3 4 5");
    s.target(0, "flip3", &[0, 1, 2], 2);
    // Player 2 still gets their own card, and player 0 has none.
    s.assert_lines(&["", "4", "flip3 1 2 3 5"]);
    s.assert_turn(0);
}

#[test]
fn a_bust_in_the_opening_deal_skips_that_players_card() {
    let mut s = Script::new(3, "flip3 9 9 4 5");
    s.target(0, "flip3", &[0, 1, 2], 1);
    s.assert_lines(&["", "flip3 9 9", "4"]);
    s.hit(0);
    assert_eq!(s.line(0), "5");
}

#[test]
fn an_action_set_aside_in_the_opening_deal_is_played_before_the_deal_goes_on() {
    let mut s = Script::new(3, "flip3 freeze 1 2 3");
    s.target(0, "flip3", &[0, 1, 2], 0);
    s.target(0, "freeze", &[0, 1, 2], 1);
    s.assert_lines(&["flip3 1 2", "freeze", "3"]);
}

#[test]
fn a_second_chance_cancels_one_duplicate_and_ends_the_turn() {
    let mut s = Script::new(2, "second 2 5 3 5 4 5");
    s.hit(0).hit(1).hit(0);
    assert_eq!(s.line(0), "5");
    assert!(matches!(
        s.events[1],
        Event::SecondChanceUsed {
            player: 0,
            number: 5,
            score: ScoreBreakdown { total: 5, .. },
        }
    ));
    s.assert_turn(1);
    s.hit(1).hit(0);
    assert_eq!(s.status(0), LineStatus::Busted);
}

#[test]
fn a_surplus_second_chance_goes_to_someone_without_one() {
    let mut s = Script::new(4, "second 2 3 second second");
    s.hit(0).target(0, "second", &[1, 2], 2);
    s.assert_lines(&["second", "2", "3 second", "second"]);
}

#[test]
fn a_surplus_second_chance_is_automatic_when_there_is_no_choice() {
    let mut given = Script::new(2, "second 2 second");
    given.hit(0);
    given.assert_lines(&["second", "2 second"]);

    let mut nobody = Script::new(2, "second second second");
    nobody.hit(0);
    nobody.assert_lines(&["second", "second"]);
    assert_eq!(nobody.discards("second"), 1);
}

#[test]
fn a_surplus_second_chance_interrupts_a_flip_three() {
    let mut s = Script::new(3, "1 second 3 flip3 second 5 6 7");
    s.hit(0).target(0, "flip3", &[0, 1, 2], 1);
    s.target(1, "second", &[0, 2], 0);
    s.assert_lines(&["1 second", "second flip3 5 6", "3"]);
    s.assert_turn(1);
}

#[test]
fn the_deck_carries_over_and_the_deal_moves_left() {
    let mut s = Script::new(3, "second 2 3 4 5 6");
    s.stay(0).stay(1).stay(2).next_round();
    // Unused Second Chances do not carry over.
    s.assert_lines(&["6", "4", "5"]);
    let table = s.game.table();
    assert_eq!((table.round_number, table.dealer), (2, 0));
    assert_eq!((table.deck.total(), table.discards.total()), (88, 3));
    assert_eq!(table.totals, [0, 2, 3]);
    s.assert_turn(1);
}

#[test]
fn running_out_mid_round_reshuffles_only_the_discards() {
    let mut all = cards("1 2 3 4 5 6 7 8 9 10");
    let rest: Vec<Card> = {
        let mut counts = flip7_core::CardCounts::of(&StandardRules.build_deck());
        all.iter().for_each(|&c| counts.remove(c));
        // Keep actions out of the way: numbers first, then everything else.
        let mut rest = Vec::new();
        counts.write_cards(&mut rest);
        rest
    };
    all.extend(rest);
    let start = ScriptedStart {
        top: all,
        dealer: 1,
    };
    let names = vec!["A".into(), "B".into()];
    let mut game = InteractiveGame::scripted(Arc::new(StandardRules), names, 3, start).unwrap();
    // Take whatever comes until the first reshuffle.
    for _ in 0..1000 {
        let action = match game.action_needed() {
            ActionNeeded::HitOrStay { .. } => PlayerAction::Hit,
            ActionNeeded::ChooseTarget { options, .. } => {
                PlayerAction::ChooseTarget { target: options[0] }
            }
            ActionNeeded::RoundOver { .. } => PlayerAction::ContinueToNextRound,
            ActionNeeded::GameOver { .. } => panic!("game ended before the deck ran out"),
        };
        let events = game.apply_action(action).unwrap();
        if let Some(cards) = events.iter().find_map(|e| match e {
            Event::Reshuffled { cards } => Some(*cards),
            _ => None,
        }) {
            assert!(cards < 94 && cards > 60);
            let table = game.table();
            let kept: usize = table.lines.iter().map(|l| l.cards.len()).sum();
            assert_eq!(table.deck.total() + table.discards.total() + kept, 94);
            return;
        }
    }
    panic!("the deck never ran out");
}

#[test]
fn illegal_actions_change_nothing() {
    let mut s = Script::new(3, "1 2 3 freeze");
    let before = s.game.state_hash();
    for action in [
        PlayerAction::ChooseTarget { target: 0 },
        PlayerAction::ContinueToNextRound,
    ] {
        assert!(matches!(
            s.game.apply_action(action),
            Err(Flip7Error::UnexpectedAction { .. })
        ));
    }
    assert_eq!(s.game.state_hash(), before);
    s.stay(0).hit(1);
    let before = s.game.state_hash();
    assert_eq!(
        s.game
            .apply_action(PlayerAction::ChooseTarget { target: 0 }),
        Err(Flip7Error::InvalidTarget { target: 0 })
    );
    assert!(s.game.apply_action(PlayerAction::Hit).is_err());
    assert_eq!(s.game.state_hash(), before);
}

#[test]
fn setup_is_validated() {
    let new =
        |n: usize| InteractiveGame::new(Arc::new(StandardRules), vec![String::new(); n], 0).err();
    assert_eq!(
        new(1),
        Some(Flip7Error::NotEnoughPlayers { min: 2, got: 1 })
    );
    assert_eq!(new(9), Some(Flip7Error::TooManyPlayers { max: 8, got: 9 }));
    let scripted = |top: &str, dealer| {
        let top = cards(top);
        let start = ScriptedStart { top, dealer };
        let names = vec![String::new(); 2];
        InteractiveGame::scripted(Arc::new(StandardRules), names, 0, start).err()
    };
    assert_eq!(
        scripted("1 1", 0),
        Some(Flip7Error::InvalidScriptedDeck {
            card: Card::Number(1)
        })
    );
    assert_eq!(
        scripted("1", 2),
        Some(Flip7Error::InvalidDealer { dealer: 2 })
    );
}

/// The standard game in miniature. Also shows that a variant only has to
/// implement [`Rules`].
struct FirstToTen;

impl Rules for FirstToTen {
    fn name(&self) -> &str {
        "First to Ten"
    }
    fn min_players(&self) -> usize {
        2
    }
    fn max_players(&self) -> usize {
        8
    }
    fn build_deck(&self) -> Vec<Card> {
        StandardRules.build_deck()
    }
    fn target_score(&self) -> i32 {
        10
    }
    fn numbers_to_flip(&self) -> usize {
        7
    }
    fn flip_bonus(&self) -> i32 {
        15
    }
    fn flip_three_draws(&self) -> usize {
        3
    }
    fn reshuffles_every_round(&self) -> bool {
        false
    }

    fn may_stay(&self, line: &Line) -> bool {
        StandardRules.may_stay(line)
    }
    fn score(&self, line: &Line) -> ScoreBreakdown {
        StandardRules.score(line)
    }
    fn winners(&self, totals: &[i32]) -> Option<Vec<usize>> {
        let best = *totals.iter().max()?;
        let leaders: Vec<usize> = (0..totals.len()).filter(|&p| totals[p] == best).collect();
        (best >= self.target_score() && leaders.len() == 1).then_some(leaders)
    }
}

#[test]
fn a_tie_at_the_target_is_settled_by_another_round_for_everyone() {
    let start = ScriptedStart {
        top: cards("12 12 1 11 10 9"),
        dealer: 2,
    };
    let names = vec!["A".into(), "B".into(), "C".into()];
    let mut game = InteractiveGame::scripted(Arc::new(FirstToTen), names, 0, start).unwrap();
    let stay_all = |game: &mut InteractiveGame| {
        for _ in 0..3 {
            game.apply_action(PlayerAction::Stay).unwrap();
        }
    };
    stay_all(&mut game);
    assert!(matches!(
        game.action_needed(),
        ActionNeeded::RoundOver { .. }
    ));
    game.apply_action(PlayerAction::ContinueToNextRound)
        .unwrap();
    stay_all(&mut game);
    // Dealer is now seat 0, so 11 goes to B, 10 to C and 9 to A.
    match game.action_needed() {
        ActionNeeded::GameOver { result, winners } => {
            assert_eq!(result.totals, [21, 23, 11]);
            assert_eq!(winners, [1]);
        }
        other => panic!("expected the game to end, got {other:?}"),
    }
    assert_eq!(
        game.apply_action(PlayerAction::Hit),
        Err(Flip7Error::GameAlreadyOver)
    );
}
