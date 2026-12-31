//! Games survive a restart, or are given up honestly.

mod common;

use std::time::Duration;

use common::{Client, local_ref, persistent_lobby, play_out, serve, start_game, state, step};
use flip7_core::Frame;
use flip7_server::resume;
use flip7_server::room::RoomPhase;
use flip7_server::store;
use serde_json::Value;

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_game_stopped_in_the_middle_of_a_flip_three_comes_back_the_same() {
    let dir = tempfile::tempdir().unwrap();
    let mut found = None;
    // It takes a spare Second Chance among the three cards: about one game in 100.
    'games: for _ in 0..5_000 {
        let lobby = persistent_lobby(dir.path());
        let (room, token) = start_game(&lobby).await;
        while step(&room).await {
            let g = room.lock().await;
            let game = g.game.as_ref().unwrap();
            let halfway = |f: &Frame| matches!(f, Frame::FlipThree { remaining: 1.., .. });
            if g.deciding().is_some() && game.table().stack.iter().any(halfway) {
                found = Some((
                    g.code.clone(),
                    token,
                    game.state_hash(),
                    serde_json::to_value(g.view().unwrap()).unwrap(),
                ));
                break 'games;
            }
        }
        // The lobby and its store go away here, as in a crash.
    }
    let (code, token, hash, view) = found.expect("someone gets a card to give away mid-flip");

    let lobby = persistent_lobby(dir.path());
    assert_eq!(resume::restore_rooms(&lobby).len(), 1);
    let room = lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        g.restart_wait();
        assert_eq!(g.phase, RoomPhase::InGame);
        assert_eq!(g.game.as_ref().unwrap().state_hash(), hash);
        assert_eq!(serde_json::to_value(g.view().unwrap()).unwrap(), view);
        assert!(g.players.iter().all(|p| !p.connected()));
        assert_eq!(g.players[0].name, "Alice");
        assert_eq!(g.players[1].strategy(), Some("Banker"));
    }
    assert_eq!(lobby.get_session(&token).unwrap().code, code);

    play_out(&room).await;
    let local_ref = local_ref(&room).await;
    let actions = room.lock().await.game.as_ref().unwrap().action_count();
    assert_eq!(room.lock().await.last_replay_ref.as_ref(), Some(&local_ref));
    let status = lobby.store.status(&local_ref).unwrap();
    assert_eq!(status.as_deref(), Some(store::STATUS_FINISHED));
    let stored = lobby.store.replay_bundle(&local_ref).unwrap().unwrap();
    let bundle: Value = serde_json::from_slice(&stored).unwrap();
    assert_eq!(
        (&bundle["replay_format"], &bundle["game"]),
        (&1.into(), &"flip7".into())
    );
    assert_eq!(
        bundle["history"]["actions"].as_array().unwrap().len() as u64,
        actions
    );
    assert_eq!(bundle["seats"][2]["bot"], "Racer");
    assert!(!String::from_utf8(stored).unwrap().contains(&token));

    drop(lobby);
    assert!(resume::restore_rooms(&persistent_lobby(dir.path())).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_log_that_does_not_replay_is_given_up() {
    for tamper in [
        "UPDATE game_actions SET state_hash = 'bogus' WHERE idx = 4",
        "DELETE FROM game_actions WHERE idx = 4",
        "UPDATE game_rooms SET rules_rev = rules_rev + 1",
        "UPDATE game_rooms SET config = '{}'",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let local_ref = {
            let lobby = persistent_lobby(dir.path());
            let (room, _) = start_game(&lobby).await;
            for _ in 0..8 {
                step(&room).await;
            }
            local_ref(&room).await
        };
        let conn = rusqlite::Connection::open(dir.path().join("game.db")).unwrap();
        assert!(conn.execute(tamper, []).unwrap() > 0);
        let lobby = persistent_lobby(dir.path());
        assert!(resume::restore_rooms(&lobby).is_empty(), "{tamper}");
        let status = lobby.store.status(&local_ref).unwrap();
        assert_eq!(status.as_deref(), Some(store::STATUS_UNRECOVERABLE));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_player_gets_back_in_after_a_restart_and_is_told_about_the_next() {
    let dir = tempfile::tempdir().unwrap();
    let (code, token) = {
        let lobby = persistent_lobby(dir.path());
        let (room, token) = start_game(&lobby).await;
        common::until_turn_of(&room, 0).await;
        (room.lock().await.code.clone(), token)
    };
    let state = state(persistent_lobby(dir.path()));
    assert_eq!(resume::resume_games(&state).await, 1);
    let addr = serve(state.clone()).await;
    let mut alice = Client::connect(addr, &code, &token).await;
    let sync = alice.until("Sync").await;
    assert_eq!(sync["view"]["action_needed"]["player"], 0);
    let left = sync["clock"]["left_ms"].as_u64().unwrap();
    assert!((55_000..=60_000).contains(&left), "a full turn: {left}");
    state.shutdown.send(true).unwrap();
    assert_eq!(alice.until_closed().await, 1012);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn deserted_rooms_are_closed_and_their_games_abandoned() {
    let dir = tempfile::tempdir().unwrap();
    let lobby = persistent_lobby(dir.path());
    let (room, _) = start_game(&lobby).await;
    for _ in 0..10 {
        step(&room).await;
    }
    lobby.create_room("Idle".into(), false, None, None).unwrap();
    let local_ref = local_ref(&room).await;
    let long = Duration::from_secs(600);
    lobby.sweep(long, long);
    assert_eq!(lobby.rooms.len(), 2);
    tokio::time::sleep(Duration::from_millis(20)).await;
    lobby.sweep(long, Duration::from_millis(5));
    assert!(lobby.rooms.is_empty() && lobby.sessions.is_empty());
    let status = lobby.store.status(&local_ref).unwrap();
    assert_eq!(status.as_deref(), Some(store::STATUS_ABANDONED));
    assert!(lobby.store.replay_bundle(&local_ref).unwrap().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_game_comes_back_with_its_own_rules() {
    let dir = tempfile::tempdir().unwrap();
    let (code, hash) = {
        let lobby = persistent_lobby(dir.path());
        let (code, _) = lobby
            .create_room("Alice".into(), false, None, None)
            .unwrap();
        let room = lobby.get_room(&code).unwrap();
        {
            let mut g = room.lock().await;
            g.configure_slot(1, Some("Banker".into())).unwrap();
            g.set_rules("Reshuffle").unwrap();
            g.pace = common::NO_WAIT;
            g.start_game().unwrap();
        }
        while room.lock().await.view().unwrap().round_number < 3 {
            assert!(step(&room).await, "the game ended too soon");
        }
        let g = room.lock().await;
        (code, g.game.as_ref().unwrap().state_hash())
    };
    let lobby = persistent_lobby(dir.path());
    assert_eq!(resume::restore_rooms(&lobby).len(), 1);
    let room = lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        g.restart_wait();
        assert_eq!(g.game.as_ref().unwrap().state_hash(), hash);
        assert_eq!(g.view().unwrap().rules_name, "Reshuffle");
        assert_eq!(g.state().rules, "Reshuffle");
    }
    play_out(&room).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn names_stay_for_the_game_and_old_ones_change_after_it() {
    let dir = tempfile::tempdir().unwrap();
    // The second is a matched game from before bots had names of their own.
    for (before, after) in [
        (["Alice", "Mia", "Leo"], ["Alice", "Mia", "Leo"]),
        (["Banker", "Banker", "Racer"], ["Banker", "Mia", "Leo"]),
    ] {
        let code = {
            let lobby = persistent_lobby(dir.path());
            let (code, _) = lobby
                .create_room(before[0].into(), false, None, None)
                .unwrap();
            let room = lobby.get_room(&code).unwrap();
            let mut g = room.lock().await;
            g.configure_slot(1, Some("Banker".into())).unwrap();
            g.configure_slot(2, Some("Racer".into())).unwrap();
            for (player, name) in g.players.iter_mut().zip(before) {
                player.name = name.into();
            }
            g.start_game().unwrap();
            code
        };
        let lobby = persistent_lobby(dir.path());
        assert_eq!(resume::restore_rooms(&lobby).len(), 1);
        let room = lobby.get_room(&code).unwrap();
        let names = |g: &flip7_server::room::Room| -> Vec<String> {
            g.players[..3].iter().map(|p| p.name.clone()).collect()
        };
        {
            let mut g = room.lock().await;
            g.pace = common::NO_WAIT;
            g.restart_wait();
            assert_eq!(names(&g), before);
            assert_eq!(g.view().unwrap().names, before);
        }
        play_out(&room).await;
        let mut g = room.lock().await;
        g.play_again().unwrap();
        assert_eq!(names(&g), after);
        assert_eq!(g.players[1].strategy(), Some("Banker"));
    }
}
