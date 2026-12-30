#![allow(dead_code)]

use std::sync::Arc;

use flip7_core::{
    ActionNeeded, Card, Event, InteractiveGame, PlayerAction, Rules, ScriptedStart, StandardRules,
};

pub fn cards(codes: &str) -> Vec<Card> {
    codes
        .split_whitespace()
        .map(|c| c.parse().unwrap())
        .collect()
}

/// A game with a scripted deck. The last seat deals, so seat 0 goes first.
pub struct Script {
    pub game: InteractiveGame,
    pub events: Vec<Event>,
}

impl Script {
    pub fn new(players: usize, deck: &str) -> Self {
        Self::with(Arc::new(StandardRules), players, deck)
    }

    pub fn with(rules: Arc<dyn Rules>, players: usize, deck: &str) -> Self {
        let names = (0..players).map(|p| format!("P{p}")).collect();
        let start = ScriptedStart {
            top: cards(deck),
            dealer: players - 1,
        };
        let game = InteractiveGame::scripted(rules, names, 1, start).unwrap();
        let events = game.history().rounds[0].events.clone();
        Self { game, events }
    }

    fn act(&mut self, action: PlayerAction) -> &mut Self {
        self.events = self.game.apply_action(action).unwrap();
        self
    }

    fn expect_turn(&self, player: usize) {
        match self.game.action_needed() {
            ActionNeeded::HitOrStay { player: p, .. } if p == player => {}
            other => panic!("expected player {player} to hit or stay, got {other:?}"),
        }
    }

    pub fn hit(&mut self, player: usize) -> &mut Self {
        self.expect_turn(player);
        self.act(PlayerAction::Hit)
    }

    pub fn stay(&mut self, player: usize) -> &mut Self {
        self.expect_turn(player);
        self.act(PlayerAction::Stay)
    }

    /// Check who chooses, for which card and between whom, then choose.
    pub fn target(&mut self, player: usize, card: &str, options: &[usize], to: usize) -> &mut Self {
        assert_eq!(
            self.game.action_needed(),
            ActionNeeded::ChooseTarget {
                player,
                card: card.parse().unwrap(),
                options: options.to_vec(),
            }
        );
        self.act(PlayerAction::ChooseTarget { target: to })
    }

    pub fn next_round(&mut self) -> &mut Self {
        self.act(PlayerAction::ContinueToNextRound)
    }

    pub fn line(&self, player: usize) -> String {
        let codes: Vec<String> = self.game.table().lines[player]
            .cards
            .iter()
            .map(|c| c.to_string())
            .collect();
        codes.join(" ")
    }

    pub fn round_scores(&self) -> Vec<i32> {
        match self.game.action_needed() {
            ActionNeeded::RoundOver { result } | ActionNeeded::GameOver { result, .. } => {
                result.round_scores
            }
            other => panic!("round is not over: {other:?}"),
        }
    }
}
