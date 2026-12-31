//! Resume in-progress games after a restart.
//!
//! On startup every `active` game in the ledger is rebuilt by replaying its
//! action log and checking each step's `state_hash`. Seats come back
//! disconnected with their original session tokens, so clients' existing
//! auto-reconnect lands them straight back in the game. Anything that does
//! not replay cleanly is marked `unrecoverable` rather than guessed at.

use std::sync::Arc;

use flip7_core::{InteractiveGame, PlayerAction, RULES_REV, rules_by_name};
use tokio::sync::Mutex;

use crate::AppState;
use crate::lobby::{Lobby, abandon_stages};
use crate::messages::PlayerSlotType;
use crate::replay;
use crate::room::{Newcomer, PlayerSlot, Room, RoomPhase, SharedRoom, SlotAccount, finish_record};
use crate::session::SessionToken;
use crate::store::{self, GameRoomRecord};

/// Rebuild rooms for every resumable game. Returns the restored rooms so
/// the caller can restart their turn drivers (see [`resume_games`]).
pub fn restore_rooms(lobby: &Lobby) -> Vec<SharedRoom> {
    let store = lobby.store.clone();
    let records = match store.active_games() {
        Ok(r) => r,
        Err(e) => {
            tracing::error!("Could not read active games: {e}");
            return Vec::new();
        }
    };
    let mut restored = Vec::new();
    for rec in records {
        let rec = match rec {
            Ok(r) => r,
            Err((local_ref, e)) => {
                mark_unrecoverable(lobby, &local_ref, &format!("corrupt row ({e})"));
                continue;
            }
        };
        if lobby.rooms.contains_key(&rec.room_code) {
            mark_unrecoverable(lobby, &rec.local_ref, "room code already in use");
            continue;
        }
        match rebuild_room(lobby, &rec) {
            Ok(room) => {
                for p in &room.players {
                    if let (Some(token), Some(member)) = (&p.session_token, p.member) {
                        lobby.add_session(token, &rec.room_code, member);
                    }
                }
                tracing::info!(
                    room = %rec.room_code,
                    local_ref = %rec.local_ref,
                    actions = room.game.as_ref().map_or(0, InteractiveGame::action_count),
                    "Resumed game"
                );
                if let Some(party) = room.party {
                    lobby.parties.insert(party, rec.room_code.clone());
                }
                let shared = Arc::new(Mutex::new(room));
                lobby.rooms.insert(rec.room_code.clone(), shared.clone());
                restored.push(shared);
            }
            Err(e) => mark_unrecoverable(lobby, &rec.local_ref, &e),
        }
    }
    restored
}

/// Restore rooms and restart their bot loops / turn timers.
pub async fn resume_games(state: &AppState) -> usize {
    let rooms = restore_rooms(&state.lobby);
    let n = rooms.len();
    for room in rooms {
        crate::ws::drive(room);
    }
    n
}

fn mark_unrecoverable(lobby: &Lobby, local_ref: &str, why: &str) {
    tracing::warn!(%local_ref, "Game not resumable: {why}");
    // Abandon any accounts ledger entry in the same transaction (a no-op
    // when the game never reported to accounts).
    let mut stages = abandon_stages(true);
    let (bundle, history) = unrecoverable_history(lobby, local_ref);
    stages.extend(history);
    let finish = bundle.as_deref().map(finish_record);
    if let Err(e) =
        lobby
            .store
            .end_game_with(local_ref, store::STATUS_UNRECOVERABLE, finish, &stages)
    {
        tracing::error!(%local_ref, "Could not mark unrecoverable: {e}");
    }
}

/// Best-effort replay bundle and history report for a game that can't be
/// resumed. The bundle is rebuilt only if the log still replays cleanly.
fn unrecoverable_history(
    lobby: &Lobby,
    local_ref: &str,
) -> (Option<Vec<u8>>, Option<store::LedgerStage>) {
    if lobby.accounts.is_none() {
        return (None, None);
    }
    let Ok(Some((seats, config))) = lobby.store.game_seats(local_ref) else {
        return (None, None);
    };
    let moves = lobby.store.actions(local_ref).map_or(0, |a| a.len() as u64);
    let rec = GameRoomRecord {
        local_ref: local_ref.to_string(),
        room_code: String::new(),
        seats: seats.clone(),
        config: config.clone(),
        rules_rev: RULES_REV,
        engine_build: store::engine_build(),
    };
    let replayed = replay_log(&lobby.store, &rec).ok();
    let bundle = replayed
        .as_ref()
        .filter(|game| game.action_count() > 0)
        .and_then(|game| replay::build(&seats, &config, game).ok());
    let now = game_accounts::client::unix_now();
    let report = crate::history::build_report(crate::history::HistoryInput {
        seats: &seats,
        config: &config,
        game: replayed.as_ref(),
        moves,
        abandoned: true,
        replay: bundle
            .as_deref()
            .map_or_else(game_accounts::protocol::ReplayRef::unavailable, |b| {
                crate::history::replay_ref(b, now)
            }),
        ended_at: now,
    });
    (
        bundle,
        report.map(|r| store::LedgerStage::History(Box::new(r))),
    )
}

