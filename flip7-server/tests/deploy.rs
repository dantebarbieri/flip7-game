//! What `deploy-games.sh` relies on: quiesce, drain, `check-compat` and
//! `export-replays`.

mod common;

use std::path::Path;
use std::process::{Command, Output};
use std::time::Duration;

use common::{
    Client, local_ref, persistent_lobby, play_out, post, serve, start_game, state, step,
    until_turn_of,
};
use flip7_core::PlayerAction;
use flip7_server::lobby::{Lobby, NoRoom};
use flip7_server::room::Refusal;
use flip7_server::store::Store;
use flip7_server::{AppState, admin, compat};
use serde_json::{Value, json};

fn game_admin(args: &[&str], addr: Option<&str>) -> Output {
    Command::new(env!("CARGO_BIN_EXE_game-admin"))
        .args(args)
        .env_remove("STATE_DIR")
        .env("ADMIN_ADDR", addr.unwrap_or("127.0.0.1:1"))
        .output()
        .unwrap()
}

async fn admin_listener(state: AppState) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let app = admin::admin_router(state);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn quiescing_holds_everything_and_releasing_carries_on() {
    let state = state(Lobby::new(10));
    let (room, token) = start_game(&state.lobby).await;
    until_turn_of(&room, 0).await;
    let addr = serve(state.clone()).await;
    let admin_addr = admin_listener(state.clone()).await;
    let code = room.lock().await.code.clone();
    let mut alice = Client::connect(addr, &code, &token).await;
    let view = alice.until("Sync").await["view"].clone();
    let index = view["action_count"].as_u64().unwrap();
    let (_, action) = common::sensible(&view).unwrap();
    let hash = || async { room.lock().await.game.as_ref().unwrap().state_hash() };
    let before = hash().await;
    let left_before = room.lock().await.turn_remaining().unwrap();

    let quiesce = game_admin(&["quiesce", "--ttl", "30"], Some(&admin_addr));
    assert_eq!(quiesce.status.code(), Some(0));
    assert_eq!(
        serde_json::from_slice::<Value>(&quiesce.stdout).unwrap()["paused"],
        true
    );
    let refused = state.lobby.create_room("Bob".into(), false, None, None);
    assert_eq!(refused.unwrap_err(), NoRoom::Updating);
    let create = post(addr, "/rooms", json!({ "player_name": "Bob" })).await;
    assert_eq!(create.0, 503);
    alice.act(index, action).await;
    assert!(alice.until("Paused").await["retry_after_ms"].as_u64() > Some(0));
    {
        let mut g = room.lock().await;
        assert_eq!(g.act(0, index, action), Err(Refusal::Paused));
        // Whatever the clock says, nothing is decided for anyone.
        g.turn_timer_secs = Some(0);
        g.tick();
        g.turn_timer_secs = Some(60);
    }
    assert_eq!(hash().await, before);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let release = game_admin(&["release"], Some(&admin_addr));
    assert_eq!(release.status.code(), Some(0));
    let clock = alice.until("Clock").await;
    let left = Duration::from_millis(clock["clock"]["left_ms"].as_u64().unwrap());
    // The animation went on during the pause, but the full turn is left.
    let least = left_before.min(Duration::from_secs(60)) - Duration::from_millis(300);
    assert!(left > least, "{left:?} of {left_before:?}");
    alice.act(index, action).await;
    assert_eq!(alice.until("Step").await["view"]["action_count"], index + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_forgotten_quiesce_ends_by_itself() {
    let state = state(Lobby::new(10));
    admin::quiesce(&state, Duration::from_millis(200)).await;
    assert!(admin::status(&state).paused);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!admin::status(&state).paused);
    assert!(state.lobby.store.unreleased_quiesce().is_none());
    assert!(
        state
            .lobby
            .create_room("Bob".into(), false, None, None)
            .is_ok()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn draining_stops_new_rooms_but_not_games() {
    let state = state(Lobby::new(10));
    let (room, _) = start_game(&state.lobby).await;
    let addr = admin_listener(state.clone()).await;
    let drain = |on: &str| {
        let out = game_admin(&["drain", on], Some(&addr));
        assert_eq!(out.status.code(), Some(0));
        serde_json::from_slice::<Value>(&out.stdout).unwrap()["draining"].clone()
    };
    assert_eq!(drain("on"), true);
    let refused = state.lobby.create_room("Bob".into(), false, None, None);
    assert_eq!(refused.unwrap_err(), NoRoom::Updating);
    for _ in 0..5 {
        assert!(step(&room).await);
    }
    let status = game_admin(&["status"], Some(&addr));
    assert!(
        String::from_utf8(status.stdout)
            .unwrap()
            .contains("\"draining\":true")
    );
    assert_eq!(drain("off"), false);
    assert!(
        state
            .lobby
            .create_room("Bob".into(), false, None, None)
            .is_ok()
    );
}

#[test]
fn exit_codes_tell_failure_from_misuse() {
    for (args, code) in [
        (&["status"][..], 1),
        (&["release"], 1),
        (&[], 2),
        (&["reboot"], 2),
        (&["quiesce", "--ttl"], 2),
        (&["quiesce", "--ttl", "soon"], 2),
        (&["drain"], 2),
        (&["drain", "maybe"], 2),
        (&["check-compat"], 2),
        (&["check-compat", "--state-dir", "/nonexistent"], 1),
        (&["export-replays", "--state-dir", "/nonexistent"], 1),
        (&["export-replays", "/nonexistent"], 2),
    ] {
        assert_eq!(game_admin(args, None).status.code(), Some(code), "{args:?}");
    }
}

fn sql(dir: &Path, statement: &str, local_ref: &str) {
    let conn = rusqlite::Connection::open(dir.join("game.db")).unwrap();
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    assert!(conn.execute(statement, [local_ref]).unwrap() > 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn check_compat_names_the_games_that_would_be_lost() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_str().unwrap();
    let lobby = persistent_lobby(dir.path());
    let mut refs = Vec::new();
    for _ in 0..3 {
        let (room, _) = start_game(&lobby).await;
        for _ in 0..9 {
            step(&room).await;
        }
        refs.push(local_ref(&room).await);
    }
    let out = game_admin(&["check-compat", "--state-dir", path, "--json"], None);
    assert_eq!(out.status.code(), Some(0));
    let report: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        (&report["active"], &report["incompatible"]),
        (&json!(3), &json!([]))
    );

    sql(
        dir.path(),
        "UPDATE game_rooms SET rules_rev = rules_rev + 1 WHERE local_ref = ?1",
        &refs[1],
    );
    sql(
        dir.path(),
        "UPDATE game_actions SET state_hash = 'x' WHERE local_ref = ?1 AND idx = 7",
        &refs[2],
    );
    let out = game_admin(&["check-compat", "--state-dir", path], None);
    assert_eq!(out.status.code(), Some(1));
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(!text.contains(&refs[0]) && text.contains(&refs[1]) && text.contains(&refs[2]));
    assert!(text.contains("state hash mismatch after action 7"));
    let untouched = lobby.store.status(&refs[1]).unwrap();
    assert_eq!(untouched.as_deref(), Some("active"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn export_replays_leaves_out_live_games() {
    let dir = tempfile::tempdir().unwrap();
    let lobby = persistent_lobby(dir.path());
    let mut refs = Vec::new();
    for finished in [true, true, false] {
        let (room, _) = start_game(&lobby).await;
        if finished {
            play_out(&room).await;
        } else {
            step(&room).await;
        }
        refs.push(local_ref(&room).await);
    }
    let recorded = lobby.store.replay_bundle(&refs[1]).unwrap().unwrap();
    sql(
        dir.path(),
        "DELETE FROM game_replays WHERE local_ref = ?1",
        &refs[1],
    );
    let out_dir = tempfile::tempdir().unwrap();
    let out = game_admin(
        &[
            "export-replays",
            out_dir.path().to_str().unwrap(),
            "--state-dir",
            dir.path().to_str().unwrap(),
        ],
        None,
    );
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    let file = |r: &str| std::fs::read(out_dir.path().join(format!("{r}.json")));
    assert_eq!(
        file(&refs[0]).unwrap(),
        lobby.store.replay_bundle(&refs[0]).unwrap().unwrap()
    );
    assert_eq!(file(&refs[1]).unwrap(), recorded, "rebuilt the same");
    assert!(file(&refs[2]).is_err());
    // Nor does it say anything about the live one.
    let said = [out.stdout, out.stderr].concat();
    assert!(!String::from_utf8(said).unwrap().contains(&refs[2]));

    let report = compat::export_replays(
        &Store::open_read_only(dir.path()).unwrap(),
        &out_dir.path().join("again"),
    );
    let report = report.unwrap();
    assert_eq!((report.stored, report.rebuilt), (1, 1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn reading_a_store_never_makes_one() {
    let dir = tempfile::tempdir().unwrap();
    assert!(Store::open_read_only(dir.path()).is_err());
    assert!(!dir.path().join("game.db").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_move_that_cannot_be_saved_did_not_happen() {
    let dir = tempfile::tempdir().unwrap();
    let lobby = persistent_lobby(dir.path());
    let (room, _) = start_game(&lobby).await;
    until_turn_of(&room, 0).await;
    let conn = rusqlite::Connection::open(dir.path().join("game.db")).unwrap();
    conn.execute_batch("ALTER TABLE game_actions RENAME TO elsewhere")
        .unwrap();
    let mut g = room.lock().await;
    let game = g.game.as_ref().unwrap();
    let (hash, index) = (game.state_hash(), game.action_count());
    let action = game.timeout_action().unwrap();
    assert!(matches!(g.act(0, index, action), Err(Refusal::No(_))));
    let game = g.game.as_ref().unwrap();
    assert_eq!((game.state_hash(), game.action_count()), (hash, index));
    conn.execute_batch("ALTER TABLE elsewhere RENAME TO game_actions")
        .unwrap();
    assert_eq!(g.act(0, index, action), Ok(()));
    assert_ne!(action, PlayerAction::ContinueToNextRound);
}
