use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use dashmap::mapref::entry::Entry;
use game_accounts::auth::Player;
use game_accounts::protocol::{AbandonReason, Terminal};
use tokio::sync::Mutex;

use crate::accounts::Accounts;
use crate::limits::{IpKey, MAX_ROOMS_PER_IP};
use crate::messages::MemberId;
use crate::room::{
    MAX_SEATS, Newcomer, Outcome, Refusal, Room, RoomPhase, SharedRoom, SlotAccount,
};
use crate::session::SessionToken;
use crate::store::{self, LedgerStage, Store};

/// Without letters and digits that look alike. The length makes 32 of them, so
/// that a random byte picks each equally often.
const ROOM_CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LEN: usize = 6;
const LOBBY_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Who a session token belongs to.
#[derive(Debug, Clone)]
pub struct SessionRef {
    pub code: String,
    pub member: MemberId,
}

pub struct Lobby {
    pub rooms: DashMap<String, SharedRoom>,
    pub sessions: DashMap<String, SessionRef>,
    pub max_rooms: usize,
    pub store: Arc<Store>,
    /// `None` when accounts are not configured.
    pub accounts: Option<Arc<Accounts>>,
    /// Matchmaking request to room code, so that asking twice makes one room.
    pub queue_requests: DashMap<uuid::Uuid, String>,
    /// Party link to room code, for as long as the room is there.
    pub parties: DashMap<uuid::Uuid, String>,
    /// `game-admin drain on`: no new rooms, while games go on.
    draining: AtomicBool,
}

/// Why there is no new room.
#[derive(Debug, PartialEq, Eq)]
pub enum NoRoom {
    /// The server is about to be updated.
    Updating,
    Full,
    TooMany,
}

fn slot_account(player: Option<&Player>) -> Option<SlotAccount> {
    player.map(|p| SlotAccount {
        id: p.id,
        guest: p.guest,
    })
}

impl Lobby {
    /// Nothing in it survives a restart.
    pub fn new(max_rooms: usize) -> Self {
        let store = Store::open_in_memory().expect("in-memory sqlite");
        Self::with_store(max_rooms, Arc::new(store))
    }

    pub fn with_store(max_rooms: usize, store: Arc<Store>) -> Self {
        Self {
            rooms: DashMap::new(),
            sessions: DashMap::new(),
            max_rooms,
            store,
            accounts: None,
            queue_requests: DashMap::new(),
            parties: DashMap::new(),
            draining: AtomicBool::new(false),
        }
    }

    pub fn with_accounts(mut self, accounts: Option<Arc<Accounts>>) -> Self {
        self.accounts = accounts;
        self
    }

