#![allow(dead_code)]

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use flip7_core::strategies::RandomStrategy;
use flip7_core::{ActionNeeded, PlayerAction};
use flip7_server::lobby::Lobby;
use flip7_server::room::{Pace, RoomPhase, SharedRoom};
use flip7_server::store::Store;
use flip7_server::{AppState, AppStateInner, build_app};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::protocol::Message;

pub fn persistent_lobby(dir: &Path) -> Lobby {
    Lobby::with_store(10, Arc::new(Store::open_dir(dir).unwrap()))
}

pub fn state(lobby: Lobby) -> AppState {
    let mut state = AppStateInner::new(lobby);
    state.messages_per_second = 10_000.0;
    Arc::new(state)
}

/// Nobody has to be waited for.
pub const NO_WAIT: Pace = Pace {
    bot_min: Duration::ZERO,
    bot_max: Duration::ZERO,
    between_rounds: Duration::from_secs(20),
};

/// Alice in seat 0 against two bots. Returns the room and her token.
pub async fn start_game(lobby: &Lobby) -> (SharedRoom, String) {
    let (code, token) = lobby
        .create_room("Alice".into(), false, None, None)
        .unwrap();
    let room = lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        g.configure_slot(1, Some("Banker".into())).unwrap();
        g.configure_slot(2, Some("Racer".into())).unwrap();
        g.pace = NO_WAIT;
        g.start_game().unwrap();
    }
    (room, token.to_string())
}

pub async fn local_ref(room: &SharedRoom) -> String {
    room.lock().await.local_ref.clone().unwrap()
}

/// One action: bots in their own way, people at random.
pub async fn step(room: &SharedRoom) -> bool {
    let mut g = room.lock().await;
    if g.phase != RoomPhase::InGame {
        return false;
    }
    let game = g.game.as_ref().unwrap();
    let index = game.action_count();
    match g.deciding() {
        Some(seat) if g.players[seat].is_human() => {
            let action = game.bot_action(&RandomStrategy).unwrap();
            g.act(seat, index, action).unwrap();
        }
        Some(_) => assert!(g.tick() <= Duration::from_secs(1)),
        None => {
            for seat in 0..g.players.len() {
                if g.players[seat].is_human() {
                    g.set_ready(seat, index).unwrap();
                }
            }
            // Without a connection nobody counts as ready, so cut it short.
            let pace = std::mem::replace(
                &mut g.pace,
                Pace {
                    between_rounds: Duration::ZERO,
                    ..NO_WAIT
                },
            );
            g.restart_wait();
            g.tick();
            g.pace = pace;
        }
    }
    let game = g.game.as_ref().unwrap();
    assert_eq!(game.action_count(), index + 1, "nothing happened");
    true
}

pub async fn play_out(room: &SharedRoom) {
    for _ in 0..20_000 {
        if !step(room).await {
            return;
        }
    }
    panic!("the game did not finish");
}

/// Play until it is up to someone in `seat`.
pub async fn until_turn_of(room: &SharedRoom, seat: usize) {
    for _ in 0..2_000 {
        if room.lock().await.deciding() == Some(seat) {
            return;
        }
        assert!(step(room).await, "the game ended first");
    }
    panic!("seat {seat} never got a turn");
}

pub async fn serve(state: AppState) -> SocketAddr {
    let app = build_app(state, None);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    addr
}

pub async fn post(addr: SocketAddr, path: &str, body: Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .post(format!("http://{addr}/api{path}"))
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    let text = response.text().await.unwrap();
    let value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    (status, value)
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// A client that keeps everything it was sent.
pub struct Client {
    ws: Socket,
    pub token: String,
    pub member: u64,
    pub received: Vec<String>,
}

impl Client {
    /// Connect without introducing yourself.
    pub async fn dial(addr: SocketAddr, code: &str) -> Self {
        let url = format!("ws://{addr}/api/rooms/{code}/ws");
        let (ws, _) = connect_async(url).await.unwrap();
        Self {
            ws,
            token: String::new(),
            member: 0,
            received: Vec::new(),
        }
    }

    /// Dial and send the first frame, and the second if there is an account.
    pub async fn introduce(
        addr: SocketAddr,
        code: &str,
        token: &str,
        access: Option<&str>,
    ) -> Self {
        let mut client = Self::dial(addr, code).await;
        client.token = token.to_string();
        client
            .send(json!({ "type": "Join", "session_token": token }))
            .await;
        if let Some(access) = access {
            client
                .send(json!({ "type": "Hello", "token": access }))
                .await;
        }
        client
    }

    pub async fn connect(addr: SocketAddr, code: &str, token: &str) -> Self {
        Self::connect_as(addr, code, token, None).await
    }

    pub async fn connect_as(
        addr: SocketAddr,
        code: &str,
        token: &str,
        access: Option<&str>,
    ) -> Self {
        let mut client = Self::introduce(addr, code, token, access).await;
        client.member = client.until("Welcome").await["member"].as_u64().unwrap();
        client
    }

    pub async fn join(addr: SocketAddr, code: &str, name: &str) -> Self {
        let (status, joined) = post(
            addr,
            &format!("/rooms/{code}/join"),
            json!({ "player_name": name }),
        )
        .await;
        assert_eq!(status, 200, "{joined}");
        Self::connect(addr, code, joined["session_token"].as_str().unwrap()).await
    }

    pub async fn send(&mut self, message: Value) {
        self.send_raw(message.to_string()).await;
    }

    pub async fn send_raw(&mut self, text: String) {
        let _ = self.ws.send(Message::Text(text.into())).await;
    }

    /// The next message, or the code the server closed with.
    pub async fn next(&mut self) -> Result<Value, u16> {
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(10), self.ws.next());
            match frame.await.expect("nothing came") {
                Some(Ok(Message::Text(text))) => {
                    self.received.push(text.to_string());
                    return Ok(serde_json::from_str(&text).unwrap());
                }
                Some(Ok(Message::Close(frame))) => {
                    return Err(frame.map_or(0, |f| u16::from(f.code)));
                }
                Some(Ok(_)) => {}
                None | Some(Err(_)) => return Err(0),
            }
        }
    }

    pub async fn until(&mut self, kind: &str) -> Value {
        loop {
            let message = self.next().await.expect("closed too soon");
            if message["type"] == kind {
                return message;
            }
        }
    }

    pub async fn until_closed(&mut self) -> u16 {
        loop {
            if let Err(code) = self.next().await {
                return code;
            }
        }
    }

    pub async fn act(&mut self, index: u64, action: PlayerAction) {
        self.send(json!({ "type": "Action", "index": index, "action": action }))
            .await;
    }

    pub async fn hang_up(mut self) {
        let _ = self.ws.close(None).await;
    }
}

/// Something legal to do in a view, or `None` when there is nothing to decide.
pub fn sensible(view: &Value) -> Option<(usize, PlayerAction)> {
    match serde_json::from_value(view["action_needed"].clone()).unwrap() {
        ActionNeeded::HitOrStay { player, can_stay } => {
            let cards = view["players"][player]["cards"].as_array().unwrap().len();
            let action = if can_stay && cards >= 4 {
                PlayerAction::Stay
            } else {
                PlayerAction::Hit
            };
            Some((player, action))
        }
        ActionNeeded::ChooseTarget {
            player, options, ..
        } => Some((player, PlayerAction::ChooseTarget { target: options[0] })),
        ActionNeeded::RoundOver { .. } | ActionNeeded::GameOver { .. } => None,
    }
}
