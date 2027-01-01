use std::sync::Arc;

use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::card::{Card, CardCounts};
use crate::error::{Flip7Error, Result};
use crate::history::{GameHistory, RULES_REV, RoundHistory, SavedGame, ScriptedStart};
use crate::line::Line;
use crate::odds::{DrawOdds, draw_odds};
use crate::rng::{Seed, strategy_rng};
use crate::rules::{Rules, ScoreBreakdown};
use crate::strategy::{Strategy, StrategyView};
use crate::table::{ActionNeeded, Event, Frame, PlayerAction, PublicTable, Table, WhatIf};

/// A game driven one decision at a time by people, bots or a server.
pub struct InteractiveGame {
    table: Table,
    history: GameHistory,
    action_count: u64,
    recording: bool,
}

/// What to include in a [`GameView`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViewOptions {
    /// Include bust odds and the make-up of the deck. Nothing in them is
    /// secret, but they save a player the work of counting, so rated rooms
    /// leave them out. The discards are only ever given as a number of cards:
    /// together with the lines, their make-up would give the same answer.
    pub odds: bool,
}

/// What the people at the table can see. The same for every seat, because the
/// game has no secret hands; the deck order and the seed are never included.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GameView {
    pub rules_name: String,
    pub target_score: i32,
    pub names: Vec<String>,
    pub round_number: usize,
    pub dealer: usize,
    pub turn: Option<usize>,
    pub action_needed: ActionNeeded,
    pub players: Vec<PlayerView>,
    /// Unfinished Flip Threes and the cards set aside for later, innermost last.
    pub stack: Vec<Frame>,
    pub deck_size: usize,
    pub discard_size: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_counts: Option<CardCounts>,
    /// What those who stayed would have drawn, once that gives nothing away:
    /// see [`Table::what_ifs`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub what_ifs: Vec<WhatIf>,
    /// Number of actions applied so far.
    pub action_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlayerView {
    #[serde(flatten)]
    pub line: Line,
    /// What the line is worth if the round ended now.
    pub score: ScoreBreakdown,
    /// Banked total from finished rounds.
    pub total: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub odds: Option<DrawOdds>,
}

/// Ask `strategy` for its answer to the pending decision.
fn decide(
    table: &PublicTable,
    rules: &Arc<dyn Rules>,
    strategy: &dyn Strategy,
    rng: &mut dyn Rng,
) -> Result<PlayerAction> {
    if !crate::strategies::supported(strategy.name(), table.num_players(), rules.name()) {
        return Err(Flip7Error::UnsupportedBot);
    }
    let view = |me| StrategyView { me, table, rules };
    Ok(match table.action_needed(&**rules) {
        ActionNeeded::HitOrStay { player, can_stay } => {
            if !can_stay || strategy.wants_hit(&view(player), rng) {
                PlayerAction::Hit
            } else {
                PlayerAction::Stay
            }
        }
        ActionNeeded::ChooseTarget {
            player,
            card,
            options,
        } => PlayerAction::ChooseTarget {
            target: strategy.choose_target(&view(player), card, &options, rng),
        },
        ActionNeeded::RoundOver { .. } => PlayerAction::ContinueToNextRound,
        ActionNeeded::GameOver { .. } => return Err(Flip7Error::GameAlreadyOver),
    })
}

impl InteractiveGame {
    pub fn new(rules: Arc<dyn Rules>, names: Vec<String>, seed: impl Into<Seed>) -> Result<Self> {
        Self::build(rules, names, seed.into(), None, true)
    }

    /// Start from a chosen deck order.
    pub fn scripted(
        rules: Arc<dyn Rules>,
        names: Vec<String>,
        seed: impl Into<Seed>,
        start: ScriptedStart,
    ) -> Result<Self> {
        Self::build(rules, names, seed.into(), Some(start), true)
    }

    /// A game that keeps no event log, for bulk simulation.
    pub(crate) fn unrecorded(
        rules: Arc<dyn Rules>,
        names: Vec<String>,
        seed: Seed,
    ) -> Result<Self> {
        Self::build(rules, names, seed, None, false)
    }

