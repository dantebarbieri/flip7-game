//! One table: who sits at it, the game being played, and the clock.
//!
//! Everything that moves a game forward goes through [`Room::commit`], which
//! writes a decision to the store before anyone hears of it. [`Room::tick`] does
//! whatever is due and says when to look again; `ws::run_game` calls it.

use std::sync::Arc;
use std::time::{Duration, Instant};

use flip7_core::{
    ActionNeeded, GameView, InteractiveGame, PlayerAction, Rules, Seed, StandardRules, ViewOptions,
    playback_ms, rules_by_name,
    strategies::{playable_strategies, supported},
    strategy_by_name,
};
use game_accounts::client::unix_now;
use game_accounts::protocol::{AbandonReason, OutcomeKind, SeatOutcome, Terminal, TurnState};
use tokio::sync::{Notify, broadcast};
use uuid::Uuid;

use crate::accounts::{self, Accounts, SeatAccount};
use crate::blocking;
use crate::history;
use crate::limits::{IpKey, MAX_SPECTATORS};
use crate::messages::{
    By, Clock, MemberId, PlayerSlotType, RoomState, SeatState, ServerMessage, SpectatorState,
};
use crate::queue::{QueueInfo, QueuedStart};
use crate::replay::{self, REPLAY_FORMAT};
use crate::session::SessionToken;
use crate::store::{
    self, ActionRecord, FinishRecord, GameConfig, GameRoomRecord, LedgerMode, LedgerStage,
    PAUSED_RETRY_MS, SeatRecord, Store,
};

pub const MAX_SEATS: usize = 8;
pub const MIN_SEATS: usize = 2;
const LONGEST_NAME: usize = 20;
/// What bots at a table are called, whoever comes first. The app has the same
/// list for games on one device.
pub const FRIENDLY_NAMES: [&str; 2 * MAX_SEATS] = [
    "Mia", "Leo", "Zoe", "Max", "Eva", "Sam", "Ivy", "Kai", "Ben", "Ana", "Theo", "Nia", "Finn",
    "Lily", "Omar", "Ruby",
];
const BROADCAST_CAPACITY: usize = 256;
const DEFAULT_TURN_TIMER_SECS: u64 = 60;
const TURN_TIMER_CHOICES: std::ops::RangeInclusive<u64> = 5..=600;

/// How long someone may be gone in the lobby before their seat is freed.
const LOBBY_KICK: Duration = Duration::from_secs(60);
/// The same at a party, where people go back to their messages for a while.
const PARTY_KICK: Duration = Duration::from_secs(600);
const HOST_KICK: Duration = Duration::from_secs(10);
const SPECTATOR_KICK: Duration = Duration::from_secs(300);

/// Longest the clock waits for an app to catch up with what happened.
const MAX_BACKLOG: Duration = Duration::from_secs(30);
/// How often to look at things that can change without anyone doing anything.
const POLL: Duration = Duration::from_secs(1);

/// How long things take when nobody is in a hurry.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// A bot waits about as long as it takes to watch the last move, within
    /// these bounds.
    pub bot_min: Duration,
    pub bot_max: Duration,
    /// How long the result of a round stays up if not everyone is ready.
    pub between_rounds: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            bot_min: Duration::from_millis(500),
            bot_max: Duration::from_millis(2500),
            between_rounds: Duration::from_secs(20),
        }
    }
}

/// Why nothing happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The server is quiesced for an update. Try again.
    Paused,
    /// The game has moved on since the client decided.
    Stale,
    No(String),
}

impl From<&str> for Refusal {
    fn from(why: &str) -> Self {
        Self::No(why.to_string())
    }
}

impl From<String> for Refusal {
    fn from(why: String) -> Self {
        Self::No(why)
    }
}

impl From<rusqlite::Error> for Refusal {
    fn from(error: rusqlite::Error) -> Self {
        if store::is_paused_error(&error) {
            return Self::Paused;
        }
        tracing::error!("could not write to the store: {error}");
        Self::from("The server could not save that. Please try again.")
    }
}

pub type Outcome<T = ()> = Result<T, Refusal>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoomPhase {
    Lobby,
    InGame,
    GameOver,
}

impl RoomPhase {
    pub fn label(self) -> &'static str {
        match self {
            Self::Lobby => "lobby",
            Self::InGame => "in_game",
            Self::GameOver => "game_over",
        }
    }
}

/// A message on its way to the connections of a room.
#[derive(Debug, Clone)]
pub struct Envelope {
    /// `None` for everyone.
    pub to: Option<MemberId>,
    pub body: Option<Arc<str>>,
    /// Close the connection after this, with a code and a reason.
    pub close: Option<(u16, &'static str)>,
}

/// Close code when the same seat connects from somewhere else.
pub const CLOSE_REPLACED: u16 = 4409;
/// Close code for someone who no longer belongs in the room.
pub const CLOSE_KICKED: u16 = 4403;

/// Whether someone is here, through which connection, and if not since when.
#[derive(Debug, Clone, Default)]
pub struct Presence {
    conn: Option<u64>,
    pub gone_since: Option<Instant>,
}

impl Presence {
    fn away() -> Self {
        Self {
            conn: None,
            gone_since: Some(Instant::now()),
        }
    }

    pub fn connected(&self) -> bool {
        self.conn.is_some()
    }

