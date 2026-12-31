use flip7_core::{Event, GameView, PlayerAction, RoundResult};
use serde::{Deserialize, Serialize};

use crate::store::LedgerMode;

/// Identifies a person in a room for as long as they stay. Not a secret: the
/// session token is what proves who someone is.
pub type MemberId = u32;

/// Client to server. Unknown fields are refused so that a client and a server
/// that have drifted apart find out.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum ClientMessage {
    /// Always the first frame. In the socket rather than its URL, which ends up
    /// in access logs.
    Join {
        session_token: String,
    },
    /// The second frame, for seats that belong to an account.
    Hello {
        #[allow(dead_code)]
        token: String,
    },
    /// Put a bot in a seat, or empty it. Host, in the lobby.
    ConfigureSlot {
        slot: usize,
        bot: Option<String>,
    },
    SetOdds {
        odds: bool,
    },
    /// Choose a rule set by name.
    SetRules {
        rules: String,
    },
    SetTurnTimer {
        secs: Option<u64>,
    },
    KickPlayer {
        slot: usize,
    },
    PromoteHost {
        slot: usize,
    },
    StartGame,
    /// `index` is the number of actions the client has seen, so that a click
    /// that arrives twice or too late does nothing.
    Action {
        index: u64,
        action: PlayerAction,
    },
    /// Ready for the next round.
    Ready {
        index: u64,
    },
    /// Back to the lobby after a game. Host.
    PlayAgain,
    TakeSlot {
        slot: usize,
    },
    BecomeSpectator,
    /// Give up a seat in the lobby at once.
    Leave,
    Ping,
}

/// Who made a decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum By {
    Player,
    Bot,
    /// The player's time ran out.
    Timeout,
    /// Nobody's decision: the deal and the start of a round.
    Table,
}

/// Time left to decide. It includes the time it takes to watch what just
/// happened, so it can start above the limit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Clock {
    pub left_ms: u64,
    pub limit_ms: u64,
}

/// Server to client. Everyone at a table sees the same thing. While a game is
/// on, nothing here may give away the seed or the order of the deck.
#[derive(Debug, Serialize)]
#[serde(tag = "type")]
pub enum ServerMessage {
    /// Which member of the room this connection is.
    Welcome {
        member: MemberId,
    },
    RoomState {
        state: RoomState,
    },
    /// The whole table: on joining, and to catch up after missing something.
    Sync {
        view: GameView,
        rounds: Vec<RoundResult>,
        clock: Option<Clock>,
        ready: Vec<usize>,
    },
    /// One decision and what came of it. `action` is `None` for the first deal.
    Step {
        action: Option<PlayerAction>,
        seat: Option<usize>,
        by: By,
        events: Vec<Event>,
        view: GameView,
        clock: Option<Clock>,
    },
    /// Seats that are ready for the next round.
    Ready {
        seats: Vec<usize>,
    },
    /// The time left changed without anything happening.
    Clock {
        clock: Option<Clock>,
    },
    Kicked {
        reason: String,
    },
    Error {
        code: String,
        message: String,
    },
    /// The server is about to be updated and nothing was done. Send the same
    /// message again after `retry_after_ms`.
    Paused {
        retry_after_ms: u64,
    },
    Pong,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind")]
pub enum PlayerSlotType {
    Human,
    Bot { strategy: String },
    Empty,
}

#[derive(Debug, Clone, Serialize)]
pub struct SeatState {
    /// `None` for bots and empty seats.
    pub member: Option<MemberId>,
    pub name: String,
    pub player_type: PlayerSlotType,
    pub connected: bool,
    /// Seconds since they lost their connection.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub away_secs: Option<u64>,
    /// A bot plays on for someone who left a rated game.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub forfeited: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpectatorState {
    pub member: MemberId,
    pub name: String,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoomState {
    pub room_code: String,
    pub phase: String,
    /// Seat of the host.
    pub host: usize,
    pub seats: Vec<SeatState>,
    pub spectators: Vec<SpectatorState>,
    /// Whether the table shows the odds of a bust. Never in rated games.
    pub odds: bool,
    pub turn_timer_secs: Option<u64>,
    /// Name of the rule set.
    pub rules: String,
    /// How the game counts for signed-in players, once that is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ledger: Option<LedgerMode>,
    /// A matchmaking room: "waiting" for its players, "starting" or "playing".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue: Option<String>,
    /// The last finished game, for `GET /api/replays/{ref}`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_replay_ref: Option<String>,
    /// Members who may see that replay. Left out when anyone may.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay_for: Option<Vec<MemberId>>,
}

#[derive(Debug, Deserialize)]
pub struct CreateRoomRequest {
    pub player_name: String,
    #[serde(default)]
    pub odds: bool,
}

#[derive(Debug, Serialize)]
pub struct CreateRoomResponse {
    pub room_code: String,
    pub session_token: String,
}

/// To take a seat or to watch.
#[derive(Debug, Deserialize)]
pub struct JoinRoomRequest {
    pub player_name: String,
}

#[derive(Debug, Serialize)]
pub struct JoinRoomResponse {
    pub session_token: String,
}

#[derive(Debug, Serialize)]
pub struct JoinedParty {
    pub room_code: String,
    pub session_token: String,
    /// Whether this opened the room.
    pub created: bool,
}

#[derive(Debug, Serialize)]
pub struct RoomInfoResponse {
    pub room_code: String,
    pub phase: String,
    pub players: usize,
    pub seats: usize,
}

#[derive(Debug, Serialize)]
pub struct MetaResponse {
    pub bots: Vec<String>,
    /// Only when accounts are enabled.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accounts: Option<AccountsMeta>,
}

#[derive(Debug, Serialize)]
pub struct AccountsMeta {
    pub public_url: String,
    pub rated_pool: String,
    pub casual_pool: String,
    /// What a matchmaking request must name.
    pub variant: String,
    pub rules_version: String,
}

/// A room where the signed-in account has a seat.
#[derive(Debug, Serialize)]
pub struct MyRoom {
    pub room_code: String,
    pub phase: String,
    pub names: Vec<String>,
    pub your_turn: bool,
}