    fn build(
        rules: Arc<dyn Rules>,
        names: Vec<String>,
        seed: Seed,
        scripted: Option<ScriptedStart>,
        recording: bool,
    ) -> Result<Self> {
        let num_players = names.len();
        let rules_name = rules.name().to_string();
        let table = match &scripted {
            Some(start) => Table::scripted(rules, num_players, &start.top, start.dealer, seed)?,
            None => Table::new(rules, num_players, seed)?,
        };
        let mut game = Self {
            table,
            history: GameHistory {
                rules_rev: RULES_REV,
                rules_name,
                seed,
                scripted,
                num_players,
                names,
                actions: Vec::new(),
                rounds: Vec::new(),
                rounds_played: 0,
                final_scores: vec![0; num_players],
                winners: Vec::new(),
                truncated: false,
            },
            action_count: 0,
            recording,
        };
        game.record();
        Ok(game)
    }

    /// Rebuild a game from its record by applying the logged actions. Never
    /// consults a strategy. The names and result in `history` are not trusted:
    /// compare [`InteractiveGame::history`] with it to verify them.
    pub fn replay(rules: Arc<dyn Rules>, history: &GameHistory) -> Result<Self> {
        let mut game = Self::build(
            rules,
            history.names.clone(),
            history.seed,
            history.scripted.clone(),
            true,
        )?;
        for &action in &history.actions {
            game.apply_action(action)?;
        }
        Ok(game)
    }

    pub fn save(&self) -> SavedGame {
        SavedGame {
            rules_rev: self.history.rules_rev,
            rules_name: self.history.rules_name.clone(),
            seed: self.history.seed,
            scripted: self.history.scripted.clone(),
            names: self.history.names.clone(),
            actions: self.history.actions.clone(),
            state_hash: Some(self.state_hash()),
        }
    }

    /// Rebuild a saved game under the current rules. It may have been saved
    /// under others: check [`SavedGame::rules_rev`], and compare
    /// [`InteractiveGame::state_hash`] to know whether it came out the same.
    pub fn restore(rules: Arc<dyn Rules>, saved: &SavedGame) -> Result<Self> {
        let mut game = Self::build(
            rules,
            saved.names.clone(),
            saved.seed,
            saved.scripted.clone(),
            true,
        )?;
        for &action in &saved.actions {
            game.apply_action(action)?;
        }
        Ok(game)
    }

    pub fn action_needed(&self) -> ActionNeeded {
        self.table.action_needed()
    }

    pub fn table(&self) -> &PublicTable {
        self.table.public()
    }

    /// Every card wherever it is; see [`Table::count_all_cards`].
    pub fn count_all_cards(&self) -> CardCounts {
        self.table.count_all_cards()
    }

    pub fn rules(&self) -> &dyn Rules {
        self.table.rules()
    }

    pub fn shared_rules(&self) -> Arc<dyn Rules> {
        self.table.shared_rules()
    }

    pub fn is_over(&self) -> bool {
        self.table.public().is_game_over()
    }

    /// Number of actions applied so far, which is the index of the next one.
    pub fn action_count(&self) -> u64 {
        self.action_count
    }

    /// The record so far. Contains the seed: see [`GameHistory`].
    pub fn history(&self) -> &GameHistory {
        &self.history
    }

    pub(crate) fn into_history(self) -> GameHistory {
        self.history
    }

    /// Apply a decision and return what everyone saw happen.
    pub fn apply_action(&mut self, action: PlayerAction) -> Result<Vec<Event>> {
        self.table.apply(action)?;
        self.action_count += 1;
        if self.recording {
            self.history.actions.push(action);
        }
        Ok(self.record())
    }

    /// Move new events into the history.
    fn record(&mut self) -> Vec<Event> {
        let events = self.table.take_events();
        for event in &events {
            match event {
                Event::RoundStarted { round_number, .. } if self.recording => {
                    self.history.rounds.push(RoundHistory {
                        round_number: *round_number,
                        events: Vec::new(),
                        result: None,
                    });
                }
                Event::RoundEnded { result } => {
                    self.history.rounds_played += 1;
                    self.history.final_scores.clone_from(&result.totals);
                    if self.recording
                        && let Some(round) = self.history.rounds.last_mut()
                    {
                        round.result = Some(result.clone());
                    }
                }
                Event::GameEnded { winners } => self.history.winners.clone_from(winners),
                _ => {}
            }
            if self.recording
                && let Some(round) = self.history.rounds.last_mut()
            {
                round.events.push(event.clone());
            }
        }
        events
    }

    /// What `strategy` would do now. Has no side effects, and gives the same
    /// answer every time for the same state.
    pub fn bot_action(&self, strategy: &dyn Strategy) -> Result<PlayerAction> {
        let table = self.table.public();
        let seat = self.action_needed().player().unwrap_or(0);
        let mut rng = strategy_rng(self.history.seed, self.action_count, seat);
        decide(table, &self.table.shared_rules(), strategy, &mut rng)
    }