/// Replay an active game's stored log with this engine: `rules_rev` must
/// match [`RULES_REV`], and every step must reproduce its stored
/// `state_hash`. The log must not end in a finished game (that would have
/// been recorded with a replay). Shared by resume and `check-compat`.
pub fn replay_active_log(
    store: &store::Store,
    rec: &GameRoomRecord,
) -> Result<InteractiveGame, String> {
    let game = replay_log(store, rec)?;
    if game.is_over() {
        return Err("log ends in a finished game but no replay was recorded".to_string());
    }
    Ok(game)
}

/// Replay a stored log (any status), verifying `rules_rev` and every
/// `state_hash`.
pub fn replay_log(store: &store::Store, rec: &GameRoomRecord) -> Result<InteractiveGame, String> {
    if rec.rules_rev != RULES_REV {
        return Err(format!(
            "rules_rev {} does not match engine {RULES_REV}",
            rec.rules_rev
        ));
    }
    let cfg = &rec.config;
    if rec.seats.len() != cfg.names.len() {
        return Err("seat count mismatch".to_string());
    }

    let records = store
        .actions(&rec.local_ref)
        .map_err(|e| format!("reading actions: {e}"))?;
    let rules = rules_by_name(&cfg.rules).ok_or("unknown rules")?;
    let mut game =
        InteractiveGame::new(rules, cfg.names.clone(), cfg.seed).map_err(|e| e.to_string())?;
    for (i, r) in records.iter().enumerate() {
        if r.idx != i as u64 {
            return Err(format!("action log gap at {i} (found idx {})", r.idx));
        }
        let action: PlayerAction =
            serde_json::from_str(&r.action_json).map_err(|e| format!("action {i}: {e}"))?;
        game.apply_action(action)
            .map_err(|e| format!("action {i} rejected on replay: {e}"))?;
        if game.state_hash() != r.state_hash {
            return Err(format!("state hash mismatch after action {i}"));
        }
    }
    Ok(game)
}

fn rebuild_room(lobby: &Lobby, rec: &GameRoomRecord) -> Result<Room, String> {
    let game = replay_active_log(&lobby.store, rec)?;
    let cfg = &rec.config;
    let mut room = Room::new(rec.room_code.clone(), rec.seats.len());
    room.store = Some(lobby.store.clone());
    room.accounts = lobby.accounts.clone();
    for (i, seat) in rec.seats.iter().enumerate() {
        let bot = match seat.kind.as_str() {
            "Human" => None,
            "Bot" => Some(PlayerSlotType::Bot {
                strategy: seat
                    .bot_strategy
                    .clone()
                    .ok_or("bot seat without a strategy")?,
            }),
            other => return Err(format!("unexpected seat kind {other}")),
        };
        // People keep their token and account, also when a bot took over.
        if let Some(token) = &seat.session_token {
            let account = seat.account_id.map(|id| SlotAccount {
                id,
                guest: seat.guest,
            });
            room.seat(
                i,
                Newcomer {
                    name: seat.name.clone(),
                    token: SessionToken::from(token.clone()),
                    account,
                },
            );
        } else {
            room.players[i] = PlayerSlot::bot(String::new(), String::new());
        }
        if let Some(bot) = bot {
            room.players[i].slot_type = bot;
        }
    }
    // Last: taking a seat can change a name, and the game has them as they were.
    for (player, seat) in room.players.iter_mut().zip(&rec.seats) {
        player.name.clone_from(&seat.name);
    }
    if cfg.ledger.is_some() && lobby.accounts.is_none() {
        // It will be reported once accounts are back.
        tracing::warn!(local_ref = %rec.local_ref, "ledger game resumed without accounts");
    }
    room.ledger = cfg.ledger;
    room.started_at = cfg.started_at;
    room.forfeits.clone_from(&cfg.forfeits);
    room.human_actions = cfg.human_actions;
    room.party = cfg.party;
    room.creator = cfg.creator.min(rec.seats.len() - 1);
    room.turn_timer_secs = cfg.turn_timer_secs;
    room.restore_odds(cfg.odds);
    room.restore_rules(&cfg.rules);
    room.local_ref = Some(rec.local_ref.clone());
    room.game = Some(game);
    room.phase = RoomPhase::InGame;
    room.restart_wait();
    Ok(room)
}

/// Abandon (Unrecoverable) every open ledger entry whose game is not live
/// after resume: it can never finish, so it must not stay open.
pub async fn recover_ledger(state: &AppState, accounts: &crate::accounts::Accounts) {
    let live: std::collections::HashSet<String> = {
        let rooms: Vec<_> = state
            .lobby
            .rooms
            .iter()
            .map(|e| e.value().clone())
            .collect();
        let mut live = std::collections::HashSet::new();
        for room in rooms {
            if let Some(r) = room.lock().await.local_ref.clone() {
                live.insert(r);
            }
        }
        live
    };
    let entries = match accounts.client.store().ledger_entries().await {
        Ok(e) => e,
        Err(e) => {
            tracing::error!("Could not read accounts ledger: {e}");
            return;
        }
    };
    for (id, entry) in entries {
        let resumable = live.contains(&id.to_string());
        if entry.terminal.is_none()
            && let Err(e) = accounts.client.store().recover(id, resumable).await
        {
            tracing::error!(local_ref = %id, "Ledger recovery failed: {e}");
        }
    }
}
