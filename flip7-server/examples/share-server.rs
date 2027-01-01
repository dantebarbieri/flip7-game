//! The game server with accounts that exist only in memory, for `pnpm e2e:share`.
//! `POST /api/test/game` plays a whole game and says how to sign in. Set FLIP7_PORT.

#[path = "../tests/common/mod.rs"]
mod common;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::routing::post;
use axum::{Json, Router};
use flip7_server::accounts::Accounts;
use flip7_server::lobby::Lobby;
use flip7_server::store::Store;
use flip7_server::{AppState, build_app};
use game_accounts::client::unix_now;
use game_accounts::fake::FakeAccounts;
use game_accounts::{
    AccessClaims, AccountKind, AccountsClient, AccountsEvent, BotProfile, EventEnvelope,
};
use serde_json::{Value, json};
use uuid::Uuid;

const ISSUER: &str = "https://games.example.com";

struct Table {
    state: AppState,
    fake: Arc<FakeAccounts>,
    accounts: Arc<Accounts>,
}

/// Robin with an account, Benedict without one, and a bot.
async fn finished_game(State(table): State<Arc<Table>>) -> Json<Value> {
    let now = unix_now();
    let token = table.fake.issuer.issue(&AccessClaims {
        iss: ISSUER.into(),
        sub: Uuid::new_v4(),
        sid: Uuid::new_v4(),
        aud: "flip7".into(),
        kind: AccountKind::Full,
        name: "Robin".into(),
        flag: None,
        iat: now,
        exp: now + 600,
        kv: 1,
    });
    let robin = table.accounts.verify(&token).unwrap();
    let lobby = &table.state.lobby;
    let (code, session) = lobby
        .create_room("Robin".into(), false, Some(&robin), None)
        .unwrap();
    let benedict = lobby.join_room(&code, "Benedict".into(), None);
    benedict.await.unwrap();
    let room = lobby.get_room(&code).unwrap();
    {
        let mut room = room.lock().await;
        room.pace = common::NO_WAIT;
        room.configure_slot(2, Some("Banker".into())).unwrap();
        room.start_game().unwrap();
    }
    common::play_out(&room).await;
    Json(json!({
        "id": common::local_ref(&room).await,
        "code": code,
        "session": session.to_string(),
        "account": robin.id,
        "token": token,
    }))
}

async fn suspend(State(table): State<Arc<Table>>, Path(account_id): Path<Uuid>) {
    let event = AccountsEvent::Suspended { account_id };
    let envelope = EventEnvelope { seq: 0, event };
    let client = &table.accounts.client;
    client.apply_event(envelope, unix_now()).await.unwrap();
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("FLIP7_PORT").unwrap().parse().unwrap();
    let dir = tempfile::tempdir().unwrap();
    // Both use one file, and the game's tables have to be there first.
    let games = Arc::new(Store::open_dir(dir.path()).unwrap());
    let url = format!("sqlite:{}", dir.path().join("game.db").display());
    let store = game_accounts::Store::connect(&url).await.unwrap();
    let fake = Arc::new(FakeAccounts::default());
    fake.set_bots(vec![BotProfile {
        strategy: "Banker".into(),
        strategy_version: "1".into(),
        account_id: Uuid::new_v4(),
        name: "BankerBot".into(),
    }]);
    let now = unix_now();
    let client = AccountsClient::with_transport(ISSUER, "flip7", store, fake.clone(), now)
        .await
        .unwrap();
    let event = AccountsEvent::Snapshot {
        revoked_sids: vec![],
        suspended_accounts: vec![],
        keys: fake.issuer.jwks(),
    };
    client
        .apply_event(EventEnvelope { seq: 1, event }, now)
        .await
        .unwrap();
    client.refresh_bots().await.unwrap();
    let accounts = Arc::new(Accounts::new(client, ISSUER));
    accounts.reload_bots().await;

    let lobby = Lobby::with_store(1000, games).with_accounts(Some(accounts.clone()));
    let state = common::state(lobby);
    let table = Arc::new(Table {
        state: state.clone(),
        fake,
        accounts,
    });
    let test = Router::new()
        .route("/api/test/game", post(finished_game))
        .route("/api/test/suspend/{account}", post(suspend))
        .with_state(table);
    let app = build_app(state, None).merge(test);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .unwrap();
}