    fn gone_for(&self, limit: Duration) -> bool {
        self.gone_since
            .is_some_and(|since| since.elapsed() >= limit)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlotAccount {
    pub id: Uuid,
    pub guest: bool,
}

#[derive(Debug, Clone)]
pub struct PlayerSlot {
    pub name: String,
    pub slot_type: PlayerSlotType,
    /// Set for people, and for those whose seat a bot took over.
    pub member: Option<MemberId>,
    pub session_token: Option<SessionToken>,
    pub presence: Presence,
    pub account: Option<SlotAccount>,
}

impl PlayerSlot {
    fn empty() -> Self {
        Self {
            name: String::new(),
            slot_type: PlayerSlotType::Empty,
            member: None,
            session_token: None,
            presence: Presence::default(),
            account: None,
        }
    }

    pub fn bot(strategy: String, name: String) -> Self {
        Self {
            name,
            slot_type: PlayerSlotType::Bot { strategy },
            ..Self::empty()
        }
    }

    pub fn is_human(&self) -> bool {
        self.slot_type == PlayerSlotType::Human
    }

    fn is_empty(&self) -> bool {
        self.slot_type == PlayerSlotType::Empty
    }

    pub fn connected(&self) -> bool {
        self.presence.connected()
    }

    pub fn strategy(&self) -> Option<&str> {
        match &self.slot_type {
            PlayerSlotType::Bot { strategy } => Some(strategy),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Spectator {
    pub name: String,
    pub member: MemberId,
    pub session_token: SessionToken,
    pub presence: Presence,
    pub account: Option<SlotAccount>,
}

/// Someone new to the room.
pub struct Newcomer {
    pub name: String,
    pub token: SessionToken,
    pub account: Option<SlotAccount>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Seat(usize),
    Spectator(usize),
}

pub struct Room {
    pub code: String,
    pub phase: RoomPhase,
    /// Seat of the host.
    pub creator: usize,
    pub players: Vec<PlayerSlot>,
    pub spectators: Vec<Spectator>,
    pub game: Option<InteractiveGame>,
    /// Goes up with every game, so that the task driving one knows when to stop.
    pub game_serial: u64,
    pub last_activity: Instant,
    pub tx: broadcast::Sender<Envelope>,
    /// Wakes the task driving the game.
    pub wake: Arc<Notify>,
    pub turn_timer_secs: Option<u64>,
    /// The host's wish; see [`Room::shows_odds`].
    odds: bool,
    /// For the next game; one that is on has its own.
    rules: Arc<dyn Rules>,
    pub pace: Pace,
    /// When everyone has seen what happened, if they watch at normal speed.
    shown_until: Instant,
    /// When the time for the pending decision starts running. Often a little in
    /// the future.
    turn_start: Option<Instant>,
    bot_at: Instant,
    ready: Vec<MemberId>,
    /// `None` only in tests that build rooms directly.
    pub store: Option<Arc<Store>>,
    /// Key of the current or last game in the store.
    pub local_ref: Option<String>,
    pub last_replay_ref: Option<String>,
    /// Who may see that replay, unless anyone may.
    replay_for: Option<Vec<MemberId>>,
    pub accounts: Option<Arc<Accounts>>,
    /// How the current game reports to the accounts ledger.
    pub ledger: Option<LedgerMode>,
    pub started_at: Option<i64>,
    pub human_actions: u64,
    /// `(seat, unix time)` of seats that forfeited this game.
    pub forfeits: Vec<(usize, i64)>,
    turn_rev: u64,
    /// Set for rooms made by matchmaking.
    pub queue: Option<QueueInfo>,
    pub forfeit_grace: Duration,
    /// When penalties last became allowed again after accounts was down. The
    /// time anyone may be gone starts over from here.
    pub penalties_up_since: Option<Instant>,
    penalties_down: bool,
    pub created_by: Option<IpKey>,
    /// The party link that leads here.
    pub party: Option<Uuid>,
    last_member: MemberId,
    last_conn: u64,
}

pub type SharedRoom = Arc<tokio::sync::Mutex<Room>>;

/// A name fit to show to others: one line, no invisible characters, not long.
pub fn clean_name(name: &str) -> String {
    let hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    let shown: String = name
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|&c| !hidden(c))
        .collect();
    let words: Vec<&str> = shown.split(' ').filter(|w| !w.is_empty()).collect();
    let short: String = words.join(" ").chars().take(LONGEST_NAME).collect();
    match short.trim_end() {
        "" => "Player".to_string(),
        name => name.to_string(),
    }
}

pub fn bot_names() -> Vec<String> {
    playable_strategies()
        .iter()
        .map(|s| s.name().to_string())
        .collect()
}

impl Room {
    /// A lobby with `seats` empty seats.
    pub fn new(code: String, seats: usize) -> Self {
        let now = Instant::now();
        Self {
            code,
            phase: RoomPhase::Lobby,
            creator: 0,
            players: vec![PlayerSlot::empty(); seats],
            spectators: Vec::new(),
            game: None,
            game_serial: 0,
            last_activity: now,
            tx: broadcast::channel(BROADCAST_CAPACITY).0,
            wake: Arc::new(Notify::new()),
            turn_timer_secs: Some(DEFAULT_TURN_TIMER_SECS),
            odds: false,
            rules: Arc::new(StandardRules),
            pace: Pace::default(),
            shown_until: now,
            turn_start: None,
            bot_at: now,
            ready: Vec::new(),
            store: None,
            local_ref: None,
            last_replay_ref: None,
            replay_for: None,
            accounts: None,
            ledger: None,
            started_at: None,
            human_actions: 0,
            forfeits: Vec::new(),
            turn_rev: 0,
            queue: None,
            forfeit_grace: accounts::FORFEIT_GRACE,
            penalties_up_since: None,
            penalties_down: false,
            created_by: None,
            party: None,
            last_member: 0,
            last_conn: 0,
        }
    }

    pub fn touch(&mut self) {
        self.last_activity = Instant::now();
    }

    // --- People ---

    fn next_member(&mut self) -> MemberId {
        self.last_member += 1;
        self.last_member
    }

    /// `name`, or `name 2` if someone at the table has it. Bots do not count:
    /// they give way, see [`Room::rename_bots`].
    fn unique_name(&self, name: &str) -> String {
        let taken = |name: &str| {
            let name = name.to_lowercase();
            self.players
                .iter()
                .any(|p| p.is_human() && p.name.to_lowercase() == name)
        };
        let mut unique = name.to_string();
        let mut n = 2;
        while taken(&unique) {
            unique = format!("{name} {n}");
            n += 1;
        }
        unique
    }

    /// The first friendly name that nobody at the table has.
    pub fn bot_name(&self) -> String {
        let free = |name: &&str| {
            let name = name.to_lowercase();
            !self.players.iter().any(|p| p.name.to_lowercase() == name)
        };
        let name = FRIENDLY_NAMES.into_iter().find(free);
        name.expect("more names than seats").to_string()
    }

    /// Give another name to bots that share theirs with a person, and to those
    /// still called after their strategy, as in games from before bots had names.
    /// Only before a game: the names in one are fixed.
    fn rename_bots(&mut self) {
        for i in 0..self.players.len() {
            let bot = &self.players[i];
            let Some(strategy) = bot.strategy() else {
                continue;
            };
            let name = bot.name.to_lowercase();
            let shared = |p: &PlayerSlot| p.is_human() && p.name.to_lowercase() == name;
            let number = bot.name.strip_prefix(strategy);
            if self.players.iter().any(shared)
                || number.is_some_and(|n| n.is_empty() || n.starts_with(' '))
            {
                self.players[i].name = self.bot_name();
            }
        }
    }

    /// Name the person in a seat that was kept for them.
    pub fn name_player(&mut self, slot: usize, name: &str) {
        self.players[slot].name = clean_name(name);
        self.rename_bots();
    }

    /// Put someone in a seat, whoever or whatever was in it.
    pub fn seat(&mut self, slot: usize, who: Newcomer) -> MemberId {
        self.players[slot] = PlayerSlot::empty();
        let member = self.next_member();
        self.players[slot] = PlayerSlot {
            name: self.unique_name(&clean_name(&who.name)),
            slot_type: PlayerSlotType::Human,
            member: Some(member),
            session_token: Some(who.token),
            presence: Presence::away(),
            account: who.account,
        };
        self.rename_bots();
        self.touch();
        member
    }

    /// First empty seat, or else the first with a bot in it.
    pub fn free_seat(&self) -> Option<usize> {
        let find = |test: fn(&PlayerSlot) -> bool| self.players.iter().position(test);
        find(PlayerSlot::is_empty).or_else(|| find(|p| p.strategy().is_some()))
    }

    pub fn add_spectator(&mut self, who: Newcomer) -> Outcome<MemberId> {
        if self.spectators.len() >= MAX_SPECTATORS {
            return Err("There is no more room to watch".into());
        }
        let member = self.next_member();
        self.spectators.push(Spectator {
            name: clean_name(&who.name),
            member,
            session_token: who.token,
            presence: Presence::away(),
            account: who.account,
        });
        self.touch();
        Ok(member)
    }

    pub fn role(&self, member: MemberId) -> Option<Role> {
        let seat = self.players.iter().position(|p| p.member == Some(member));
        seat.map(Role::Seat).or_else(|| {
            let watching = self.spectators.iter().position(|s| s.member == member);
            watching.map(Role::Spectator)
        })
    }

    fn presence(&mut self, member: MemberId) -> Option<&mut Presence> {
        Some(match self.role(member)? {
            Role::Seat(i) => &mut self.players[i].presence,
            Role::Spectator(i) => &mut self.spectators[i].presence,
        })
    }

    pub fn account_of(&self, member: MemberId) -> Option<SlotAccount> {
        match self.role(member)? {
            Role::Seat(i) => self.players[i].account,
            Role::Spectator(i) => self.spectators[i].account,
        }
    }

    /// Someone's connection is up. Returns its number for
    /// [`Room::disconnect`]. An older connection of theirs is closed.
    pub fn connect(&mut self, member: MemberId) -> Option<u64> {
        self.last_conn += 1;
        let conn = self.last_conn;
        let presence = self.presence(member)?;
        let replaced = presence.conn.replace(conn).is_some();
        presence.gone_since = None;
        if replaced {
            let close = Some((CLOSE_REPLACED, "opened somewhere else"));
            self.post(Some(member), None, close);
        }
        self.touch();
        Some(conn)
    }

    pub fn disconnect(&mut self, member: MemberId, conn: u64) {
        let Some(presence) = self.presence(member) else {
            return;
        };
        if presence.conn == Some(conn) {
            *presence = Presence::away();
            self.touch();
            self.wake.notify_one();
            self.send_room_state();
        }
    }

    /// Free the seats of people who have been gone too long, and find another
    /// host. Returns the sessions that ended.
    pub fn sweep(&mut self) -> Vec<SessionToken> {
        let mut ended = Vec::new();
        let mut changed = false;
        let host = &self.players[self.creator];
        if self.phase != RoomPhase::InGame
            && (!host.is_human() || host.presence.gone_for(HOST_KICK))
        {
            let other = self
                .players
                .iter()
                .position(|p| p.is_human() && p.connected());
            if let Some(other) = other {
                self.creator = other;
                changed = true;
            }
        }
        // Matchmaking holds seats until its own deadline.
        if self.phase == RoomPhase::Lobby && self.queue.is_none() {
            let limit = if self.party.is_some() {
                PARTY_KICK
            } else {
                LOBBY_KICK
            };
            for i in 0..self.players.len() {
                let p = &self.players[i];
                if i != self.creator && p.is_human() && p.presence.gone_for(limit) {
                    ended.extend(self.vacate(i));
                    changed = true;
                }
            }
        }
        let before = self.spectators.len();
        self.spectators.retain(|s| {
            let stay = !s.presence.gone_for(SPECTATOR_KICK);
            if !stay {
                ended.push(s.session_token.clone());
            }
            stay
        });
        if changed || self.spectators.len() != before {
            self.send_room_state();
        }
        ended
    }

    fn vacate(&mut self, slot: usize) -> Option<SessionToken> {
        std::mem::replace(&mut self.players[slot], PlayerSlot::empty()).session_token
    }

    // --- The lobby ---

    fn in_lobby(&self) -> Outcome {
        match self.phase {
            RoomPhase::Lobby => Ok(()),
            _ => Err("Not during a game".into()),
        }
    }

    fn slot(&self, slot: usize) -> Outcome<&PlayerSlot> {
        self.players.get(slot).ok_or("There is no such seat".into())
    }

    pub fn configure_slot(&mut self, slot: usize, bot: Option<String>) -> Outcome {
        self.in_lobby()?;
        if self.slot(slot)?.is_human() {
            return Err("Someone is sitting there".into());
        }
        if let Some(strategy) = bot.as_deref() {
            strategy_by_name(strategy).ok_or("There is no such bot")?;
            let count = self.players.iter().filter(|p| !p.is_empty()).count()
                + usize::from(self.players[slot].is_empty());
            if !supported(strategy, count, self.rules.name()) {
                return Err("Grandmaster requires two players and Standard rules".into());
            }
        }
        let before = std::mem::replace(&mut self.players[slot], PlayerSlot::empty());
        if let Some(strategy) = bot {
            // One that only plays differently from now on keeps its name.
            let name = match before.strategy() {
                Some(_) => before.name,
                None => self.bot_name(),
            };
            self.players[slot] = PlayerSlot::bot(strategy, name);
        }
        self.touch();
        Ok(())
    }

    pub fn set_odds(&mut self, odds: bool) -> Outcome {
        self.in_lobby()?;
        self.odds = odds;
        self.touch();
        Ok(())
    }

    pub fn set_rules(&mut self, name: &str) -> Outcome {
        self.in_lobby()?;
        self.rules = rules_by_name(name).ok_or("There are no such rules")?;
        self.touch();
        Ok(())
    }

    pub fn set_turn_timer(&mut self, secs: Option<u64>) -> Outcome {
        self.in_lobby()?;
        if secs.is_some_and(|secs| !TURN_TIMER_CHOICES.contains(&secs)) {
            return Err("The time for a turn must be between 5 seconds and 10 minutes".into());
        }
        self.turn_timer_secs = secs;
        self.touch();
        Ok(())
    }

    pub fn kick(&mut self, slot: usize) -> Outcome<Option<SessionToken>> {
        self.in_lobby()?;
        if slot == self.creator || !self.slot(slot)?.is_human() {
            return Err("You can only remove other people".into());
        }
        let kicked = ServerMessage::Kicked {
            reason: "The host removed you from the table".to_string(),
        };
        let member = self.players[slot].member;
        self.post(member, Some(&kicked), Some((CLOSE_KICKED, "removed")));
        let token = self.vacate(slot);
        self.touch();
        Ok(token)
    }

    pub fn promote_host(&mut self, slot: usize) -> Outcome {
        if !self.slot(slot)?.is_human() {
            return Err("Only a person can be the host".into());
        }
        self.creator = slot;
        self.touch();
        Ok(())
    }

    /// Move to an empty or a bot's seat, from another or from the spectators.
    pub fn take_slot(&mut self, member: MemberId, slot: usize) -> Outcome {
        self.in_lobby()?;
        if self.slot(slot)?.is_human() {
            return Err("Someone is sitting there".into());
        }
        match self.role(member).ok_or("You are not in this room")? {
            Role::Seat(from) => {
                self.players[slot] =
                    std::mem::replace(&mut self.players[from], PlayerSlot::empty());
                if self.creator == from {
                    self.creator = slot;
                }
            }
            Role::Spectator(i) => {
                let s = self.spectators.remove(i);
                self.players[slot] = PlayerSlot::empty();
                self.players[slot] = PlayerSlot {
                    name: self.unique_name(&s.name),
                    slot_type: PlayerSlotType::Human,
                    member: Some(s.member),
                    session_token: Some(s.session_token),
                    presence: s.presence,
                    account: s.account,
                };
                self.rename_bots();
            }
        }
        self.touch();
        Ok(())
    }

    pub fn become_spectator(&mut self, slot: usize) -> Outcome {
        self.in_lobby()?;
        if self.spectators.len() >= MAX_SPECTATORS {
            return Err("There is no more room to watch".into());
        }
        let others = |(i, p): (usize, &PlayerSlot)| i != slot && p.is_human();
        if slot == self.creator && !self.players.iter().enumerate().any(others) {
            return Err("Someone has to be the host".into());
        }
        let p = std::mem::replace(&mut self.players[slot], PlayerSlot::empty());
        let (Some(member), Some(session_token)) = (p.member, p.session_token) else {
            return Err("There is nobody in that seat".into());
        };
        self.spectators.push(Spectator {
            name: p.name,
            member,
            session_token,
            presence: p.presence,
            account: p.account,
        });
        self.hand_over_host(slot);
        self.touch();
        Ok(())
    }

    /// Someone gives up their seat or stops watching. During a game a seat is
    /// kept, so closing the page is all there is to it.
    pub fn leave(&mut self, member: MemberId) -> Outcome<Option<SessionToken>> {
        match self.role(member) {
            None => Ok(None),
            Some(Role::Spectator(i)) => Ok(Some(self.spectators.remove(i).session_token)),
            Some(Role::Seat(i)) => {
                self.in_lobby()?;
                let token = self.vacate(i);
                self.hand_over_host(i);
                Ok(token)
            }
        }
    }

    fn hand_over_host(&mut self, from: usize) {
        if self.creator == from {
            let here = self
                .players
                .iter()
                .position(|p| p.is_human() && p.connected());
            let anyone = || self.players.iter().position(PlayerSlot::is_human);
            self.creator = here.or_else(anyone).unwrap_or(from);
        }
    }

    pub fn play_again(&mut self) -> Outcome {
        if self.phase != RoomPhase::GameOver {
            return Err("The game is not over".into());
        }
        self.game = None;
        self.phase = RoomPhase::Lobby;
        self.queue = None;
        self.ledger = None;
        self.turn_start = None;
        self.players.resize_with(MAX_SEATS, PlayerSlot::empty);
        // Whoever lost their seat to a bot gets it back.
        for (seat, _) in std::mem::take(&mut self.forfeits) {
            let p = &mut self.players[seat];
            if p.member.is_some() {
                p.slot_type = PlayerSlotType::Human;
            }
        }
        self.rename_bots();
        self.touch();
        Ok(())
    }

    // --- The game ---

    pub fn start_game(&mut self) -> Outcome {
        self.start_game_with(None)
    }

    /// Start a game with everyone at the table, closing up empty seats.
    /// `queued` is a matchmaking game that accounts already knows about.
    pub fn start_game_with(&mut self, queued: Option<QueuedStart>) -> Outcome {
        self.in_lobby()?;
        let host = self.players[self.creator].member;
        let before = (self.players.clone(), self.creator);
        self.players.retain(|p| !p.is_empty());
        let started = if self.players.len() < MIN_SEATS {
            Err("It takes at least two to play. Add a bot or invite someone.".into())
        } else {
            self.creator = self
                .players
                .iter()
                .position(|p| p.member == host)
                .unwrap_or(0);
            self.start_seated(queued)
        };
        if started.is_err() {
            (self.players, self.creator) = before;
        }
        started
    }

    fn start_seated(&mut self, queued: Option<QueuedStart>) -> Outcome {
        if self
            .players
            .iter()
            .filter_map(PlayerSlot::strategy)
            .any(|s| !supported(s, self.players.len(), self.rules.name()))
        {
            return Err("Change Grandmaster or choose two players and Standard rules".into());
        }
        let names: Vec<String> = self.players.iter().map(|p| p.name.clone()).collect();
        let (local_uuid, seed) = match &queued {
            Some(q) => (q.local_ref, q.seed),
            None => (Uuid::new_v4(), new_seed()?),
        };
        if queued.is_some() {
            // Matchmaking promises the standard ones.
            self.rules = Arc::new(StandardRules);
        }
        let game = InteractiveGame::new(Arc::clone(&self.rules), names, seed)
            .map_err(|e| e.to_string())?;
        let accounts_of: Vec<Option<SeatAccount>> =
            self.players.iter().map(|p| self.seat_account(p)).collect();

        let before = (self.ledger, self.started_at);
        self.ledger = match &queued {
            Some(q) => Some(q.mode),
            None if self.accounts.is_some() => accounts::ledger_mode(&accounts_of),
            None => None,
        };
        self.started_at = Some(unix_now());
        self.human_actions = 0;
        self.forfeits.clear();
        if let Some(store) = &self.store {
            // Accounts opened a matchmaking game before it got here.
            let stages: Vec<LedgerStage> = match self.ledger {
                Some(mode) if queued.is_none() => {
                    let seats: Vec<SeatAccount> = accounts_of.into_iter().flatten().collect();
                    let open = accounts::open_match(
                        local_uuid,
                        mode,
                        &self.code,
                        &seats,
                        self.turn_timer_secs,
                        self.rules.name(),
                    );
                    vec![LedgerStage::Open(Box::new(open))]
                }
                _ => Vec::new(),
            };
            let record = GameRoomRecord {
                local_ref: local_uuid.to_string(),
                room_code: self.code.clone(),
                seats: self.seat_records(),
                config: self.config_for(&game),
                rules_rev: flip7_core::RULES_REV,
                engine_build: store::engine_build(),
            };
            if let Err(e) = store.create_game(&record, &stages) {
                (self.ledger, self.started_at) = before;
                return Err(e.into());
            }
        }

        let events = game.history().rounds[0].events.clone();
        self.game = Some(game);
        self.game_serial += 1;
        self.local_ref = Some(local_uuid.to_string());
        self.phase = RoomPhase::InGame;
        self.touch();
        self.shown_until = Instant::now();
        self.begin_wait(playback_ms(&events));
        self.send_room_state();
        if let Some(view) = self.view() {
            self.post(
                None,
                Some(&ServerMessage::Step {
                    action: None,
                    seat: None,
                    by: By::Table,
                    events,
                    view,
                    clock: self.clock(),
                }),
                None,
            );
        }
        Ok(())
    }

    /// The account behind a seat: a person's own, or the one of a bot. A person
    /// who forfeited keeps theirs on the seat.
    fn seat_account(&self, p: &PlayerSlot) -> Option<SeatAccount> {
        let accounts = self.accounts.as_ref()?;
        if let Some(a) = p.account {
            return Some(SeatAccount {
                account_id: a.id,
                bot: false,
                guest: a.guest,
            });
        }
        let account_id = accounts.bot_account(p.strategy()?)?;
        Some(SeatAccount {
            account_id,
            bot: true,
            guest: false,
        })
    }

    pub fn seat_records(&self) -> Vec<SeatRecord> {
        self.players
            .iter()
            .map(|p| SeatRecord {
                name: p.name.clone(),
                kind: if p.is_human() { "Human" } else { "Bot" }.to_string(),
                bot_strategy: p.strategy().map(str::to_string),
                session_token: p.session_token.as_ref().map(|t| t.to_string()),
                account_id: self.seat_account(p).map(|a| a.account_id),
                guest: p.account.is_some_and(|a| a.guest),
            })
            .collect()
    }

    fn config_for(&self, game: &InteractiveGame) -> GameConfig {
        GameConfig {
            seed: game.history().seed,
            rules: game.history().rules_name.clone(),
            names: game.history().names.clone(),
            creator: self.creator,
            turn_timer_secs: self.turn_timer_secs,
            odds: self.shows_odds(),
            local: false,
            ledger: self.ledger,
            started_at: self.started_at,
            forfeits: self.forfeits.clone(),
            human_actions: self.human_actions,
            party: self.party,
        }
    }

    /// Whether views include the odds of a bust. In a rated game they never do,
    /// whatever anyone set.
    pub fn shows_odds(&self) -> bool {
        let rated = self.ledger == Some(LedgerMode::Rated)
            || self
                .queue
                .as_ref()
                .is_some_and(|q| q.mode == LedgerMode::Rated);
        self.odds && !rated
    }

    /// For restoring a room from its record.
    pub fn restore_odds(&mut self, odds: bool) {
        self.odds = odds;
    }

    /// For restoring a room from its record, which has been checked.
    pub fn restore_rules(&mut self, name: &str) {
        if let Some(rules) = rules_by_name(name) {
            self.rules = rules;
        }
    }

    pub fn view(&self) -> Option<GameView> {
        let odds = self.shows_odds();
        Some(self.game.as_ref()?.view(ViewOptions { odds }))
    }

    /// Seat whose decision the game is waiting for.
    pub fn deciding(&self) -> Option<usize> {
        self.game.as_ref()?.action_needed().player()
    }

    fn is_between_rounds(&self) -> bool {
        let needed = self.game.as_ref().map(InteractiveGame::action_needed);
        matches!(needed, Some(ActionNeeded::RoundOver { .. }))
    }

    /// A player's decision. `index` is how many actions they had seen.
    pub fn act(&mut self, seat: usize, index: u64, action: PlayerAction) -> Outcome {
        let game = self.game.as_ref().ok_or("There is no game")?;
        if index != game.action_count() {
            return Err(Refusal::Stale);
        }
        if self.deciding() != Some(seat) {
            return Err("It is not your turn".into());
        }
        if !self.players[seat].is_human() {
            return Err("A bot has taken over your seat".into());
        }
        self.commit(action, Some(seat), By::Player)
    }

    /// A player has seen the result of the round.
    pub fn set_ready(&mut self, seat: usize, index: u64) -> Outcome {
        let game = self.game.as_ref().ok_or("There is no game")?;
        if index != game.action_count() || !self.is_between_rounds() {
            return Err(Refusal::Stale);
        }
        if let Some(member) = self.players[seat].member
            && !self.ready.contains(&member)
        {
            self.ready.push(member);
            self.touch();
            let seats = self.ready_seats();
            self.post(None, Some(&ServerMessage::Ready { seats }), None);
            self.wake.notify_one();
        }
        Ok(())
    }

    fn ready_seats(&self) -> Vec<usize> {
        let ready = |p: &PlayerSlot| p.member.is_some_and(|m| self.ready.contains(&m));
        (0..self.players.len())
            .filter(|&i| ready(&self.players[i]))
            .collect()
    }

    /// Everyone who is here is ready, and someone is here.
    fn all_ready(&self) -> bool {
        let mut here = self
            .players
            .iter()
            .filter(|p| p.is_human() && p.connected())
            .peekable();
        here.peek().is_some() && here.all(|p| p.member.is_some_and(|m| self.ready.contains(&m)))
    }

    /// Apply a decision and record it before telling anyone. If it cannot be
    /// recorded it never happened.
    fn commit(&mut self, action: PlayerAction, seat: Option<usize>, by: By) -> Outcome {
        if self.is_paused() {
            return Err(Refusal::Paused);
        }
        let game = self.game.as_mut().ok_or("There is no game")?;
        let index = game.action_count();
        let events = game.apply_action(action).map_err(|e| e.to_string())?;
        if by == By::Player {
            self.human_actions += 1;
        }
        if let Err(e) = self.persist(index, seat, action) {
            if by == By::Player {
                self.human_actions -= 1;
            }
            self.undo_last()?;
            return Err(e);
        }
        let game = self.game.as_ref().ok_or("There is no game")?;
        let over = game.is_over();
        if over {
            self.phase = RoomPhase::GameOver;
            if self.store.is_some() {
                self.last_replay_ref.clone_from(&self.local_ref);
                self.replay_for = self.replay_members();
            }
        }
        self.touch();
        self.begin_wait(playback_ms(&events));
        if let Some(view) = self.view() {
            self.post(
                None,
                Some(&ServerMessage::Step {
                    action: Some(action),
                    seat,
                    by,
                    events,
                    view,
                    clock: self.clock(),
                }),
                None,
            );
        }
        if over {
            self.send_room_state();
        }
        self.wake.notify_one();
        Ok(())
    }

    fn undo_last(&mut self) -> Outcome {
        let game = self.game.as_ref().ok_or("There is no game")?;
        let mut saved = game.save();
        saved.actions.pop();
        let before = InteractiveGame::restore(game.shared_rules(), &saved);
        self.game = Some(before.map_err(|e| e.to_string())?);
        Ok(())
    }

    fn persist(&self, index: u64, seat: Option<usize>, action: PlayerAction) -> Outcome {
        let (Some(store), Some(local_ref), Some(game)) = (&self.store, &self.local_ref, &self.game)
        else {
            return Ok(());
        };
        let record = ActionRecord {
            idx: index,
            actor_seat: seat,
            action_json: serde_json::to_string(&action).map_err(|e| e.to_string())?,
            state_hash: game.state_hash(),
        };
        let config = self.config_for(game);
        let mut stages = Vec::new();
        let mut bundle = None;
        if game.is_over() {
            stages.extend(self.final_stage(game));
            let json = replay::build(&self.seat_records(), &config, game)?;
            stages.extend(self.history_stage(&config, false, Some(&json)));
            bundle = Some(json);
        }
        let finish = bundle.as_deref().map(finish_record);
        store.append_action(local_ref, &record, &config, finish, &stages)?;
        Ok(())
    }

    /// The result for the accounts ledger.
    fn final_stage(&self, game: &InteractiveGame) -> Option<LedgerStage> {
        let mode = self.ledger?;
        let now = unix_now();
        let placements = accounts::placements(&game.table().totals, &self.forfeits);
        if mode == LedgerMode::Rated {
            let seats: Option<Vec<SeatAccount>> =
                self.players.iter().map(|p| self.seat_account(p)).collect();
            let checked = seats
                .ok_or("a seat has no account".to_string())
                .and_then(|seats| {
                    accounts::validate_rated_result(&seats, &self.forfeits, &placements)
                });
            if let Err(e) = checked {
                tracing::error!(room = %self.code, "rated result failed validation: {e}");
                return Some(LedgerStage::Terminal(Terminal::Abandon {
                    reason: AbandonReason::Unrecoverable,
                }));
            }
        }
        Some(LedgerStage::Terminal(accounts::result_terminal(
            placements,
            self.started_at.unwrap_or(now),
            now,
            game.action_count(),
        )))
    }

    fn history_stage(
        &self,
        config: &GameConfig,
        abandoned: bool,
        bundle: Option<&[u8]>,
    ) -> Option<LedgerStage> {
        self.accounts.as_ref()?;
        let now = unix_now();
        history::build_report(history::HistoryInput {
            seats: &self.seat_records(),
            config,
            game: self.game.as_ref(),
            moves: self.game.as_ref().map_or(0, InteractiveGame::action_count),
            abandoned,
            replay: bundle.map_or_else(game_accounts::protocol::ReplayRef::unavailable, |b| {
                history::replay_ref(b, now)
            }),
            ended_at: now,
        })
        .map(|report| LedgerStage::History(Box::new(report)))
    }

    /// End a game that nobody is playing anymore, without a result.
    pub fn abandon_game(&self, status: &str) -> Outcome {
        let (Some(store), Some(local_ref), Some(game)) = (&self.store, &self.local_ref, &self.game)
        else {
            return Ok(());
        };
        let config = self.config_for(game);
        let bundle = if game.action_count() == 0 {
            None
        } else {
            Some(replay::build(&self.seat_records(), &config, game)?)
        };
        let mut stages = crate::lobby::abandon_stages(self.ledger.is_some());
        stages.extend(self.history_stage(&config, true, bundle.as_deref()));
        let finish = bundle.as_deref().map(finish_record);
        store.end_game_with(local_ref, status, finish, &stages)?;
        Ok(())
    }

    // --- The clock ---

    /// The game now waits for something else, after `playback_ms` of cards being
    /// turned over.
    fn begin_wait(&mut self, playback_ms: u64) {
        let now = Instant::now();
        self.ready.clear();
        self.shown_until =
            (self.shown_until.max(now) + Duration::from_millis(playback_ms)).min(now + MAX_BACKLOG);
        let watching = self.shown_until - now;
        self.bot_at = now + watching.clamp(self.pace.bot_min, self.pace.bot_max);
        let person = self.deciding().is_some_and(|i| self.players[i].is_human());
        let timed = self.phase == RoomPhase::InGame
            && self.turn_timer_secs.is_some()
            && (person || self.is_between_rounds());
        self.turn_start = timed.then_some(self.shown_until);
        self.send_turn_snapshot();
    }

    /// After a restart everyone starts from a still table with a full clock.
    pub fn restart_wait(&mut self) {
        self.shown_until = Instant::now();
        self.begin_wait(0);
    }

    fn turn_limit(&self) -> Option<Duration> {
        let secs = self.turn_timer_secs?;
        Some(if self.is_between_rounds() {
            self.pace.between_rounds
        } else {
            Duration::from_secs(secs)
        })
    }

    /// Time left for whatever the game is waiting for, `None` if it has all the
    /// time in the world. Time spent paused does not count.
    pub fn turn_remaining(&self) -> Option<Duration> {
        let (start, limit) = (self.turn_start?, self.turn_limit()?);
        let ahead = start.saturating_duration_since(Instant::now());
        Some((limit + ahead).saturating_sub(self.active_elapsed(start)))
    }

    pub fn clock(&self) -> Option<Clock> {
        Some(Clock {
            left_ms: self.turn_remaining()?.as_millis() as u64,
            limit_ms: self.turn_limit()?.as_millis() as u64,
        })
    }

    /// Do whatever is due. Returns how long to wait before calling again.
    pub fn tick(&mut self) -> Duration {
        let retry = Duration::from_millis(PAUSED_RETRY_MS);
        if self.is_paused() {
            return retry;
        }
        match self.do_what_is_due() {
            Ok(wait) => wait.min(POLL),
            Err(Refusal::Paused) => retry,
            Err(e) => {
                tracing::error!(room = %self.code, "the game is stuck: {e:?}");
                POLL
            }
        }
    }

    fn do_what_is_due(&mut self) -> Outcome<Duration> {
        self.observe_penalty_health();
        if self.forfeit_if_due()?.is_some() {
            return Ok(Duration::ZERO);
        }
        let game = self.game.as_ref().ok_or("There is no game")?;
        let time_is_up = self.turn_remaining().is_some_and(|left| left.is_zero());
        let Some(seat) = self.deciding() else {
            if !game.is_over() && (time_is_up || self.all_ready()) {
                self.commit(PlayerAction::ContinueToNextRound, None, By::Table)?;
                return Ok(Duration::ZERO);
            }
            return Ok(self.turn_remaining().unwrap_or(POLL));
        };
        if let Some(name) = self.players[seat].strategy() {
            let wait = self.bot_at.saturating_duration_since(Instant::now());
            if !wait.is_zero() {
                return Ok(wait);
            }
            let bot = strategy_by_name(name).ok_or("There is no such bot")?;
            // Some of them think for a few milliseconds.
            let action = blocking::run(|| game.bot_action(&*bot)).map_err(|e| e.to_string())?;
            self.commit(action, Some(seat), By::Bot)?;
            return Ok(Duration::ZERO);
        }
        // Someone who dropped out of a rated game has until they forfeit.
        if time_is_up && self.forfeit_pending().is_none() {
            let action = game.timeout_action().map_err(|e| e.to_string())?;
            self.commit(action, Some(seat), By::Timeout)?;
            return Ok(Duration::ZERO);
        }
        Ok(self
            .turn_remaining()
            .filter(|d| !d.is_zero())
            .unwrap_or(POLL))
    }

    pub fn is_paused(&self) -> bool {
        self.store.as_ref().is_some_and(|s| s.is_paused())
    }

    /// Time since `start`, not counting an ongoing pause. Pauses that are over
    /// were made up for by [`Room::credit_pause`].
    fn active_elapsed(&self, start: Instant) -> Duration {
        let elapsed = start.elapsed();
        match self.store.as_ref().and_then(|s| s.unreleased_quiesce()) {
            Some(q) => {
                let from = q.since.max(start);
                let to = q.until.min(Instant::now());
                elapsed.saturating_sub(to.saturating_duration_since(from))
            }
            None => elapsed,
        }
    }

    /// Move every clock forward by a pause that is over, so that it counts
    /// against nobody.
    pub fn credit_pause(&mut self, paused: Duration) {
        let now = Instant::now();
        // One that has yet to start running lost nothing.
        let shift = |t: &mut Instant| *t = (*t).max((*t + paused).min(now));
        shift(&mut self.last_activity);
        let people = self.players.iter_mut().map(|p| &mut p.presence);
        let watching = self.spectators.iter_mut().map(|s| &mut s.presence);
        people
            .chain(watching)
            .filter_map(|p| p.gone_since.as_mut())
            .chain(self.turn_start.as_mut())
            .chain(self.penalties_up_since.as_mut())
            .for_each(shift);
        let clock = self.clock();
        if self.phase == RoomPhase::InGame {
            self.post(None, Some(&ServerMessage::Clock { clock }), None);
            self.wake.notify_one();
        }
    }

    // --- Leaving a rated game ---

    /// Seat of someone who is gone when it is their turn in a rated game.
    pub fn rated_disconnected_turn(&self) -> Option<usize> {
        if self.ledger != Some(LedgerMode::Rated) || self.phase != RoomPhase::InGame {
            return None;
        }
        let seat = self.deciding()?;
        let p = &self.players[seat];
        (p.is_human() && !p.connected()).then_some(seat)
    }

    /// Whether accounts can record a penalty right now.
    pub fn penalties_allowed(&self) -> bool {
        self.accounts
            .as_ref()
            .is_some_and(|a| a.penalties_allowed())
    }

    /// Look at the health of accounts. When it comes back, the time anyone may
    /// be gone starts over.
    pub fn observe_penalty_health(&mut self) -> bool {
        let allowed = self.penalties_allowed();
        if !allowed {
            self.penalties_down = true;
        } else if self.penalties_down {
            self.penalties_down = false;
            self.penalties_up_since = Some(Instant::now());
        }
        allowed
    }

    fn penalty_grace_start(&self, start: Instant) -> Instant {
        self.penalties_up_since.map_or(start, |t| t.max(start))
    }

    /// Seat that will forfeit unless its player returns. The turn timer does not
    /// decide for them meanwhile. While accounts is down it does, and nobody
    /// forfeits.
    pub fn forfeit_pending(&self) -> Option<usize> {
        if self.penalties_down || !self.penalties_allowed() {
            return None;
        }
        self.rated_disconnected_turn()
    }

    /// Seat that has been gone for too long on its own turn.
    pub fn forfeit_due(&self) -> Option<usize> {
        let seat = self.forfeit_pending()?;
        let gone = self.players[seat].presence.gone_since?;
        let since = self.turn_start.map_or(gone, |t| t.max(gone));
        let since = self.penalty_grace_start(since);
        (self.active_elapsed(since) >= self.forfeit_grace).then_some(seat)
    }

    /// Record a forfeit that is due and give the seat to a bot for the rest of
    /// the game. Returns the seat.
    pub fn forfeit_if_due(&mut self) -> Outcome<Option<usize>> {
        self.observe_penalty_health();
        let Some(seat) = self.forfeit_due() else {
            return Ok(None);
        };
        let now = unix_now();
        self.players[seat].slot_type = PlayerSlotType::Bot {
            strategy: accounts::TAKEOVER_BOT.to_string(),
        };
        self.forfeits.push((seat, now));
        if let (Some(store), Some(local_ref), Some(game)) =
            (&self.store, &self.local_ref, &self.game)
        {
            let outcome = LedgerStage::Outcome(SeatOutcome {
                seat: seat as u16,
                kind: OutcomeKind::Disconnect,
                place: None,
                at: now,
            });
            let config = self.config_for(game);
            if let Err(e) = store.stage(local_ref, &config, &self.seat_records(), &[outcome]) {
                self.players[seat].slot_type = PlayerSlotType::Human;
                self.forfeits.pop();
                return Err(e.into());
            }
        }
        tracing::info!(room = %self.code, seat, "forfeited; a bot takes over");
        self.touch();
        self.begin_wait(0);
        self.send_room_state();
        let clock = self.clock();
        self.post(None, Some(&ServerMessage::Clock { clock }), None);
        Ok(Some(seat))
    }

    /// Whether to give up on a game that everyone has left. Doing so to a rated
    /// one reports a result, so that waits for accounts too.
    pub fn reap_due(&mut self, timeout: Duration) -> bool {
        if self.ledger == Some(LedgerMode::Rated) {
            if !self.observe_penalty_health() {
                return false;
            }
            return self.penalty_grace_start(self.last_activity).elapsed() > timeout;
        }
        self.last_activity.elapsed() > timeout
    }

    /// Tell accounts whose turn it is, for its notifications. Best effort.
    fn send_turn_snapshot(&mut self) {
        let local_ref = self.local_ref.as_deref().and_then(|r| r.parse().ok());
        let (Some(accounts), Some(_), Some(local_ref), Some(seat)) = (
            self.accounts.clone(),
            self.ledger,
            local_ref,
            self.deciding(),
        ) else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        // Has to keep going up after a restart.
        self.turn_rev = (self.turn_rev + 1).max(now_ms);
        let left = self.turn_remaining();
        let turn = TurnState {
            rev: self.turn_rev,
            to_move: vec![seat as u16],
            deadline: left.map(|left| unix_now() + left.as_secs() as i64),
        };
        let code = self.code.clone();
        runtime.spawn(async move {
            if let Err(e) = accounts.client.turn(local_ref, turn).await {
                tracing::debug!(room = %code, "turn not sent: {e}");
            }
        });
    }

    // --- Telling people ---

    /// Send `message` to one member or to everyone, and maybe hang up after.
    pub fn post(
        &self,
        to: Option<MemberId>,
        message: Option<&ServerMessage>,
        close: Option<(u16, &'static str)>,
    ) {
        let body = message.map(|m| serde_json::to_string(m).expect("messages serialize").into());
        // Fails only when nobody is connected.
        let _ = self.tx.send(Envelope { to, body, close });
    }

    /// The members with an account, if there are any: as in
    /// [`crate::history::replay_viewers`], a replay is then only for them.
    fn replay_members(&self) -> Option<Vec<MemberId>> {
        let owners = self.players.iter().filter(|p| p.account.is_some());
        let members: Vec<_> = owners.map(|p| p.member).collect();
        (!members.is_empty()).then(|| members.into_iter().flatten().collect())
    }

    pub fn state(&self) -> RoomState {
        RoomState {
            room_code: self.code.clone(),
            phase: self.phase.label().to_string(),
            host: self.creator,
            seats: self
                .players
                .iter()
                .enumerate()
                .map(|(i, p)| SeatState {
                    member: p.member,
                    name: p.name.clone(),
                    player_type: p.slot_type.clone(),
                    connected: p.connected(),
                    away_secs: p.presence.gone_since.map(|t| t.elapsed().as_secs()),
                    forfeited: self.forfeits.iter().any(|(seat, _)| *seat == i),
                })
                .collect(),
            spectators: self
                .spectators
                .iter()
                .map(|s| SpectatorState {
                    member: s.member,
                    name: s.name.clone(),
                    connected: s.presence.connected(),
                })
                .collect(),
            odds: self.shows_odds(),
            turn_timer_secs: self.turn_timer_secs,
            rules: self.rules.name().to_string(),
            ledger: self.ledger.or(self.queue.as_ref().map(|q| q.mode)),
            queue: self.queue.as_ref().map(|q| q.status.label().to_string()),
            last_replay_ref: self.last_replay_ref.clone(),
            replay_for: self.replay_for.clone(),
        }
    }

    pub fn send_room_state(&self) {
        let state = self.state();
        self.post(None, Some(&ServerMessage::RoomState { state }), None);
    }

    /// Everything someone needs who has seen nothing yet.
    pub fn catch_up(&self) -> Vec<ServerMessage> {
        let mut messages = vec![ServerMessage::RoomState {
            state: self.state(),
        }];
        if let (Some(game), Some(view)) = (&self.game, self.view()) {
            let rounds = &game.history().rounds;
            messages.push(ServerMessage::Sync {
                view,
                rounds: rounds.iter().filter_map(|r| r.result.clone()).collect(),
                clock: self.clock(),
                ready: self.ready_seats(),
            });
        }
        messages
    }
}

/// A new secret from the operating system.
pub fn new_seed() -> Outcome<Seed> {
    #[cfg(feature = "chosen-seed")]
    if let Ok(seed) = std::env::var("FLIP7_TEST_SEED") {
        tracing::warn!("Dealing from a seed that is not secret");
        let seed: u64 = seed.parse().map_err(|_| "the seed is not a number")?;
        return Ok(Seed::Small(seed));
    }
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|e| format!("no randomness: {e}"))?;
    Ok(Seed::Secret(key))
}

pub fn finish_record(bundle_json: &[u8]) -> FinishRecord<'_> {
    FinishRecord {
        replay_format: REPLAY_FORMAT,
        rules_rev: flip7_core::RULES_REV,
        bundle_json,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_made_fit_to_show() {
        assert_eq!(clean_name("  Ann \n  Lee\u{202e} "), "Ann Lee");
        assert_eq!(clean_name("\u{200b}\t"), "Player");
        assert_eq!(clean_name(&"é".repeat(50)).chars().count(), LONGEST_NAME);
    }

    #[test]
    fn every_seed_is_different_and_secret() {
        let (a, b) = (new_seed().unwrap(), new_seed().unwrap());
        assert_ne!(a, b);
        assert!(matches!(a, Seed::Secret(_)));
    }

    fn someone(name: &str) -> Newcomer {
        Newcomer {
            name: name.to_string(),
            token: SessionToken::new(),
            account: None,
        }
    }

    fn names(room: &Room) -> Vec<&str> {
        room.players.iter().map(|p| p.name.as_str()).collect()
    }

    #[test]
    fn grandmaster_checks_seated_players_not_capacity() {
        let mut room = Room::new("ABC234".into(), MAX_SEATS);
        room.seat(0, someone("Alex"));
        room.configure_slot(1, Some("Grandmaster".into())).unwrap();
        room.configure_slot(2, Some("Banker".into())).unwrap();
        assert!(room.start_game().is_err());
        room.configure_slot(2, None).unwrap();
        room.set_rules("Reshuffle").unwrap();
        assert!(room.start_game().is_err());
        room.set_rules("Standard").unwrap();
        room.start_game().unwrap();
    }

    #[test]
    fn every_bot_has_a_name_of_its_own() {
        let mut room = Room::new("ABC234".into(), MAX_SEATS);
        room.seat(0, someone("LEO"));
        for slot in 1..MAX_SEATS {
            room.configure_slot(slot, Some("Racer".into())).unwrap();
        }
        let expected = ["LEO", "Mia", "Zoe", "Max", "Eva", "Sam", "Ivy", "Kai"];
        assert_eq!(names(&room), expected);
        assert!(
            room.players[1..]
                .iter()
                .all(|p| p.strategy() == Some("Racer"))
        );

        // Another way of playing is not another bot.
        room.configure_slot(3, Some("Banker".into())).unwrap();
        assert_eq!(names(&room), expected);
        assert_eq!(room.players[3].strategy(), Some("Banker"));
    }

    #[test]
    fn bots_give_way_to_people_with_their_name() {
        let mut room = Room::new("ABC234".into(), 5);
        room.seat(0, someone("Ann"));
        room.configure_slot(1, Some("Racer".into())).unwrap();
        room.configure_slot(2, Some("Racer".into())).unwrap();
        room.seat(3, someone("mia"));
        assert_eq!(names(&room), ["Ann", "Zoe", "Leo", "mia", ""]);

        // A name that comes with an account, and someone who had been watching.
        room.name_player(0, "Zoe");
        assert_eq!(names(&room), ["Zoe", "Max", "Leo", "mia", ""]);
        let watching = room.add_spectator(someone("Leo")).unwrap();
        room.take_slot(watching, 4).unwrap();
        assert_eq!(names(&room), ["Zoe", "Max", "Eva", "mia", "Leo"]);
    }
}
