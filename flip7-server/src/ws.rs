//! One WebSocket per person, and one task per game that moves it along.

use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use futures::stream::{SplitSink, SplitStream};
use futures::{SinkExt, StreamExt};
use game_accounts::auth::{AuthError, HelloAuth, Player, REVOKED_CLOSE_CODE, TokenVerifier};
use game_accounts::client::unix_now;
use game_accounts::protocol::EventEnvelope;
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

use crate::AppState;
use crate::limits::Allowance;
use crate::lobby::CLOSE_ROOM;
use crate::messages::{ClientMessage, MemberId, ServerMessage};
use crate::room::{CLOSE_KICKED, Outcome, Refusal, Role, RoomPhase, SharedRoom};
use crate::store::PAUSED_RETRY_MS;

/// How long a new connection has to say who it is.
const JOIN_TIMEOUT: Duration = Duration::from_secs(10);
/// How often to check that the other side is still there. Browsers answer on
/// their own, even in a tab that is asleep.
const PING_INTERVAL: Duration = Duration::from_secs(20);
/// A connection this quiet is dead.
const SILENCE: Duration = Duration::from_secs(60);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Accounts forgets that someone is here after 45 s without news.
const PRESENCE_INTERVAL: Duration = Duration::from_secs(20);

const CLOSE_POLICY: u16 = 1008;
/// "Service restart": come back soon, the game will be here.
pub const CLOSE_SERVICE_RESTART: u16 = 1012;

/// "Try again later": who this is cannot be checked right now.
const CLOSE_UNCHECKED: u16 = 1013;

type Tx = SplitSink<WebSocket, Message>;
type Rx = SplitStream<WebSocket>;
type Account = (Player, broadcast::Receiver<EventEnvelope>);
type Close = (u16, String);

/// Who is on the other end.
struct Joined {
    room: SharedRoom,
    member: MemberId,
    account: Option<Account>,
}

pub async fn handle_socket(ws: WebSocket, state: AppState, code: String) {
    let (mut tx, mut rx) = ws.split();
    match introduce(&mut rx, &state, &code).await {
        Ok(joined) => serve(tx, rx, state, joined).await,
        Err((code, reason)) => close(&mut tx, code, &reason).await,
    }
}

async fn next_text(rx: &mut Rx) -> Option<String> {
    loop {
        match rx.next().await {
            Some(Ok(Message::Text(text))) => return Some(text.to_string()),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            _ => return None,
        }
    }
}

/// The first frame has the session token, and a second one has the account
/// token if the seat belongs to an account.
async fn introduce(rx: &mut Rx, state: &AppState, code: &str) -> Result<Joined, Close> {
    let policy = |why: &str| (CLOSE_POLICY, why.to_string());
    let first = tokio::time::timeout(JOIN_TIMEOUT, next_text(rx)).await;
    let first = first.ok().flatten().ok_or_else(|| policy("no join"))?;
    let Ok(ClientMessage::Join { session_token }) = serde_json::from_str(&first) else {
        return Err(policy("expected a join"));
    };
    let gone = || (CLOSE_ROOM, "unknown session".to_string());
    let session = state.lobby.get_session(&session_token).ok_or_else(gone)?;
    if session.code != code {
        return Err(gone());
    }
    let room = state.lobby.get_room(code).ok_or_else(gone)?;
    let (owner, accounts) = {
        let room = room.lock().await;
        (room.account_of(session.member), room.accounts.clone())
    };
    let mut account = None;
    if let Some((owner, accounts)) = owner.zip(accounts) {
        let events = accounts.client.events();
        let hello = HelloAuth::new(Instant::now())
            .wait(next_text(rx), accounts.client.verifier(), unix_now())
            .await;
        match hello {
            Ok(player) if player.id == owner.id => account = Some((player, events)),
            Ok(_) => return Err(policy("this seat belongs to another account")),
            Err(AuthError::Revoked) => {
                return Err((REVOKED_CLOSE_CODE, "session revoked".to_string()));
            }
            Err(e) if crate::accounts::unchecked(&e) => {
                return Err((CLOSE_UNCHECKED, "accounts cannot be reached".to_string()));
            }
            Err(e) => return Err((CLOSE_POLICY, e.to_string())),
        }
    }
    Ok(Joined {
        room,
        member: session.member,
        account,
    })
}

