//! Whole games over real sockets, and what the server refuses.

mod common;

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use common::{Client, NO_WAIT, post, sensible, serve, start_game, state, step};
use flip7_core::{Event, PlayerAction, Seed};
use flip7_server::limits;
use flip7_server::lobby::{Lobby, NoRoom};
use flip7_server::room::{Pace, RoomPhase, SharedRoom};
use flip7_server::{AppState, AppStateInner};
use serde_json::{Value, json};

/// Every field a client may ever receive. A new one has to be added here, by
/// someone who has made sure that it says nothing about the deck.
const PUBLIC_FIELDS: &[&str] = &[
    // Envelopes and rooms.
    "type",
    "state",
    "member",
    "code",
    "message",
    "reason",
    "retry_after_ms",
    "room_code",
    "phase",
    "host",
    "seats",
    "spectators",
    "name",
    "player_type",
    "kind",
    "strategy",
    "connected",
    "away_secs",
    "forfeited",
    "odds",
    "turn_timer_secs",
    "rules",
    "ledger",
    "queue",
    "last_replay_ref",
    "clock",
    "left_ms",
    "limit_ms",
    "ready",
    "rounds",
    "by",
    "seat",
    "index",
    // The table.
    "view",
    "rules_name",
    "target_score",
    "names",
    "round_number",
    "dealer",
    "turn",
    "action_needed",
    "players",
    "stack",
    "deck_size",
    "discard_size",
    "deck_counts",
    "action_count",
    // After a round.
    "what_ifs",
    "banked",
    "steps",
    "saved",
    "forced",
    "best",
    "cards",
    "status",
    "score",
    "total",
    "numbers",
    "multiplier",
    "plus",
    "bonus",
    "busts",
    "saves",
    "flip_sevens",
    "served",
    "player",
    "remaining",
    "set_aside",
    // What happened.
    "action",
    "target",
    "events",
    "card",
    "reason",
    "still_to_flip",
    "number",
    "from",
    "to",
    "can_stay",
    "options",
    "result",
    "round_scores",
    "totals",
    "busted",
    "flipped_seven",
    "statuses",
    "winners",
];

fn fields(value: &Value, into: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            for (key, value) in map {
                into.insert(key.clone());
                fields(value, into);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| fields(item, into)),
        _ => {}
    }
}

