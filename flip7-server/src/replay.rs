//! The record of a finished game, as stored and as sent to its players.
//!
//! It contains the seed and so the whole deck. One may exist only once its game
//! is over.

use flip7_core::{GameHistory, InteractiveGame};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::store::{self, GameConfig, SeatRecord};

/// Bump when the shape changes in a way an older viewer cannot read.
pub const REPLAY_FORMAT: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReplayBundle {
    pub replay_format: u32,
    pub game: String,
    pub engine_build: String,
    /// "online" or "local".
    pub mode: String,
    pub turn_timer_secs: Option<u64>,
    pub odds: bool,
    pub seats: Vec<ReplaySeat>,
    pub state_hash: String,
    pub history: GameHistory,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReplaySeat {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub forfeited: bool,
}

pub fn build(
    seats: &[SeatRecord],
    config: &GameConfig,
    game: &InteractiveGame,
) -> Result<Vec<u8>, String> {
    let bundle = ReplayBundle {
        replay_format: REPLAY_FORMAT,
        game: "flip7".to_string(),
        engine_build: store::engine_build(),
        mode: if config.local { "local" } else { "online" }.to_string(),
        turn_timer_secs: config.turn_timer_secs,
        odds: config.odds,
        seats: seats
            .iter()
            .enumerate()
            .map(|(i, seat)| ReplaySeat {
                name: seat.name.clone(),
                bot: seat.bot_strategy.clone(),
                account_id: seat.account_id,
                forfeited: config.forfeited(i),
            })
            .collect(),
        state_hash: game.state_hash(),
        history: game.history().clone(),
    };
    serde_json::to_vec(&bundle).map_err(|e| e.to_string())
}