async fn serve(mut tx: Tx, mut rx: Rx, state: AppState, joined: Joined) {
    let Joined {
        room,
        member,
        mut account,
    } = joined;
    let (conn, mut news, first) = {
        let mut room = room.lock().await;
        let Some(conn) = room.connect(member) else {
            drop(room);
            return close(&mut tx, CLOSE_ROOM, "unknown session").await;
        };
        room.send_room_state();
        // From here on nothing is missed.
        let news = room.tx.subscribe();
        let mut first = vec![ServerMessage::Welcome { member }];
        first.extend(room.catch_up());
        (conn, news, first)
    };
    crate::queue::maybe_start(&state, &room).await;

    let mut shutdown = state.shutdown.subscribe();
    let mut ping = tokio::time::interval(PING_INTERVAL);
    let mut presence = tokio::time::interval(PRESENCE_INTERVAL);
    let presence_id = account.as_ref().map(|(player, _)| player.id);
    let mut allowance = Allowance::new(state.messages_per_second, Instant::now());
    let mut heard = Instant::now();
    let mut alive = send_all(&mut tx, &first).await;

    let goodbye: Option<Close> = loop {
        if !alive {
            break None;
        }
        tokio::select! {
            _ = shutdown.changed() => {
                break Some((CLOSE_SERVICE_RESTART, "server restarting".to_string()));
            }
            _ = ping.tick() => {
                if heard.elapsed() > SILENCE {
                    break None;
                }
                alive = send(&mut tx, Message::Ping(Vec::new().into())).await;
            }
            _ = presence.tick(), if presence_id.is_some() => {
                if let Some(id) = presence_id {
                    send_presence(&room, member, id).await;
                }
            }
            event = next_event(&mut account) => {
                if matches!(event, Err(RecvError::Closed)) {
                    account = None;
                } else if let Some((player, _)) = &account
                    && revoked(event, player, &room).await
                {
                    break Some((REVOKED_CLOSE_CODE, "session revoked".to_string()));
                }
            }
            frame = rx.next() => {
                heard = Instant::now();
                match frame {
                    Some(Ok(Message::Text(text))) => {
                        if !allowance.spend(heard) {
                            break Some((CLOSE_POLICY, "too many messages".to_string()));
                        }
                        match handle_message(&text, &state, &room, member).await {
                            Reply::Nothing => {}
                            Reply::Say(messages) => alive = send_all(&mut tx, &messages).await,
                            Reply::Close(code, why) => break Some((code, why.to_string())),
                        }
                    }
                    Some(Ok(Message::Binary(_))) => {
                        break Some((CLOSE_POLICY, "text only".to_string()));
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break None,
                    Some(Ok(_)) => {}
                }
            }
            item = news.recv() => match item {
                Ok(envelope) => {
                    if envelope.to.is_some_and(|to| to != member) {
                        continue;
                    }
                    if let Some(body) = envelope.body {
                        alive = send(&mut tx, Message::Text(body.as_ref().into())).await;
                    }
                    if let Some((code, why)) = envelope.close {
                        break Some((code, why.to_string()));
                    }
                }
                // Too slow to keep up: start over from what is on the table now.
                Err(RecvError::Lagged(_)) => {
                    let messages = {
                        let room = room.lock().await;
                        news = room.tx.subscribe();
                        room.catch_up()
                    };
                    alive = send_all(&mut tx, &messages).await;
                }
                Err(RecvError::Closed) => break None,
            }
        }
    };
    room.lock().await.disconnect(member, conn);
    if let Some((code, reason)) = goodbye {
        close(&mut tx, code, &reason).await;
    }
}

enum Reply {
    Nothing,
    Say(Vec<ServerMessage>),
    Close(u16, &'static str),
}

fn error(code: &str, message: impl Into<String>) -> Reply {
    Reply::Say(vec![ServerMessage::Error {
        code: code.to_string(),
        message: message.into(),
    }])
}

async fn handle_message(
    text: &str,
    state: &AppState,
    room: &SharedRoom,
    member: MemberId,
) -> Reply {
    // What the message was is not repeated: it may have a token in it.
    let Ok(message) = serde_json::from_str::<ClientMessage>(text) else {
        return error("invalid_message", "The server does not understand that");
    };
    if matches!(message, ClientMessage::Ping) {
        return Reply::Say(vec![ServerMessage::Pong]);
    }
    let start = matches!(message, ClientMessage::StartGame);
    let mut guard = room.lock().await;
    let Some(role) = guard.role(member) else {
        return Reply::Close(CLOSE_ROOM, "no longer in this room");
    };
    let seat = match role {
        Role::Seat(seat) => Some(seat),
        Role::Spectator(_) => None,
    };
    let left = matches!(message, ClientMessage::Leave);
    match obey(message, &mut guard, state, member, seat) {
        Ok(true) => guard.send_room_state(),
        Ok(false) => {}
        Err(Refusal::Paused) => {
            return Reply::Say(vec![ServerMessage::Paused {
                retry_after_ms: PAUSED_RETRY_MS,
            }]);
        }
        Err(Refusal::Stale) => {
            let mut reply = vec![ServerMessage::Error {
                code: "stale_action".to_string(),
                message: "The game had already moved on".to_string(),
            }];
            reply.extend(guard.catch_up());
            return Reply::Say(reply);
        }
        Err(Refusal::No(why)) => return error("refused", why),
    }
    drop(guard);
    if left {
        return Reply::Close(CLOSE_KICKED, "left");
    }
    if start {
        drive(room.clone());
    }
    Reply::Nothing
}

/// Do what a message says. Returns whether the room looks different.
fn obey(
    message: ClientMessage,
    room: &mut crate::room::Room,
    state: &AppState,
    member: MemberId,
    seat: Option<usize>,
) -> Outcome<bool> {
    use ClientMessage as M;
    let end = |token: Option<crate::session::SessionToken>| {
        if let Some(token) = token {
            state.lobby.sessions.remove(token.as_str());
        }
    };
    let player = || seat.ok_or(Refusal::from("You are only watching"));
    match message {
        M::Ping | M::Join { .. } | M::Hello { .. } => return Ok(false),
        M::Action { index, action } => {
            room.act(player()?, index, action)?;
            return Ok(false);
        }
        M::Ready { index } => {
            room.set_ready(player()?, index)?;
            return Ok(false);
        }
        M::Leave => {
            if room.queue.is_some() && seat.is_some() {
                return Err("Matched players have to stay".into());
            }
            end(room.leave(member)?);
            return Ok(true);
        }
        _ => {}
    }

    // After a matched game the room is like any other.
    let again = matches!(message, M::PlayAgain);
    if room.queue.is_some() && !(again && room.phase == RoomPhase::GameOver) {
        return Err("A matched game cannot be changed".into());
    }
    match message {
        M::TakeSlot { slot } => {
            room.take_slot(member, slot)?;
            return Ok(true);
        }
        M::BecomeSpectator => {
            room.become_spectator(player()?)?;
            return Ok(true);
        }
        _ => {}
    }

    if seat != Some(room.creator) {
        return Err("Only the host can do that".into());
    }
    match message {
        M::ConfigureSlot { slot, bot } => room.configure_slot(slot, bot)?,
        M::SetOdds { odds } => room.set_odds(odds)?,
        M::SetRules { rules } => room.set_rules(&rules)?,
        M::SetTurnTimer { secs } => room.set_turn_timer(secs)?,
        M::KickPlayer { slot } => end(room.kick(slot)?),
        M::PromoteHost { slot } => room.promote_host(slot)?,
        M::PlayAgain => room.play_again()?,
        M::StartGame => {
            room.start_game()?;
            return Ok(false);
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// Move a game along until it is over: bots, timeouts, forfeits and the next
/// round. One of these runs for each game.
pub fn drive(room: SharedRoom) {
    tokio::spawn(run_game(room));
}

async fn run_game(room: SharedRoom) {
    let (wake, serial) = {
        let room = room.lock().await;
        (room.wake.clone(), room.game_serial)
    };
    loop {
        let wait = {
            let mut room = room.lock().await;
            if room.phase != RoomPhase::InGame || room.game_serial != serial {
                return;
            }
            room.tick()
        };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = wake.notified() => {}
        }
    }
}

/// Tell accounts that someone is here. Best effort.
async fn send_presence(room: &SharedRoom, member: MemberId, account_id: uuid::Uuid) {
    let (accounts, update) = {
        let room = room.lock().await;
        let (Some(accounts), Some(Role::Seat(_))) = (room.accounts.clone(), room.role(member))
        else {
            return;
        };
        let playing = room.phase == RoomPhase::InGame;
        let update = game_accounts::protocol::PresenceUpdate {
            account_id,
            state: if playing { "playing" } else { "in_lobby" }.to_string(),
            room_code: Some(room.code.clone()),
            joinable: room.phase == RoomPhase::Lobby
                && room.queue.is_none()
                && room.free_seat().is_some(),
        };
        (accounts, update)
    };
    tokio::spawn(async move {
        if let Err(e) = accounts.client.presence(update).await {
            tracing::debug!("presence not sent: {e}");
        }
    });
}

/// The next event from accounts. Never comes for someone without an account.
async fn next_event(account: &mut Option<Account>) -> Result<EventEnvelope, RecvError> {
    match account {
        Some((_, events)) => events.recv().await,
        None => std::future::pending().await,
    }
}

/// Whether an event ends this person's session. If some were missed, look at
/// where things stand.
async fn revoked(
    event: Result<EventEnvelope, RecvError>,
    player: &Player,
    room: &SharedRoom,
) -> bool {
    let now = unix_now();
    match event {
        Ok(envelope) => TokenVerifier::closes_player(&envelope.event, player, now),
        Err(RecvError::Lagged(_)) => {
            let accounts = room.lock().await.accounts.clone();
            accounts.is_some_and(|a| !a.client.verifier().admitted_player_allowed(player, now))
        }
        Err(RecvError::Closed) => false,
    }
}

/// Returns false when the other side is gone or takes too long.
async fn send(tx: &mut Tx, message: Message) -> bool {
    matches!(
        tokio::time::timeout(SEND_TIMEOUT, tx.send(message)).await,
        Ok(Ok(()))
    )
}

async fn send_all(tx: &mut Tx, messages: &[ServerMessage]) -> bool {
    for message in messages {
        let json = serde_json::to_string(message).expect("messages serialize");
        if !send(tx, Message::Text(json.into())).await {
            return false;
        }
    }
    true
}

async fn close(tx: &mut Tx, code: u16, reason: &str) {
    let reason = reason.to_string().into();
    send(tx, Message::Close(Some(CloseFrame { code, reason }))).await;
}
