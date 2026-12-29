//! A server with one processor has one runtime worker. The accounts client
//! writes to the same `game.db` in transactions that wait between statements, so
//! a save that keeps the worker to itself waits for something only that worker
//! can finish, until SQLite gives up: "database is locked".

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{local_ref, start_game, state, step, until_turn_of};
use flip7_core::{ActionNeeded, PlayerAction};
use flip7_server::lobby::Lobby;
use flip7_server::room::{Refusal, RoomPhase, SharedRoom};
use flip7_server::store::{self, Store};
use flip7_server::{AppState, admin, resume};
use tokio::sync::oneshot;

/// SQLite gives up after five.
const PROMPT: Duration = Duration::from_secs(2);

struct Server {
    dir: tempfile::TempDir,
    state: AppState,
    accounts: game_accounts::Store,
}

impl Server {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open_dir(dir.path()).unwrap());
        let url = format!("sqlite:{}?mode=rwc", dir.path().join("game.db").display());
        let accounts = game_accounts::Store::connect(&url).await.unwrap();
        let state = state(Lobby::with_store(1000, store));
        Self {
            dir,
            state,
            accounts,
        }
    }

    /// Run `work` on the worker while accounts is in the middle of a
    /// transaction, during which `meanwhile` happens too.
    async fn during_a_transaction<T: Send + 'static>(
        &self,
        meanwhile: impl FnOnce() + Send + 'static,
        work: impl Future<Output = T> + Send + 'static,
    ) -> T {
        let accounts = self.accounts.clone();
        let (writing, begun) = oneshot::channel();
        let transaction = tokio::spawn(async move {
            let mut tx = accounts.begin().await.unwrap();
            tx.cache_put("test", &1).await.unwrap();
            writing.send(()).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
            meanwhile();
            tx.commit().await.unwrap();
        });
        let work = tokio::spawn(async move {
            begun.await.unwrap();
            let start = Instant::now();
            let result = work.await;
            (result, start.elapsed())
        });
        let (result, took) = work.await.unwrap();
        transaction.await.unwrap();
        assert!(took < PROMPT, "the worker was blocked for {took:?}");
        result
    }
}

/// Something is saved already, and she may hit.
async fn game_at_alices_turn(server: &Server) -> SharedRoom {
    loop {
        let (room, _) = start_game(&server.state.lobby).await;
        step(&room).await;
        until_turn_of(&room, 0).await;
        let needed = room.lock().await.game.as_ref().unwrap().action_needed();
        if matches!(needed, ActionNeeded::HitOrStay { player: 0, .. }) {
            return room;
        }
        room.lock()
            .await
            .abandon_game(store::STATUS_ABANDONED)
            .unwrap();
        let code = room.lock().await.code.clone();
        server.state.lobby.rooms.remove(&code);
    }
}