/// Alice hosts, Bob joins, and both start a game. Returns what they were dealt.
async fn two_players(addr: std::net::SocketAddr, lobby: &Lobby) -> (SharedRoom, Client, Client) {
    let (status, room) = post(
        addr,
        "/rooms",
        json!({ "player_name": "Alice", "odds": true }),
    )
    .await;
    assert_eq!(status, 200, "{room}");
    let code = room["room_code"].as_str().unwrap();
    let mut alice = Client::connect(addr, code, room["session_token"].as_str().unwrap()).await;
    let bob = Client::join(addr, code, "Bob").await;
    alice.send(json!({ "type": "StartGame" })).await;
    (lobby.get_room(code).unwrap(), alice, bob)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn nobody_is_sent_the_seed_or_the_deck_before_the_end() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (room, mut alice, mut bob) = two_players(addr, &state.lobby).await;
    let mut watcher = {
        let code = room.lock().await.code.clone();
        let body = json!({ "player_name": "Eve" });
        let (_, joined) = post(addr, &format!("/rooms/{code}/spectate"), body).await;
        Client::connect(addr, &code, joined["session_token"].as_str().unwrap()).await
    };

    let mut step = alice.until("Step").await;
    assert_eq!(bob.until("Step").await, step);
    let (seed, replay_url) = {
        let g = room.lock().await;
        let Seed::Secret(key) = g.game.as_ref().unwrap().history().seed else {
            panic!("online games need a secret seed");
        };
        let local_ref = g.local_ref.clone().unwrap();
        (key, format!("http://{addr}/api/replays/{local_ref}"))
    };
    let hex: String = seed.iter().map(|b| format!("{b:02x}")).collect();

    let mut answers = Vec::new();
    let mut hashes = Vec::new();
    let mut rejoined = false;
    let (mut pending, mut wondered) = (Vec::<Vec<Value>>::new(), 0);
    for turn in 0.. {
        assert!(turn < 5_000, "the game did not finish");
        let view = &step["view"];
        let index = view["action_count"].as_u64().unwrap();
        assert!(view["deck_counts"].is_array(), "this room shows odds");
        // Before the end, only cards the next deal shows before anyone chooses.
        let drawn = |step: &Value| -> Vec<Value> {
            let events = step["events"].as_array().unwrap().iter();
            let events = events.take_while(|e| e["type"] != "reshuffled");
            events
                .filter(|e| e["type"] == "drew")
                .map(|e| e["card"].clone())
                .collect()
        };
        for shown in pending.drain(..) {
            assert!(drawn(&step).starts_with(&shown), "{shown:?} gave more away");
        }
        if view["action_needed"]["type"] == "RoundOver" {
            for answer in view["what_ifs"].as_array().into_iter().flatten() {
                let steps = answer["steps"].as_array().unwrap();
                assert!(steps.len() <= 2);
                pending.push(steps.iter().map(|s| s["card"].clone()).collect());
                wondered += 1;
            }
        }
        hashes.push(room.lock().await.game.as_ref().unwrap().state_hash());
        if view["action_needed"]["type"] == "GameOver" {
            break;
        }
        if turn % 10 == 0 {
            let live = reqwest::get(&replay_url).await.unwrap();
            assert_eq!(live.status(), 404);
            answers.push(live.text().await.unwrap());
        }
        match sensible(view) {
            Some((seat, action)) => {
                let (player, other) = if seat == 0 {
                    (&mut alice, &mut bob)
                } else {
                    (&mut bob, &mut alice)
                };
                // Some mistakes along the way, for the errors they give.
                if turn % 7 == 0 {
                    other.act(index, action).await;
                    player.act(index + 1, action).await;
                    player.act(index, PlayerAction::ContinueToNextRound).await;
                    player.send(json!({ "type": "Nonsense" })).await;
                }
                player.act(index, action).await;
            }
            None => {
                // Bob drops out between rounds, once, and comes back.
                if !rejoined {
                    rejoined = true;
                    let code = room.lock().await.code.clone();
                    let mut again = Client::connect(addr, &code, &bob.token).await;
                    assert_eq!(bob.until_closed().await, 4409);
                    again.received.append(&mut bob.received);
                    bob = again;
                }
                for client in [&mut alice, &mut bob] {
                    client
                        .send(json!({ "type": "Ready", "index": index }))
                        .await;
                }
            }
        }
        step = loop {
            let next = alice.until("Step").await;
            if next["view"]["action_count"].as_u64().unwrap() > index {
                break next;
            }
        };
        while bob.until("Step").await["view"]["action_count"] != step["view"]["action_count"] {}
    }
    assert!(wondered > 0, "nobody stayed to wonder");
    let last = &step["view"]["action_count"];
    while watcher.until("Step").await["view"]["action_count"] != *last {}

    let mut seen = BTreeSet::new();
    let everything = [&alice.received, &bob.received, &watcher.received, &answers];
    assert!(alice.received.len() > 50 && watcher.received.len() > 50);
    for text in everything.into_iter().flatten() {
        let lower = text.to_lowercase();
        // Any eight bytes of it in a row, in either case.
        for part in hex.as_bytes().windows(16) {
            assert!(
                !lower.contains(std::str::from_utf8(part).unwrap()),
                "{text}"
            );
        }
        // Or as numbers, whole or in words.
        for word in seed.chunks(8) {
            let word: [u8; 8] = word.try_into().unwrap();
            for n in [u64::from_le_bytes(word), u64::from_be_bytes(word)] {
                assert!(!text.contains(&n.to_string()), "{text}");
            }
        }
        let bytes = seed.map(|b| b.to_string()).join(",");
        assert!(!text.contains(&bytes), "{text}");
        // The fingerprint could be used to test guesses.
        for hash in &hashes {
            assert!(!text.contains(hash), "{text}");
        }
        if let Ok(value) = serde_json::from_str(text) {
            fields(&value, &mut seen);
        }
    }
    let unknown: Vec<_> = seen
        .iter()
        .filter(|field| !PUBLIC_FIELDS.contains(&field.as_str()))
        .collect();
    assert!(unknown.is_empty(), "new public fields: {unknown:?}");

    // Now that it is over the players may know everything.
    let state = alice.until("RoomState").await;
    assert_eq!(state["state"]["phase"], "game_over");
    assert!(replay_url.ends_with(state["state"]["last_replay_ref"].as_str().unwrap()));
    let bundle: Value = reqwest::get(&replay_url)
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bundle["history"]["seed"], json!(hex));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn late_and_repeated_clicks_do_nothing() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (room, mut alice, mut bob) = two_players(addr, &state.lobby).await;
    let step = alice.until("Step").await;
    bob.until("Step").await;
    let index = step["view"]["action_count"].as_u64().unwrap();
    let (seat, action) = sensible(&step["view"]).unwrap();
    let (player, other) = if seat == 0 {
        (&mut alice, &mut bob)
    } else {
        (&mut bob, &mut alice)
    };

    // Not their turn, and not a decision that is being asked for.
    other.act(index, action).await;
    assert_eq!(other.until("Error").await["code"], "refused");
    let hash = || async { room.lock().await.game.as_ref().unwrap().state_hash() };
    let before = hash().await;
    player.act(index, PlayerAction::ContinueToNextRound).await;
    assert_eq!(player.until("Error").await["code"], "refused");
    player
        .act(index, PlayerAction::ChooseTarget { target: 99 })
        .await;
    assert_eq!(player.until("Error").await["code"], "refused");
    assert_eq!(hash().await, before);

    // The same click twice counts once.
    player.act(index, action).await;
    player.act(index, action).await;
    // The answer to the second may overtake the news about the first.
    let (mut step, mut error, mut sync) = (Value::Null, Value::Null, Value::Null);
    while step.is_null() || error.is_null() || sync.is_null() {
        let message = player.next().await.unwrap();
        match message["type"].as_str().unwrap() {
            "Step" => step = message,
            "Error" => error = message,
            "Sync" => sync = message,
            _ => {}
        }
    }
    assert_eq!(step["view"]["action_count"], index + 1);
    assert_eq!(error["code"], "stale_action");
    assert_eq!(sync["view"], step["view"]);
    assert_eq!(room.lock().await.human_actions, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn someone_who_reconnects_finds_the_same_table() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (room, mut alice, mut bob) = two_players(addr, &state.lobby).await;
    alice.until("Step").await;
    bob.until("Step").await;
    let (code, token, member) = (
        room.lock().await.code.clone(),
        bob.token.clone(),
        bob.member,
    );
    bob.hang_up().await;
    loop {
        let state = alice.until("RoomState").await;
        if state["state"]["seats"][1]["connected"] == false {
            break;
        }
    }
    for _ in 0..6 {
        assert!(step(&room).await);
    }
    let mut bob = Client::connect(addr, &code, &token).await;
    assert_eq!(bob.member, member);
    let sync = bob.until("Sync").await;
    let view = serde_json::to_value(room.lock().await.view().unwrap()).unwrap();
    assert_eq!(sync["view"], view);
    assert!(sync["clock"]["left_ms"].as_u64().unwrap() > 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_lobby_obeys_the_host_only() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (code, token) = state
        .lobby
        .create_room("Sam".into(), false, None, None)
        .unwrap();
    let mut host = Client::connect(addr, &code, token.as_str()).await;
    let mut guest = Client::join(addr, &code, "sam").await;
    let room = state.lobby.get_room(&code).unwrap();
    assert_eq!(room.lock().await.players[1].name, "sam 2");

    for message in [
        json!({ "type": "StartGame" }),
        json!({ "type": "SetOdds", "odds": true }),
        json!({ "type": "SetTurnTimer", "secs": null }),
        json!({ "type": "ConfigureSlot", "slot": 3, "bot": "Racer" }),
        json!({ "type": "KickPlayer", "slot": 0 }),
        json!({ "type": "PromoteHost", "slot": 1 }),
    ] {
        guest.send(message).await;
        assert_eq!(guest.until("Error").await["code"], "refused");
    }
    for bad in [
        json!({ "type": "SetTurnTimer", "secs": 0 }),
        json!({ "type": "ConfigureSlot", "slot": 1, "bot": "Racer" }),
        json!({ "type": "ConfigureSlot", "slot": 3, "bot": "HAL" }),
        json!({ "type": "ConfigureSlot", "slot": 8, "bot": null }),
        json!({ "type": "KickPlayer", "slot": 0 }),
        json!({ "type": "TakeSlot", "slot": 1 }),
    ] {
        host.send(bad).await;
        assert_eq!(host.until("Error").await["code"], "refused");
    }

    // The host moves, brings a bot, and becomes a spectator and back.
    host.send(json!({ "type": "TakeSlot", "slot": 5 })).await;
    host.send(json!({ "type": "ConfigureSlot", "slot": 3, "bot": "Racer" }))
        .await;
    host.send(json!({ "type": "BecomeSpectator" })).await;
    host.send(json!({ "type": "TakeSlot", "slot": 3 })).await;
    let state_now = loop {
        let state = host.until("RoomState").await["state"].clone();
        if state["seats"][3]["name"] == "Sam" {
            break state;
        }
    };
    assert_eq!(state_now["host"], 1, "the other one took over");
    assert_eq!(state_now["seats"][5]["player_type"]["kind"], "Empty");

    guest.send(json!({ "type": "KickPlayer", "slot": 3 })).await;
    host.until("Kicked").await;
    assert_eq!(host.until_closed().await, 4403);
    let mut back = Client::dial(addr, &code).await;
    back.send(json!({ "type": "Join", "session_token": token.as_str() }))
        .await;
    assert_eq!(back.until_closed().await, 4404);

    // Alone is not enough. Empty seats are closed up when it starts.
    guest.send(json!({ "type": "StartGame" })).await;
    assert_eq!(guest.until("Error").await["code"], "refused");
    assert_eq!(room.lock().await.players.len(), 8);
    guest
        .send(json!({ "type": "ConfigureSlot", "slot": 6, "bot": "Racer" }))
        .await;
    guest.send(json!({ "type": "StartGame" })).await;
    assert_eq!(
        guest.until("Step").await["view"]["names"],
        json!(["sam 2", "Mia"])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_socket_has_to_say_who_it_is_and_behave() {
    let state: AppState = Arc::new(AppStateInner::new(Lobby::new(10)));
    let addr = serve(state.clone()).await;
    let (code, token) = state
        .lobby
        .create_room("Ann".into(), false, None, None)
        .unwrap();
    let (other, _) = state
        .lobby
        .create_room("Bo".into(), false, None, None)
        .unwrap();
    let join = json!({ "type": "Join", "session_token": token.as_str() });
    for (room, first, expected) in [
        (&code, json!({ "type": "Ping" }), 1008),
        (
            &code,
            json!({ "type": "Join", "session_token": "guess" }),
            4404,
        ),
        (&other, join.clone(), 4404),
        (&"NOROOM".to_string(), join.clone(), 4404),
    ] {
        let mut client = Client::dial(addr, room).await;
        client.send(first).await;
        assert_eq!(client.until_closed().await, expected);
    }

    let mut client = Client::connect(addr, &code, token.as_str()).await;
    client.send(json!({ "type": "Ping" })).await;
    client.until("Pong").await;
    client
        .send_raw("x".repeat(limits::MAX_WS_MESSAGE + 1))
        .await;
    client.until_closed().await;
    assert!(!client.received.iter().any(|m| m.contains("xxx")));

    let mut client = Client::connect(addr, &code, token.as_str()).await;
    for _ in 0..60 {
        client.send(json!({ "type": "Ping" })).await;
    }
    // The code can get lost, since the server hangs up without reading the rest.
    assert!([1008, 0].contains(&client.until_closed().await));
    assert!(
        client
            .received
            .iter()
            .filter(|m| m.contains("Pong"))
            .count()
            < 40
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn one_address_cannot_use_up_the_server() {
    let state = state(Lobby::new(50));
    let addr = serve(state.clone()).await;
    let create = || post(addr, "/rooms", json!({ "player_name": "Ann" }));
    for _ in 0..limits::MAX_ROOMS_PER_IP {
        assert_eq!(create().await.0, 200);
    }
    assert_eq!(create().await.0, 429, "too many open at once");
    state.lobby.rooms.clear();
    let more = async {
        let mut made = 0;
        while create().await.0 == 200 {
            made += 1;
        }
        made
    };
    assert_eq!(more.await, 9, "at most 20 tries in ten minutes");

    let (status, _) = post(addr, "/rooms", json!({ "player_name": "x".repeat(20_000) })).await;
    assert_ne!(status, 200);

    // Codes cannot be guessed quickly.
    let mut refused = 0;
    for _ in 0..70 {
        let body = json!({ "player_name": "Ann" });
        refused += u32::from(post(addr, "/rooms/AAAAAA/join", body).await.0 == 429);
    }
    assert_eq!(refused, 10);

    let full = Lobby::new(1);
    full.create_room("Ann".into(), false, None, None).unwrap();
    let second = full.create_room("Bo".into(), false, None, None);
    assert_eq!(second.unwrap_err(), NoRoom::Full);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_full_table_and_a_full_gallery_turn_people_away() {
    let lobby = Lobby::new(10);
    let (code, _) = lobby.create_room("Host".into(), false, None, None).unwrap();
    for i in 1..8 {
        lobby.join_room(&code, format!("P{i}"), None).await.unwrap();
    }
    assert!(lobby.join_room(&code, "Late".into(), None).await.is_err());
    for i in 0..limits::MAX_SPECTATORS {
        let watching = lobby.spectate_room(&code, format!("S{i}"), None);
        watching.await.unwrap();
    }
    assert!(lobby.spectate_room(&code, "S".into(), None).await.is_err());
    let room = lobby.get_room(&code).unwrap();
    assert!(room.lock().await.become_spectator(3).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn time_runs_only_once_the_cards_have_been_seen() {
    let lobby = Lobby::new(10);
    let (room, _) = start_game(&lobby).await;
    common::until_turn_of(&room, 0).await;
    let mut g = room.lock().await;
    let clock = g.clock().unwrap();
    assert_eq!(clock.limit_ms, 60_000);
    assert!(
        (61_000..=90_000).contains(&clock.left_ms),
        "no allowance for the animation: {clock:?}"
    );
    assert!(g.tick() > Duration::ZERO, "nothing is due yet");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_player_who_runs_out_of_time_stays_or_follows_the_fixed_rule() {
    let lobby = Lobby::new(10);
    let (code, _) = lobby
        .create_room("Alice".into(), false, None, None)
        .unwrap();
    lobby.join_room(&code, "Bob".into(), None).await.unwrap();
    let room = lobby.get_room(&code).unwrap();
    let mut g = room.lock().await;
    g.set_turn_timer(Some(5)).unwrap();
    g.start_game().unwrap();
    g.turn_timer_secs = Some(0);
    let mut decisions = 0;
    while g.phase == RoomPhase::InGame {
        g.pace = Pace {
            between_rounds: Duration::ZERO,
            ..NO_WAIT
        };
        g.restart_wait();
        let expected = g.game.as_ref().unwrap().timeout_action().unwrap();
        g.tick();
        let done = g.game.as_ref().unwrap().history().actions.last().copied();
        assert_eq!(done, Some(expected));
        decisions += 1;
        assert!(decisions < 5_000);
    }
    assert_eq!(g.human_actions, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_next_round_waits_for_everyone_who_is_here() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (room, mut alice, bob) = two_players(addr, &state.lobby).await;
    alice.until("Step").await;
    let index = loop {
        let g = room.lock().await;
        if g.deciding().is_none() {
            break g.game.as_ref().unwrap().action_count();
        }
        drop(g);
        step(&room).await;
    };
    alice.send(json!({ "type": "Ready", "index": index })).await;
    assert_eq!(alice.until("Ready").await["seats"], json!([0]));
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let count = || async { room.lock().await.game.as_ref().unwrap().action_count() };
    assert_eq!(count().await, index, "Bob is still looking");
    // He leaves, so nobody has to wait for him.
    bob.hang_up().await;
    let step = loop {
        let step = alice.until("Step").await;
        if step["by"] == "table" && step["action"]["type"] == "ContinueToNextRound" {
            break step;
        }
    };
    assert_eq!(step["view"]["round_number"], 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn bots_play_on_by_themselves() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (code, token) = state
        .lobby
        .create_room("Ann".into(), false, None, None)
        .unwrap();
    let room = state.lobby.get_room(&code).unwrap();
    room.lock().await.pace = NO_WAIT;
    let mut ann = Client::connect(addr, &code, token.as_str()).await;
    for slot in 1..4 {
        ann.send(json!({ "type": "ConfigureSlot", "slot": slot, "bot": "Banker" }))
            .await;
    }
    ann.send(json!({ "type": "StartGame" })).await;
    let mut bots = 0;
    loop {
        let step = ann.until("Step").await;
        bots += u32::from(step["by"] == "bot");
        let view = &step["view"];
        let index = view["action_count"].as_u64().unwrap();
        if view["action_needed"]["type"] == "GameOver" {
            break;
        }
        match sensible(view) {
            Some((0, action)) => ann.act(index, action).await,
            Some(_) => {}
            None => ann.send(json!({ "type": "Ready", "index": index })).await,
        }
    }
    assert!(bots > 20);
    let state = ann.until("RoomState").await["state"].clone();
    assert_eq!(state["seats"][3]["name"], "Zoe");
    ann.send(json!({ "type": "PlayAgain" })).await;
    let state = ann.until("RoomState").await["state"].clone();
    assert_eq!(state["phase"], "lobby");
    assert_eq!(state["seats"].as_array().unwrap().len(), 8);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_table_can_shuffle_all_cards_every_round() {
    let state = state(Lobby::new(10));
    let addr = serve(state.clone()).await;
    let (_, room) = post(addr, "/rooms", json!({ "player_name": "Alice" })).await;
    let code = room["room_code"].as_str().unwrap();
    let mut alice = Client::connect(addr, code, room["session_token"].as_str().unwrap()).await;
    let mut bob = Client::join(addr, code, "Bob").await;
    let rules = |name: &str| json!({ "type": "SetRules", "rules": name });
    bob.send(rules("Reshuffle")).await;
    assert_eq!(bob.until("Error").await["code"], "refused");
    alice.send(rules("House")).await;
    assert_eq!(alice.until("Error").await["code"], "refused");
    alice.send(rules("Reshuffle")).await;
    while bob.until("RoomState").await["state"]["rules"] != "Reshuffle" {}
    alice.send(json!({ "type": "StartGame" })).await;
    let step = alice.until("Step").await;
    assert_eq!(step["view"]["rules_name"], "Reshuffle");

    // Both stay as soon as they can, unless a Freeze gets in the way.
    let room = state.lobby.get_room(code).unwrap();
    let both_stayed = loop {
        let mut g = room.lock().await;
        let view = g.view().unwrap();
        if view.what_ifs.len() == 2 {
            break view;
        }
        let action = g.game.as_ref().unwrap().timeout_action().unwrap();
        match g.deciding() {
            Some(seat) => {
                assert!(view.what_ifs.is_empty(), "the round is still on");
                g.act(seat, view.action_count, action).unwrap();
            }
            None => {
                drop(g);
                common::step(&room).await;
            }
        }
    };
    // This table does not show odds.
    assert!(
        both_stayed
            .what_ifs
            .iter()
            .all(|w| w.steps[0].odds.is_none())
    );
    assert!(common::step(&room).await);
    let g = room.lock().await;
    let last = g.game.as_ref().unwrap().history().rounds.last().unwrap();
    assert!(matches!(last.events[1], Event::Reshuffled { cards: 94 }));
}
