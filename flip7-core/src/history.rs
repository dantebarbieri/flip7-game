use serde::{Deserialize, Serialize};

use crate::card::Card;
use crate::rng::Seed;
use crate::table::{Event, PlayerAction, RoundResult};

/// Engine revision. Bump whenever a change would make a stored action log
/// replay to a different game.
pub const RULES_REV: u32 = 1;

/// A deck order chosen by hand instead of shuffled from the seed. The seed
/// still decides any later reshuffle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScriptedStart {
    /// The first cards off the deck; the rest follow in canonical order.
    pub top: Vec<Card>,
    pub dealer: usize,
}

/// Full record of a game. The seed, the scripted start if any, and `actions`
/// are enough to rebuild it; `rounds` lets a viewer replay it without doing so.
///
/// The seed gives away the deck, so this must not leave the server while an
/// online game is in progress.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameHistory {
    pub rules_rev: u32,
    pub rules_name: String,
    pub seed: Seed,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scripted: Option<ScriptedStart>,
    pub num_players: usize,
    /// Strategy or player name per seat.
    pub names: Vec<String>,
    pub actions: Vec<PlayerAction>,
    pub rounds: Vec<RoundHistory>,
    /// Complete rounds, counted even when `rounds` is not recorded.
    pub rounds_played: usize,
    pub final_scores: Vec<i32>,
    /// Empty until the game is over.
    pub winners: Vec<usize>,
    /// The driver gave up before anyone won.
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundHistory {
    pub round_number: usize,
    pub events: Vec<Event>,
    /// `None` while the round is in progress.
    pub result: Option<RoundResult>,
}

/// A game reduced to what is needed to rebuild it, for save files. Like
/// [`GameHistory`] it gives away the deck, so it is for local games and
/// finished online ones.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedGame {
    pub rules_rev: u32,
    pub rules_name: String,
    pub seed: Seed,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scripted: Option<ScriptedStart>,
    pub names: Vec<String>,
    pub actions: Vec<PlayerAction>,
    /// `InteractiveGame::state_hash` when it was saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_hash: Option<String>,
}
