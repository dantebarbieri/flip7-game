//! Party links: one address, one table, however many people follow it.

mod common;

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::{Client, local_ref, persistent_lobby, play_out, post, serve, state};
use flip7_server::limits;
use flip7_server::lobby::Lobby;
use flip7_server::resume;
use flip7_server::room::{RoomPhase, SharedRoom};
use serde_json::{Value, json};
use uuid::Uuid;

async fn open(addr: SocketAddr, party: Uuid, name: &str) -> (u16, Value) {
    let body = json!({ "player_name": name });
    post(addr, &format!("/party/{party}"), body).await
}

async fn look(addr: SocketAddr, party: &str) -> (u16, Value) {
    let url = format!("http://{addr}/api/party/{party}");
    let response = reqwest::get(url).await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or_default())
}

fn room_of(lobby: &Lobby, joined: &Value) -> SharedRoom {
    lobby
        .get_room(joined["room_code"].as_str().unwrap())
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_first_opens_a_table_and_the_others_join_it() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let party = Uuid::new_v4();
    assert_eq!(look(addr, &party.to_string()).await.0, 404);

    let (status, mom) = open(addr, party, "Mom").await;
    assert_eq!((status, &mom["created"]), (200, &json!(true)));
    let (status, dad) = open(addr, party, "Dad").await;
    assert_eq!((status, &dad["created"]), (200, &json!(false)));
    assert_eq!(mom["room_code"], dad["room_code"]);
    assert_ne!(mom["session_token"], dad["session_token"]);
    let (_, info) = look(addr, &party.to_string()).await;
    assert_eq!(info["room_code"], mom["room_code"]);
    assert_eq!((&info["players"], &info["seats"]), (&json!(2), &json!(8)));

    // Another party has its own.
    let (_, other) = open(addr, Uuid::new_v4(), "Eve").await;
    assert_ne!(other["room_code"], mom["room_code"]);

    // Both tokens work, and two are enough to play.
    let code = mom["room_code"].as_str().unwrap();
    let token = |who: &Value| who["session_token"].as_str().unwrap().to_string();
    let mut host = Client::connect(addr, code, &token(&mom)).await;
    let mut guest = Client::connect(addr, code, &token(&dad)).await;
    host.send(json!({ "type": "StartGame" })).await;
    let view = guest.until("Step").await["view"].clone();
    assert_eq!(view["names"], json!(["Mom", "Dad"]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn eight_at_once_get_one_table() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let party = Uuid::new_v4();
    let names: Vec<String> = (0..8).map(|i| format!("P{i}")).collect();
    let all = futures::future::join_all(names.iter().map(|name| open(addr, party, name))).await;
    assert!(all.iter().all(|(status, _)| *status == 200), "{all:?}");
    let created = all.iter().filter(|(_, joined)| joined["created"] == true);
    assert_eq!(created.count(), 1);
    assert_eq!(state.lobby.rooms.len(), 1);
    let room = room_of(&state.lobby, &all[0].1);
    assert!(room.lock().await.players.iter().all(|p| p.is_human()));

    let (status, why) = open(addr, party, "Late").await;
    assert_eq!((status, why), (400, json!("Every seat is taken")));
}

/// The real race: many threads asking for a room that is not there yet.
#[test]
fn a_party_is_opened_once_whatever_the_timing() {
    let lobby = Lobby::new(100);
    for _ in 0..50 {
        let party = Uuid::new_v4();
        let start = std::sync::Barrier::new(8);
        let opened: Vec<_> = std::thread::scope(|scope| {
            let ask = || {
                start.wait();
                lobby.party_room(party, "Ann".into(), None, None, || true)
            };
            let asking: Vec<_> = (0..8).map(|_| scope.spawn(ask)).collect();
            asking
                .into_iter()
                .map(|t| t.join().unwrap().unwrap())
                .collect()
        });
        assert!(opened.iter().all(|(code, _)| *code == opened[0].0));
        assert_eq!(opened.iter().filter(|(_, host)| host.is_some()).count(), 1);
    }
    assert_eq!(lobby.rooms.len(), 50);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_link_that_is_not_an_id_opens_nothing() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    for wrong in ["party", "123", "0b9d6c0e-7a44-4c3e-9d0a-zzzzzzzzzzzz"] {
        let body = json!({ "player_name": "Mom" });
        let (status, why) = post(addr, &format!("/party/{wrong}"), body).await;
        assert_eq!(status, 400);
        assert!(why.as_str().unwrap().contains("not valid"), "{why}");
        assert_eq!(look(addr, wrong).await.0, 400);
    }
    assert!(state.lobby.rooms.is_empty() && state.lobby.parties.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_started_game_can_only_be_watched_and_a_closed_table_makes_way() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let party = Uuid::new_v4();
    let (_, mom) = open(addr, party, "Mom").await;
    open(addr, party, "Dad").await;
    let room = room_of(&state.lobby, &mom);
    room.lock().await.start_game().unwrap();

    let (status, why) = open(addr, party, "Late").await;
    assert_eq!(status, 400);
    assert_eq!(why, "This game has already started");
    let (_, info) = look(addr, &party.to_string()).await;
    assert_eq!(info["phase"], "in_game");
    let watch = format!("/rooms/{}/spectate", info["room_code"].as_str().unwrap());
    let watching = post(addr, &watch, json!({ "player_name": "Late" })).await;
    assert_eq!(watching.0, 200);

    // Everyone leaves and the table closes.
    drop(room);
    tokio::time::sleep(Duration::from_millis(20)).await;
    let soon = Duration::from_millis(5);
    state.lobby.sweep(soon, soon);
    assert!(state.lobby.rooms.is_empty() && state.lobby.parties.is_empty());
    let (status, again) = open(addr, party, "Mom").await;
    assert_eq!((status, &again["created"]), (200, &json!(true)));
    assert_ne!(again["room_code"], mom["room_code"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn opening_counts_as_opening_and_joining_goes_on_while_draining() {
    let state = state(Lobby::new(50));
    let addr = serve(state.clone()).await;
    let party = Uuid::new_v4();
    assert_eq!(open(addr, party, "Mom").await.0, 200);
    state.lobby.set_draining(true);
    assert_eq!(open(addr, party, "Dad").await.0, 200);
    let refused = open(addr, Uuid::new_v4(), "Eve").await;
    assert_eq!(refused, (503, json!("updating")));
    state.lobby.set_draining(false);

    for _ in 1..limits::MAX_ROOMS_PER_IP {
        assert_eq!(open(addr, Uuid::new_v4(), "Eve").await.0, 200);
    }
    assert_eq!(open(addr, Uuid::new_v4(), "Eve").await.0, 429);
    assert_eq!(open(addr, party, "Kid").await.0, 200);
    assert_eq!(state.lobby.parties.len(), limits::MAX_ROOMS_PER_IP);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_link_still_leads_to_the_game_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let party = Uuid::new_v4();
    let code = {
        let lobby = persistent_lobby(dir.path());
        let ask = |name: &str| lobby.party_room(party, name.into(), None, None, || true);
        let (code, _) = ask("Mom").unwrap();
        lobby.join_room(&code, "Dad".into(), None).await.unwrap();
        let room = lobby.get_room(&code).unwrap();
        room.lock().await.start_game().unwrap();
        code
    };
    let lobby = persistent_lobby(dir.path());
    let restored = resume::restore_rooms(&lobby);
    let found = lobby.party_room(party, "Kid".into(), None, None, || true);
    let (again, host) = found.unwrap();
    assert_eq!((again, host.is_none()), (code, true));

    // Nothing that others may read says where the link is.
    let room = &restored[0];
    room.lock().await.pace = common::NO_WAIT;
    play_out(room).await;
    assert_eq!(room.lock().await.phase, RoomPhase::GameOver);
    let bundle = lobby.store.replay_bundle(&local_ref(room).await);
    let bundle = String::from_utf8(bundle.unwrap().unwrap()).unwrap();
    assert!(!bundle.contains(&party.to_string()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_party_keeps_the_seat_of_someone_who_is_away() {
    let lobby = Lobby::new(10);
    let party = Uuid::new_v4();
    let ask = |name: &str| lobby.party_room(party, name.into(), None, None, || true);
    let (code, _) = ask("Mom").unwrap();
    let (normal, _) = lobby.create_room("Ann".into(), false, None, None).unwrap();
    let mut dads = Vec::new();
    for code in [&code, &normal] {
        dads.push(lobby.join_room(code, "Dad".into(), None).await.unwrap());
        let room = lobby.get_room(code).unwrap();
        let mut g = room.lock().await;
        let host = g.players[0].member.unwrap();
        g.connect(host);
    }
    let sweep_after = async |code: &str, secs: u64| {
        let room = lobby.get_room(code).unwrap();
        let long_ago = Instant::now().checked_sub(Duration::from_secs(secs));
        room.lock().await.players[1].presence.gone_since = long_ago;
        lobby.sweep(Duration::from_secs(300), Duration::from_secs(600));
    };
    let here = |seat: usize| lobby.get_session(dads[seat].as_str()).is_some();
    sweep_after(&normal, 61).await;
    sweep_after(&code, 590).await;
    assert_eq!((here(0), here(1)), (true, false));

    // The host does not have to wait for him: remove him, or start anyway.
    let room = lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        assert!(g.kick(1).unwrap().is_some());
        g.configure_slot(1, Some("Banker".into())).unwrap();
        g.configure_slot(1, None).unwrap();
    }
    lobby.join_room(&code, "Dad".into(), None).await.unwrap();
    assert_eq!(room.lock().await.start_game(), Ok(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_seat_given_up_after_ten_minutes_can_be_taken_again() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let party = Uuid::new_v4();
    let (_, mom) = open(addr, party, "Mom").await;
    let (_, dad) = open(addr, party, "Dad").await;
    let code = mom["room_code"].as_str().unwrap();
    let _host = Client::connect(addr, code, mom["session_token"].as_str().unwrap()).await;
    let room = room_of(&state.lobby, &mom);
    let long_ago = Instant::now().checked_sub(Duration::from_secs(601));
    room.lock().await.players[1].presence.gone_since = long_ago;
    let long = Duration::from_secs(600);
    state.lobby.sweep(long, long);
    let old = dad["session_token"].as_str().unwrap();
    let mut late = Client::introduce(addr, code, old, None).await;
    assert_eq!(late.until_closed().await, 4404);
    let (_, back) = open(addr, party, "Dad").await;
    assert_eq!(
        (&back["room_code"], &back["created"]),
        (&mom["room_code"], &json!(false))
    );
    assert_eq!(room.lock().await.players[1].name, "Dad");
}