async fn desert(room: &SharedRoom) {
    room.lock().await.last_activity = Instant::now() - Duration::from_secs(60);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_move_is_saved() {
    let server = Server::new().await;
    let room = game_at_alices_turn(&server).await;
    let id = local_ref(&room).await;
    let before = server.state.lobby.store.actions(&id).unwrap().len();
    let playing = room.clone();
    let result = server
        .during_a_transaction(|| {}, async move {
            let mut g = playing.lock().await;
            let index = g.game.as_ref().unwrap().action_count();
            g.act(0, index, PlayerAction::Hit)
        })
        .await;
    result.unwrap();
    let after = server.state.lobby.store.actions(&id).unwrap().len();
    assert_eq!(after, before + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_game_starts() {
    let server = Server::new().await;
    let lobby = server.state.clone();
    server
        .during_a_transaction(|| {}, async move { start_game(&lobby.lobby).await })
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_server_quiesces() {
    let server = Server::new().await;
    let room = game_at_alices_turn(&server).await;
    let state = server.state.clone();
    let status = server
        .during_a_transaction(|| {}, async move {
            // The save has the store, and the barrier has to wait for it.
            let saving = tokio::spawn(async move {
                let mut g = room.lock().await;
                let index = g.game.as_ref().unwrap().action_count();
                g.act(0, index, PlayerAction::Hit)
            });
            let status = admin::quiesce(&state, Duration::from_secs(30)).await;
            // Either it made it, or it was refused as a whole.
            let _ = saving.await.unwrap();
            status
        })
        .await;
    assert!(status.paused);
}

/// Housekeeping must not keep the list of rooms to itself while it saves.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn an_abandoned_game_is_closed_while_rooms_open() {
    let server = Server::new().await;
    let room = game_at_alices_turn(&server).await;
    let id = local_ref(&room).await;
    desert(&room).await;
    let (opening, sweeping) = (server.state.clone(), server.state.clone());
    server
        .during_a_transaction(
            move || {
                // Enough to land in every part of the map.
                for _ in 0..500 {
                    let name = "Bob".to_string();
                    opening.lobby.create_room(name, false, None, None).unwrap();
                }
            },
            async move {
                sweeping
                    .lobby
                    .sweep(Duration::from_secs(300), Duration::from_secs(30));
            },
        )
        .await;
    let status = server.state.lobby.store.status(&id).unwrap();
    assert_eq!(status.as_deref(), Some(store::STATUS_ABANDONED));
    assert!(room.lock().await.phase == RoomPhase::GameOver);
    assert_eq!(server.state.lobby.rooms.len(), 500);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn games_resume_and_broken_ones_are_marked() {
    let server = Server::new().await;
    let good = local_ref(&game_at_alices_turn(&server).await).await;
    let bad = local_ref(&game_at_alices_turn(&server).await).await;
    let conn = rusqlite::Connection::open(server.dir.path().join("game.db")).unwrap();
    let broken = "UPDATE game_actions SET state_hash = 'no' WHERE local_ref = ?1";
    conn.execute(broken, [&bad]).unwrap();
    let next = state(common::persistent_lobby(server.dir.path()));
    let resuming = next.clone();
    let count = server
        .during_a_transaction(|| {}, async move { resume::resume_games(&resuming).await })
        .await;
    assert_eq!(count, 1);
    let status = |id: &str| next.lobby.store.status(id).unwrap().unwrap();
    assert_eq!(status(&good), store::STATUS_ACTIVE);
    assert_eq!(status(&bad), store::STATUS_UNRECOVERABLE);
}

/// When a save fails after all, the move never happened, and everything else
/// went on in the meantime.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_move_that_cannot_be_saved_did_not_happen() {
    let server = Server::new().await;
    let room = game_at_alices_turn(&server).await;
    let id = local_ref(&room).await;
    let look = || async {
        let g = room.lock().await;
        let game = g.game.as_ref().unwrap();
        (game.action_count(), game.state_hash())
    };
    let before = look().await;
    let mut news = room.lock().await.tx.subscribe();
    let hit = |room: SharedRoom, index| {
        tokio::spawn(async move { room.lock().await.act(0, index, PlayerAction::Hit) })
    };

    let stuck = rusqlite::Connection::open(server.dir.path().join("game.db")).unwrap();
    stuck.execute_batch("BEGIN IMMEDIATE").unwrap();
    let ticks = tokio::spawn(async {
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Instant::now()
    });
    let refused = hit(room.clone(), before.0).await.unwrap();
    let gave_up = Instant::now();
    assert!(matches!(refused, Err(Refusal::No(_))), "{refused:?}");
    assert!(ticks.await.unwrap() < gave_up, "the worker was blocked");
    assert_eq!(look().await, before);
    assert!(news.try_recv().is_err(), "nobody hears of it");
    stuck.execute_batch("ROLLBACK").unwrap();

    hit(room.clone(), before.0).await.unwrap().unwrap();
    let saved = server.state.lobby.store.actions(&id).unwrap();
    assert_eq!(saved.len() as u64, before.0 + 1);
    assert_eq!(saved.last().unwrap().state_hash, look().await.1);
}