    pub fn is_draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }

    pub fn set_draining(&self, on: bool) {
        self.draining.store(on, Ordering::SeqCst);
    }

    /// Whether there may be another room now.
    pub fn check_room(&self) -> Result<(), NoRoom> {
        if self.store.is_paused() || self.is_draining() {
            Err(NoRoom::Updating)
        } else if self.rooms.len() >= self.max_rooms {
            Err(NoRoom::Full)
        } else {
            Ok(())
        }
    }

    /// A new room connected to everything it needs, not yet in the list.
    pub(crate) fn blank_room(&self, seats: usize) -> Room {
        let code = loop {
            let mut bytes = [0; ROOM_CODE_LEN];
            getrandom::fill(&mut bytes).expect("the system has randomness");
            let code: String = bytes
                .iter()
                .map(|&b| ROOM_CODE_ALPHABET[usize::from(b) % ROOM_CODE_ALPHABET.len()] as char)
                .collect();
            if !self.rooms.contains_key(&code) {
                break code;
            }
        };
        let mut room = Room::new(code, seats);
        room.store = Some(self.store.clone());
        room.accounts = self.accounts.clone();
        room
    }

    pub(crate) fn add_session(&self, token: &SessionToken, code: &str, member: MemberId) {
        let code = code.to_string();
        self.sessions
            .insert(token.to_string(), SessionRef { code, member });
    }

    /// Open a room with its host in the first seat. Returns its code and the
    /// host's session token.
    pub fn create_room(
        &self,
        name: String,
        odds: bool,
        account: Option<&Player>,
        from: Option<IpKey>,
    ) -> Result<(String, SessionToken), NoRoom> {
        self.open_room(name, odds, account, from, None)
    }

    /// The room of a party. Whoever comes first opens it and gets a session
    /// token as its host; everyone else still has to join.
    pub fn party_room(
        &self,
        party: uuid::Uuid,
        name: String,
        account: Option<&Player>,
        from: Option<IpKey>,
        may_open: impl FnOnce() -> bool,
    ) -> Result<(String, Option<SessionToken>), NoRoom> {
        // Held until the room is there, so that two people never open two.
        let entry = self.parties.entry(party);
        if let Entry::Occupied(code) = &entry
            && self.rooms.contains_key(code.get())
        {
            return Ok((code.get().clone(), None));
        }
        if !may_open() {
            return Err(NoRoom::TooMany);
        }
        let (code, token) = self.open_room(name, false, account, from, Some(party))?;
        entry.insert(code.clone());
        Ok((code, Some(token)))
    }

    fn open_room(
        &self,
        name: String,
        odds: bool,
        account: Option<&Player>,
        from: Option<IpKey>,
        party: Option<uuid::Uuid>,
    ) -> Result<(String, SessionToken), NoRoom> {
        self.check_room()?;
        let open = |room: &SharedRoom| room.try_lock().is_ok_and(|room| room.created_by == from);
        if from.is_some()
            && self.rooms.iter().filter(|entry| open(entry)).count() >= MAX_ROOMS_PER_IP
        {
            return Err(NoRoom::TooMany);
        }
        let mut room = self.blank_room(MAX_SEATS);
        room.created_by = from;
        room.party = party;
        room.restore_odds(odds);
        let token = SessionToken::new();
        let member = room.seat(
            0,
            Newcomer {
                name: account.map_or(name, |p| p.name.clone()),
                token: token.clone(),
                account: slot_account(account),
            },
        );
        let code = room.code.clone();
        self.add_session(&token, &code, member);
        self.rooms.insert(code.clone(), Arc::new(Mutex::new(room)));
        Ok((code, token))
    }

    /// Take a seat. Someone with an account who already has one gets it back,
    /// from any device and at any time.
    pub async fn join_room(
        &self,
        code: &str,
        name: String,
        account: Option<&Player>,
    ) -> Outcome<SessionToken> {
        let room = self.get_room(code).ok_or("Room not found")?;
        let mut room = room.lock().await;
        if let Some(player) = account {
            let theirs = |p: &crate::room::PlayerSlot| p.account.is_some_and(|a| a.id == player.id);
            if let Some(slot) = room.players.iter().position(theirs)
                && let Some(token) = room.players[slot].session_token.clone()
            {
                // Matchmaking does not know names, only accounts.
                if room.queue.is_some() && room.phase == RoomPhase::Lobby {
                    room.players[slot].name = crate::room::clean_name(&player.name);
                    room.send_room_state();
                }
                return Ok(token);
            }
        }
        if room.phase != RoomPhase::Lobby {
            return Err("This game has already started".into());
        }
        if room.queue.is_some() {
            return Err("This table is reserved for matched players".into());
        }
        let slot = room.free_seat().ok_or("Every seat is taken")?;
        let token = SessionToken::new();
        let member = room.seat(
            slot,
            Newcomer {
                name: account.map_or(name, |p| p.name.clone()),
                token: token.clone(),
                account: slot_account(account),
            },
        );
        self.add_session(&token, code, member);
        room.send_room_state();
        Ok(token)
    }

    /// Watch. Possible at any time.
    pub async fn spectate_room(
        &self,
        code: &str,
        name: String,
        account: Option<&Player>,
    ) -> Outcome<SessionToken> {
        let room = self.get_room(code).ok_or("Room not found")?;
        let mut room = room.lock().await;
        let token = SessionToken::new();
        let member = room.add_spectator(Newcomer {
            name: account.map_or(name, |p| p.name.clone()),
            token: token.clone(),
            account: slot_account(account),
        })?;
        self.add_session(&token, code, member);
        Ok(token)
    }

    pub fn get_session(&self, token: &str) -> Option<SessionRef> {
        self.sessions.get(token).map(|entry| entry.clone())
    }

    pub fn get_room(&self, code: &str) -> Option<SharedRoom> {
        self.rooms.get(code).map(|entry| entry.clone())
    }

    pub fn all_rooms(&self) -> Vec<SharedRoom> {
        self.rooms.iter().map(|e| e.value().clone()).collect()
    }

    /// Lift the quiesce (or only the one numbered `generation`) and move every
    /// clock forward by its length, which is returned.
    pub async fn release_quiesce(&self, generation: Option<u64>) -> Option<Duration> {
        let q = self.store.release(generation)?;
        let paused = q
            .since
            .elapsed()
            .min(q.until.saturating_duration_since(q.since));
        for room in self.all_rooms() {
            room.lock().await.credit_pause(paused);
        }
        Some(paused)
    }

    /// Free seats people have left, and close rooms nobody uses. Rooms that are
    /// busy right now wait for the next time.
    pub fn sweep(&self, game_over_timeout: Duration, disconnect_timeout: Duration) {
        // Nobody's absence counts while the server is quiesced.
        if self.store.is_paused() {
            return;
        }
        let now = Instant::now();
        let mut closed = Vec::new();
        // Not while iterating over the map: saving takes time, and whoever wanted
        // to open a room meanwhile would wait for part of the map.
        for shared in self.all_rooms() {
            let Ok(mut room) = shared.try_lock() else {
                continue;
            };
            for token in room.sweep() {
                self.sessions.remove(token.as_str());
            }
            let idle = now.saturating_duration_since(room.last_activity);
            let deserted = room.players.iter().all(|p| !p.connected());
            let close = match room.phase {
                RoomPhase::GameOver => idle > game_over_timeout,
                RoomPhase::Lobby => {
                    (deserted && idle > disconnect_timeout) || idle > LOBBY_IDLE_TIMEOUT
                }
                RoomPhase::InGame => deserted && room.reap_due(disconnect_timeout),
            };
            if !close {
                continue;
            }
            if room.phase == RoomPhase::InGame
                && let Err(e) = room.abandon_game(store::STATUS_ABANDONED)
            {
                // Keep it, or its seat in the ledger would stay open for good.
                if e == Refusal::Paused {
                    continue;
                }
                tracing::warn!(room = %room.code, "could not mark a game abandoned: {e:?}");
            }
            self.forget_sessions(&room);
            room.phase = RoomPhase::GameOver;
            room.post(None, None, Some((CLOSE_ROOM, "room closed")));
            closed.push(room.code.clone());
        }
        for code in closed {
            self.rooms.remove(&code);
            self.queue_requests.retain(|_, room| *room != code);
            self.parties.retain(|_, room| *room != code);
            tracing::info!("closed idle room {code}");
        }
    }

    pub(crate) fn forget_sessions(&self, room: &Room) {
        let seated = room.players.iter().filter_map(|p| p.session_token.as_ref());
        let watching = room.spectators.iter().map(|s| &s.session_token);
        for token in seated.chain(watching) {
            self.sessions.remove(token.as_str());
        }
    }
}

/// Close code when there is no such room or session, or no longer.
pub const CLOSE_ROOM: u16 = 4404;

/// What the accounts ledger is told about a game that will not finish.
pub fn abandon_stages(has_ledger: bool) -> Vec<LedgerStage> {
    let reason = AbandonReason::Unrecoverable;
    let abandon = LedgerStage::Terminal(Terminal::Abandon { reason });
    if has_ledger {
        vec![abandon]
    } else {
        Vec::new()
    }
}