    /// The decision made for a player whose time has run out. The same for
    /// everybody and easy to foresee: stay, or hit without a choice. A Freeze or
    /// Flip Three goes to the opponent in the lead, counting the points on the
    /// table, and a spare Second Chance to the one furthest behind. Ties go to
    /// the first of them after the player. Players who can only pick themselves
    /// do so.
    pub fn timeout_action(&self) -> Result<PlayerAction> {
        Ok(match self.action_needed() {
            ActionNeeded::HitOrStay { can_stay: true, .. } => PlayerAction::Stay,
            ActionNeeded::HitOrStay { .. } => PlayerAction::Hit,
            ActionNeeded::ChooseTarget {
                player,
                card,
                options,
            } => {
                let table = self.table.public();
                let seats = table.num_players();
                let worth = |p: usize| {
                    let worth = table.totals[p] + self.rules().score(&table.lines[p]).total;
                    if card == Card::SecondChance {
                        worth
                    } else {
                        -worth
                    }
                };
                let target = options
                    .into_iter()
                    .filter(|&p| p != player)
                    .min_by_key(|&p| (worth(p), (p + seats - player) % seats))
                    .unwrap_or(player);
                PlayerAction::ChooseTarget { target }
            }
            ActionNeeded::RoundOver { .. } => PlayerAction::ContinueToNextRound,
            ActionNeeded::GameOver { .. } => return Err(Flip7Error::GameAlreadyOver),
        })
    }

    pub fn view(&self, options: ViewOptions) -> GameView {
        let table = self.table.public();
        let rules = self.table.rules();
        let pool = table.draw_pool();
        let mut what_ifs = self.table.what_ifs();
        if !options.odds {
            let steps = what_ifs.iter_mut().flat_map(|w| &mut w.steps);
            steps.for_each(|step| step.odds = None);
        }
        GameView {
            rules_name: self.history.rules_name.clone(),
            target_score: rules.target_score(),
            names: self.history.names.clone(),
            round_number: table.round_number,
            dealer: table.dealer,
            turn: table.turn,
            action_needed: self.action_needed(),
            players: table
                .lines
                .iter()
                .zip(&table.totals)
                .map(|(line, &total)| PlayerView {
                    line: line.clone(),
                    score: rules.score(line),
                    total,
                    odds: (options.odds && line.is_active()).then(|| draw_odds(line, pool, rules)),
                })
                .collect(),
            stack: table.stack.clone(),
            deck_size: table.deck.total(),
            discard_size: table.discards.total(),
            deck_counts: options.odds.then_some(*pool),
            what_ifs,
            action_count: self.action_count,
        }
    }

    /// Fingerprint of the complete state, hidden deck order included. Equal
    /// hashes mean the games continue identically. FNV-1a over JSON: an
    /// integrity check, not a security primitive.
    pub fn state_hash(&self) -> String {
        #[derive(Serialize)]
        struct Everything<'a> {
            seed: Seed,
            action_count: u64,
            table: &'a PublicTable,
            deck: &'a [Card],
        }
        let bytes = serde_json::to_vec(&Everything {
            seed: self.history.seed,
            action_count: self.action_count,
            table: self.table.public(),
            deck: self.table.secret_deck(),
        })
        .expect("game state serializes");
        let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, &b| {
            (hash ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3)
        });
        format!("{hash:016x}")
    }
}

/// Play a whole game between strategies. `max_rounds` guards against
/// strategies that never score.
pub fn play_game(
    rules: Arc<dyn Rules>,
    strategies: &[&dyn Strategy],
    seed: u64,
    max_rounds: usize,
    recording: bool,
) -> Result<GameHistory> {
    if strategies
        .iter()
        .any(|s| !crate::strategies::supported(s.name(), strategies.len(), rules.name()))
    {
        return Err(Flip7Error::UnsupportedBot);
    }
    let names = strategies.iter().map(|s| s.name().to_string()).collect();
    let mut game = if recording {
        InteractiveGame::new(rules, names, seed)?
    } else {
        InteractiveGame::unrecorded(rules, names, seed.into())?
    };
    while !game.is_over() {
        let action = match game.action_needed().player() {
            Some(seat) => game.bot_action(strategies[seat])?,
            None if game.table().round_number >= max_rounds => {
                game.history.truncated = true;
                break;
            }
            None => PlayerAction::ContinueToNextRound,
        };
        game.apply_action(action)?;
    }
    Ok(game.into_history())
}
