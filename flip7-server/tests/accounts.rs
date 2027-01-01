//! Accounts, matchmaking, the ledger and the game history, against the fake
//! accounts service that comes with the client crate.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use common::{Client, local_ref, play_out, sensible, serve, state, step, until_turn_of};
use flip7_core::strategies::RandomStrategy;
use flip7_core::{
    InteractiveGame, RULES_REV, Seed, StandardRules, strategies::playable_strategies,
};
use flip7_server::accounts::{Accounts, CASUAL_POOL, RATED_POOL, VARIANT};
use flip7_server::lobby::Lobby;
use flip7_server::queue;
use flip7_server::room::SharedRoom;
use flip7_server::store::{LedgerMode, Store};
use flip7_server::{AppState, local_history, resume};
use game_accounts::auth::Player;
use game_accounts::client::unix_now;
use game_accounts::fake::FakeAccounts;
use game_accounts::protocol::{
    HistoryEnd, HistorySeatKind, MatchSource, RoomStart, Seat, SeatEnd, SeatResult, TimeControl,
};
use game_accounts::{
    AccessClaims, AccountKind, AccountsClient, AccountsEvent, BotProfile, EventEnvelope,
    OutcomeKind, Terminal,
};
use serde_json::{Value, json};
use uuid::Uuid;

const ISSUER: &str = "https://games.example.com";
const LONG: Duration = Duration::from_secs(600);

struct Env {
    dir: tempfile::TempDir,
    fake: Arc<FakeAccounts>,
    accounts: Arc<Accounts>,
}

impl Env {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // Both use one file, and the game's tables have to be there first.
        drop(Store::open_dir(dir.path()).unwrap());
        let url = format!("sqlite:{}?mode=rwc", dir.path().join("game.db").display());
        let store = game_accounts::Store::connect(&url).await.unwrap();
        let fake = Arc::new(FakeAccounts::default());
        let bot = |s: &str| BotProfile {
            strategy: s.to_string(),
            strategy_version: "1".into(),
            account_id: Uuid::new_v4(),
            name: format!("{s}Bot"),
        };
        fake.set_bots(["Banker", "Racer", "Random"].map(bot).to_vec());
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
        Self {
            dir,
            fake,
            accounts,
        }
    }

    fn lobby(&self) -> Lobby {
        Lobby::with_store(10, Arc::new(Store::open_dir(self.dir.path()).unwrap()))
            .with_accounts(Some(self.accounts.clone()))
    }

    fn claims(&self, name: &str) -> AccessClaims {
        let now = unix_now();
        AccessClaims {
            iss: ISSUER.into(),
            sub: Uuid::new_v4(),
            sid: Uuid::new_v4(),
            aud: "flip7".into(),
            kind: AccountKind::Full,
            name: name.into(),
            flag: None,
            iat: now,
            exp: now + 600,
            kv: 1,
        }
    }

    fn token(&self, name: &str) -> String {
        self.fake.issuer.issue(&self.claims(name))
    }

    fn player(&self, name: &str) -> Player {
        self.accounts.verify(&self.token(name)).unwrap()
    }

    async fn deliver(&self) {
        for _ in 0..50 {
            self.accounts.client.deliver_once(unix_now()).await.unwrap();
        }
    }

    /// Answers to matchmaking requests so far.
    fn acks(&self) -> Vec<Value> {
        self.fake
            .calls()
            .into_iter()
            .filter(|(m, p, _)| m == "POST" && p.starts_with("/internal/v1/room-requests/"))
            .map(|(_, _, body)| body.unwrap_or_default())
            .collect()
    }

    /// Everything the game has told accounts.
    fn told(&self) -> String {
        format!("{:?}", self.fake.calls())
    }
}

fn request(
    humans: &[Uuid],
    bots: &[Uuid],
    rated: bool,
    join_deadline: Option<i64>,
) -> AccountsEvent {
    let humans = humans.iter().map(|id| (*id, false));
    let seats = humans.chain(bots.iter().map(|id| (*id, true)));
    AccountsEvent::CreateRoom {
        request_id: Uuid::new_v4(),
        seats: seats
            .enumerate()
            .map(|(i, (account_id, bot))| Seat {
                seat: i as u16,
                account_id,
                bot,
            })
            .collect(),
        pool: if rated { RATED_POOL } else { CASUAL_POOL }.into(),
        rules_version: RULES_REV.to_string(),
        variant: VARIANT.into(),
        rated,
        time_control: TimeControl::Realtime { turn_secs: 60 },
        start: RoomStart::OnJoin,
        join_deadline,
    }
}

/// A matched room, through the same steps as in production. The players are only
/// marked as connected.
async fn matched(env: &Env, state: &AppState, players: usize, rated: bool) -> (SharedRoom, Uuid) {
    let ids: Vec<Uuid> = (0..players).map(|_| Uuid::new_v4()).collect();
    let before = env.acks().len();
    queue::handle_event(state, &env.accounts, request(&ids, &[], rated, None)).await;
    let code = env.acks()[before]["room_code"]
        .as_str()
        .unwrap()
        .to_string();
    let room = state.lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        for i in 0..players {
            let member = g.players[i].member.unwrap();
            g.connect(member).unwrap();
        }
    }
    queue::maybe_start(state, &room).await;
    for _ in 0..200 {
        if room.lock().await.game.is_some() {
            let id = local_ref(&room).await.parse().unwrap();
            return (room, id);
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the matched game did not start");
}

/// Everyone leaves.
async fn desert(room: &SharedRoom) {
    let mut g = room.lock().await;
    for i in 0..g.players.len() {
        if let Some(member) = g.players[i].member {
            let conn = g.connect(member).unwrap();
            g.disconnect(member, conn);
        }
    }
}

/// Alice with an account, and whoever else.
async fn hosted(env: &Env, lobby: &Lobby, anonymous: bool) -> (SharedRoom, Player, Uuid) {
    let alice = env.player("Alice");
    let (code, _) = lobby
        .create_room("ignored".into(), false, Some(&alice), None)
        .unwrap();
    if anonymous {
        lobby.join_room(&code, "Anon".into(), None).await.unwrap();
    }
    let room = lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        g.configure_slot(5, Some("Banker".into())).unwrap();
        g.start_game().unwrap();
    }
    let id = local_ref(&room).await.parse().unwrap();
    (room, alice, id)
}

#[test]
fn every_bot_is_in_the_manifest() {
    let manifest: Value = serde_json::from_str(include_str!("../../bots.json")).unwrap();
    assert_eq!(manifest["game"], "flip7");
    let bots = manifest["bots"].as_array().unwrap();
    let listed: Vec<&str> = bots
        .iter()
        .map(|b| b["strategy"].as_str().unwrap())
        .collect();
    let all = playable_strategies();
    let known: Vec<&str> = all.iter().map(|s| s.name()).collect();
    assert_eq!(listed, known);
    for bot in bots {
        let name = bot["name"].as_str().unwrap();
        assert!((3..=20).contains(&name.len()), "{name}");
        // Names are shared by all the games, so each game's bots have their own ending.
        let own = name.strip_suffix("-F7").expect(name);
        assert!(own.chars().all(|c| c.is_ascii_alphanumeric()), "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_rated_game_reports_its_result_and_never_its_seed() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let (room, id) = matched(&env, &state, 4, true).await;
    {
        let g = room.lock().await;
        assert_eq!(g.ledger, Some(LedgerMode::Rated));
        assert_eq!(g.turn_timer_secs, Some(60));
        assert!(!g.shows_odds() && !g.state().odds);
        assert!(g.view().unwrap().deck_counts.is_none());
    }
    let seed = room.lock().await.game.as_ref().unwrap().history().seed;
    let hex = serde_json::to_value(seed).unwrap();
    let hex = hex.as_str().unwrap();
    step(&room).await;
    env.deliver().await;
    assert!(env.told().contains(&id.to_string()));
    assert!(!env.told().contains(&hex[..16]));

    play_out(&room).await;
    env.deliver().await;
    let m = env.fake.match_state(id).expect("reported");
    assert_eq!((m.open.pool.as_str(), m.open.rated), (RATED_POOL, true));
    assert_eq!(m.open.source, MatchSource::Queue);
    assert_eq!(m.open.variant, "standard");
    let Some(Terminal::Result(result)) = m.terminal else {
        panic!("no result");
    };
    let totals = room
        .lock()
        .await
        .game
        .as_ref()
        .unwrap()
        .table()
        .totals
        .clone();
    for (seat, total) in totals.iter().enumerate() {
        let better = totals.iter().filter(|other| *other > total).count();
        let placed = result.placements.iter().find(|p| p.seat as usize == seat);
        assert_eq!(placed.unwrap().place as usize, better + 1);
    }
    let h = env.fake.history(id).unwrap();
    assert!(h.rated && h.replay.available);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn nobody_can_turn_on_the_odds_in_a_rated_room() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let claims = [env.claims("Ann"), env.claims("Bob")];
    let ids = claims.each_ref().map(|c| c.sub);
    queue::handle_event(&state, &env.accounts, request(&ids, &[], true, None)).await;
    let code = env.acks()[0]["room_code"].as_str().unwrap().to_string();
    let mut clients = Vec::new();
    for claims in &claims {
        let access = env.fake.issuer.issue(claims);
        clients.push(join_as(addr, &code, &access).await);
        let client = clients.last_mut().unwrap();
        for message in [
            json!({ "type": "SetOdds", "odds": true }),
            json!({ "type": "SetTurnTimer", "secs": null }),
            json!({ "type": "BecomeSpectator" }),
            json!({ "type": "Leave" }),
        ] {
            client.send(message).await;
            assert_eq!(client.until("Error").await["code"], "refused");
        }
    }
    let step = clients[0].until("Step").await;
    assert!(step["view"].get("deck_counts").is_none_or(Value::is_null));
    clients[0]
        .send(json!({ "type": "SetOdds", "odds": true }))
        .await;
    assert_eq!(clients[0].until("Error").await["code"], "refused");
    let room = state.lobby.get_room(&code).unwrap();
    // Not even if the wish got into the room some other way.
    let mut g = room.lock().await;
    g.restore_odds(true);
    assert!(!g.shows_odds() && g.view().unwrap().deck_counts.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_rated_game_survives_a_restart_and_a_lost_one_is_given_up() {
    let env = Env::new().await;
    let id = {
        let state = state(env.lobby());
        let (room, id) = matched(&env, &state, 3, true).await;
        for _ in 0..15 {
            assert!(step(&room).await);
        }
        id
    };
    let lobby = env.lobby();
    let restored = resume::restore_rooms(&lobby);
    {
        let g = restored[0].lock().await;
        assert_eq!(g.ledger, Some(LedgerMode::Rated));
        assert!(g.players.iter().all(|p| p.account.is_some()));
        assert!(!g.shows_odds());
    }
    let resumed = state(lobby);
    resume::recover_ledger(&resumed, &env.accounts).await;
    env.deliver().await;
    assert!(env.fake.match_state(id).unwrap().terminal.is_none());

    // A server that could not bring it back.
    let empty = state(env.lobby());
    resume::recover_ledger(&empty, &env.accounts).await;
    env.deliver().await;
    let terminal = env.fake.match_state(id).unwrap().terminal;
    assert!(matches!(terminal, Some(Terminal::Abandon { .. })));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn leaving_a_rated_game_forfeits_it_unless_accounts_is_down() {
    const GRACE: Duration = Duration::from_millis(300);
    let env = Env::new().await;
    let state = state(env.lobby());
    let (room, id) = matched(&env, &state, 4, true).await;
    until_turn_of(&room, 0).await;
    env.accounts.override_penalties_allowed(Some(false));
    {
        let mut g = room.lock().await;
        g.restart_wait();
        g.forfeit_grace = GRACE;
        let member = g.players[0].member.unwrap();
        let conn = g.connect(member).unwrap();
        g.disconnect(member, conn);
    }
    tokio::time::sleep(GRACE + Duration::from_millis(100)).await;
    {
        let mut g = room.lock().await;
        assert_eq!(g.forfeit_if_due(), Ok(None));
        assert_eq!(g.forfeit_pending(), None);
        assert_eq!(g.rated_disconnected_turn(), Some(0));
    }
    // The time starts over when accounts is back.
    env.accounts.override_penalties_allowed(Some(true));
    assert_eq!(room.lock().await.forfeit_if_due(), Ok(None));
    assert_eq!(room.lock().await.forfeit_pending(), Some(0));
    tokio::time::sleep(GRACE / 2).await;
    assert_eq!(room.lock().await.forfeit_if_due(), Ok(None));
    tokio::time::sleep(GRACE / 2 + Duration::from_millis(100)).await;
    {
        let mut g = room.lock().await;
        assert_eq!(g.forfeit_if_due(), Ok(Some(0)));
        assert_eq!(g.players[0].strategy(), Some("Accountant"));
        assert!(g.players[0].account.is_some(), "still their game");
        assert!(g.state().seats[0].forfeited);
        // Coming back does not undo it.
        let member = g.players[0].member.unwrap();
        g.connect(member).unwrap();
        let index = g.game.as_ref().unwrap().action_count();
        let action = g.game.as_ref().unwrap().timeout_action().unwrap();
        assert!(g.act(0, index, action).is_err());
    }
    env.deliver().await;
    let outcomes = env.fake.match_state(id).unwrap().outcomes;
    assert_eq!(outcomes.len(), 1);
    assert_eq!(
        (outcomes[0].seat, outcomes[0].kind.clone()),
        (0, OutcomeKind::Disconnect)
    );

    play_out(&room).await;
    env.deliver().await;
    let Some(Terminal::Result(result)) = env.fake.match_state(id).unwrap().terminal else {
        panic!("no result");
    };
    assert_eq!(
        result
            .placements
            .iter()
            .find(|p| p.seat == 0)
            .unwrap()
            .place,
        4
    );
    let h = env.fake.history(id).unwrap();
    assert_eq!(h.seats[0].kind, HistorySeatKind::Full);
    assert_eq!(
        (h.seats[0].end, h.seats[0].result),
        (SeatEnd::Forfeit, SeatResult::Loss)
    );
    assert!(
        h.seats[1..]
            .iter()
            .all(|s| s.end == SeatEnd::OpponentForfeit)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_deserted_rated_room_waits_for_accounts_to_come_back() {
    const GRACE: Duration = Duration::from_millis(300);
    let env = Env::new().await;
    let state = state(env.lobby());
    let (room, id) = matched(&env, &state, 2, true).await;
    desert(&room).await;
    env.accounts.override_penalties_allowed(Some(false));
    tokio::time::sleep(GRACE + Duration::from_millis(100)).await;
    state.lobby.sweep(LONG, GRACE);
    assert_eq!(state.lobby.rooms.len(), 1);
    env.accounts.override_penalties_allowed(Some(true));
    state.lobby.sweep(LONG, GRACE);
    assert_eq!(state.lobby.rooms.len(), 1, "everyone gets the full time");
    tokio::time::sleep(GRACE + Duration::from_millis(100)).await;
    state.lobby.sweep(LONG, GRACE);
    assert!(state.lobby.rooms.is_empty());
    env.deliver().await;
    let terminal = env.fake.match_state(id).unwrap().terminal;
    assert!(matches!(terminal, Some(Terminal::Abandon { .. })));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_hosted_game_with_a_bot_is_casual() {
    let env = Env::new().await;
    let lobby = env.lobby();
    let (room, alice, id) = hosted(&env, &lobby, false).await;
    assert_eq!(room.lock().await.ledger, Some(LedgerMode::Casual));
    assert_eq!(room.lock().await.players[0].name, "Alice");
    play_out(&room).await;
    env.deliver().await;
    let m = env.fake.match_state(id).unwrap();
    assert!(!m.open.rated);
    assert_eq!(m.open.pool, CASUAL_POOL);
    let h = env.fake.history(id).unwrap();
    assert_eq!(h.seats[0].account_id, Some(alice.id));
    assert_eq!(h.seats[1].bot.as_ref().unwrap().strategy, "Banker");
    assert_eq!(h.facets["mode"], "online");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_history_includes_people_without_an_account() {
    let env = Env::new().await;
    let lobby = env.lobby();
    let (room, _, id) = hosted(&env, &lobby, true).await;
    assert_eq!(room.lock().await.ledger, None);
    play_out(&room).await;
    env.deliver().await;
    assert!(env.fake.match_state(id).is_none());
    let h = env.fake.history(id).unwrap();
    assert_eq!(h.end, HistoryEnd::Completed);
    let kinds: Vec<_> = h.seats.iter().map(|s| s.kind).collect();
    use HistorySeatKind as K;
    assert_eq!(kinds, [K::Full, K::Anonymous, K::Bot]);
    let totals = room
        .lock()
        .await
        .game
        .as_ref()
        .unwrap()
        .table()
        .totals
        .clone();
    let best = f64::from(*totals.iter().max().unwrap());
    for (seat, total) in h.seats.iter().zip(totals) {
        assert_eq!(seat.score, Some(f64::from(total)));
        let won = seat.result != SeatResult::Loss;
        assert_eq!(won, seat.score == Some(best));
        assert!(seat.scores["best_round"] > 0.0 || total == 0);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_deserted_game_nobody_lost_and_guests_are_not_recorded() {
    let env = Env::new().await;
    let lobby = env.lobby();
    let (room, _, id) = hosted(&env, &lobby, false).await;
    // Alice has to have done something.
    until_turn_of(&room, 0).await;
    for _ in 0..4 {
        step(&room).await;
    }
    desert(&room).await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    lobby.sweep(LONG, Duration::from_millis(5));
    env.deliver().await;
    let h = env.fake.history(id).unwrap();
    assert_eq!(h.end, HistoryEnd::Abandoned);
    assert!(h.replay.available);
    assert!(h.seats.iter().all(|s| s.result == SeatResult::None));

    let mut guest = env.claims("Guest");
    guest.kind = AccountKind::Guest;
    let guest = env.accounts.verify(&env.fake.issuer.issue(&guest)).unwrap();
    for player in [Some(&guest), None] {
        let (code, _) = lobby.create_room("p".into(), false, player, None).unwrap();
        let room = lobby.get_room(&code).unwrap();
        {
            let mut g = room.lock().await;
            g.pace = common::NO_WAIT;
            g.configure_slot(1, Some("Racer".into())).unwrap();
            g.start_game().unwrap();
        }
        play_out(&room).await;
    }
    env.deliver().await;
    assert_eq!(env.fake.history_count(), 1);
}

async fn get(addr: SocketAddr, path: &str, access: Option<&str>) -> (u16, Value) {
    let mut request = reqwest::Client::new().get(format!("http://{addr}/api{path}"));
    if let Some(access) = access {
        request = request.bearer_auth(access);
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or_default())
}

async fn post_as(addr: SocketAddr, path: &str, access: &str, body: &Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .post(format!("http://{addr}/api{path}"))
        .bearer_auth(access)
        .json(body)
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or_default())
}

async fn join_as(addr: SocketAddr, code: &str, access: &str) -> Client {
    let body = json!({ "player_name": "ignored" });
    let (status, joined) = post_as(addr, &format!("/rooms/{code}/join"), access, &body).await;
    assert_eq!(status, 200);
    let token = joined["session_token"].as_str().unwrap();
    Client::connect_as(addr, code, token, Some(access)).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_seat_belongs_to_the_account_that_took_it() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let (_, meta) = get(addr, "/meta", None).await;
    assert_eq!(meta["accounts"]["public_url"], ISSUER);
    assert_eq!(meta["accounts"]["rated_pool"], RATED_POOL);
    assert_eq!(meta["accounts"]["variant"], "standard");
    assert_eq!(meta["accounts"]["rules_version"], RULES_REV.to_string());

    let alice = env.claims("Alice");
    let access = env.fake.issuer.issue(&alice);
    let mallory = env.token("Mallory");
    let body = json!({ "player_name": "spoofed" });
    assert_eq!(post_as(addr, "/rooms", "garbage", &body).await.0, 401);
    let (_, room) = post_as(addr, "/rooms", &access, &body).await;
    let code = room["room_code"].as_str().unwrap();
    let token = room["session_token"].as_str().unwrap();

    // Having the session token is not enough.
    for wrong in [mallory.as_str(), "garbage"] {
        let mut client = Client::introduce(addr, code, token, Some(wrong)).await;
        assert_eq!(client.until_closed().await, 1008);
    }
    let mut client = Client::connect_as(addr, code, token, Some(&access)).await;
    let state = client.until("RoomState").await;
    assert_eq!(state["state"]["seats"][0]["name"], "Alice");

    // Another device finds the room and gets the same seat.
    let (_, rooms) = get(addr, "/me/rooms", Some(&access)).await;
    assert_eq!(rooms[0]["room_code"], code);
    assert!(!rooms.to_string().contains(token));
    assert_eq!(get(addr, "/me/rooms", Some(&mallory)).await.1, json!([]));
    assert_eq!(get(addr, "/me/rooms", None).await.0, 401);
    let mut second = join_as(addr, code, &access).await;
    assert_eq!(second.token, token);
    assert_eq!(client.until_closed().await, 4409);

    let event = AccountsEvent::Revoked {
        sid: alice.sid,
        until: unix_now() + 600,
    };
    let envelope = EventEnvelope { seq: 2, event };
    env.accounts
        .client
        .apply_event(envelope, unix_now())
        .await
        .unwrap();
    assert_eq!(second.until_closed().await, 4401);
}

/// Losing touch with accounts is no reason to send anyone away.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn nobody_is_refused_while_accounts_cannot_be_reached() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let access = env.token("Alice");
    let body = json!({ "player_name": "Bob" });
    let (_, room) = post_as(addr, "/rooms", &access, &body).await;
    let code = room["room_code"].as_str().unwrap();
    let token = room["session_token"].as_str().unwrap();
    let mut before = Client::connect_as(addr, code, token, Some(&access)).await;
    let verifier = env.accounts.client.verifier();
    let join = format!("/rooms/{code}/join");
    let party = format!("/party/{}", Uuid::new_v4());

    let refused_for_now = async || {
        for path in ["/rooms", &join, &party, "/history/local"] {
            assert_eq!(post_as(addr, path, &access, &body).await.0, 503, "{path}");
        }
        assert_eq!(get(addr, "/me/rooms", Some(&access)).await.0, 503);
        let mut client = Client::introduce(addr, code, token, Some(&access)).await;
        assert_eq!(client.until_closed().await, 1013);
        // Those who play by name do not notice.
        assert_eq!(common::post(addr, "/rooms", body.clone()).await.0, 200);
    };
    verifier.require_snapshot().unwrap();
    refused_for_now().await;
    // Whoever was here already stays.
    before.send(json!({ "type": "Ping" })).await;
    before.until("Pong").await;

    let snapshot = |keys| EventEnvelope {
        seq: 2,
        event: AccountsEvent::Snapshot {
            revoked_sids: vec![],
            suspended_accounts: vec![],
            keys,
        },
    };
    // Back, but without the key of this token yet.
    let nothing = snapshot(Default::default());
    verifier.apply_event(&nothing, unix_now()).unwrap();
    refused_for_now().await;

    let all = snapshot(env.fake.issuer.jwks());
    verifier.apply_event(&all, unix_now()).unwrap();
    let mut client = Client::connect_as(addr, code, token, Some(&access)).await;
    client.until("RoomState").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_party_link_gives_an_account_its_seat_back_and_is_casual() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let link = format!("/party/{}", Uuid::new_v4());
    let body = json!({ "player_name": "ignored" });
    let (alice, bob) = (env.token("Alice"), env.token("Bob"));
    let (_, first) = post_as(addr, &link, &alice, &body).await;
    post_as(addr, &link, &bob, &body).await;
    let room = state.lobby.get_room(first["room_code"].as_str().unwrap());
    let room = room.unwrap();
    {
        let mut g = room.lock().await;
        assert_eq!(g.players[0].name, "Alice");
        g.start_game().unwrap();
        assert_eq!(g.ledger, Some(LedgerMode::Casual));
    }
    let (status, again) = post_as(addr, &link, &alice, &body).await;
    assert_eq!((status, &again["created"]), (200, &json!(false)));
    assert_eq!(again["session_token"], first["session_token"]);
    assert_eq!(post_as(addr, &link, "garbage", &body).await.0, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_party_needs_no_accounts_even_where_there_are_some() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let link = format!("/party/{}", Uuid::new_v4());
    let mut people = Vec::new();
    for name in ["Mom", "Dad"] {
        let (status, seat) = common::post(addr, &link, json!({ "player_name": name })).await;
        assert_eq!(status, 200, "{seat}");
        let code = seat["room_code"].as_str().unwrap();
        let token = seat["session_token"].as_str().unwrap();
        people.push(Client::connect(addr, code, token).await);
    }
    people[0].send(json!({ "type": "StartGame" })).await;
    let step = people[1].until("Step").await;
    assert_eq!(step["view"]["names"], json!(["Mom", "Dad"]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_name_is_enough_for_a_casual_table() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let named = |name: &str| json!({ "player_name": name });
    let (status, room) = common::post(addr, "/rooms", named("Ann")).await;
    assert_eq!(status, 200, "{room}");
    let code = room["room_code"].as_str().unwrap();
    let mut ann = Client::connect(addr, code, room["session_token"].as_str().unwrap()).await;
    let mut bob = Client::join(addr, code, "Bob").await;
    let mut carol = join_as(addr, code, &env.token("Carol")).await;
    let (status, watching) =
        common::post(addr, &format!("/rooms/{code}/spectate"), named("Eve")).await;
    assert_eq!(status, 200, "{watching}");

    ann.send(json!({ "type": "StartGame" })).await;
    let step = bob.until("Step").await;
    assert_eq!(step["view"]["names"], json!(["Ann", "Bob", "Carol"]));
    carol.until("Step").await;
    let g = state.lobby.get_room(code).unwrap();
    let g = g.lock().await;
    // Not everyone has an account, so accounts keeps no record of the match.
    assert_eq!(g.ledger, None);
    let known: Vec<bool> = g.players.iter().map(|p| p.account.is_some()).collect();
    assert_eq!(known[..3], [false, false, true]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_bad_sign_in_is_refused_and_does_not_become_a_name() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let body = json!({ "player_name": "Ann" });
    let (_, room) = common::post(addr, "/rooms", body.clone()).await;
    let code = room["room_code"].as_str().unwrap();
    let mut old = env.claims("Ann");
    old.iat -= 7200;
    old.exp -= 7200;
    let expired = format!("Bearer {}", env.fake.issuer.issue(&old));
    let good = env.token("Ann");
    let party = format!("/party/{}", Uuid::new_v4());
    let paths = [
        "/rooms",
        &format!("/rooms/{code}/join"),
        &format!("/rooms/{code}/spectate"),
        &party,
    ];
    for path in paths {
        for header in [
            &expired,
            "Bearer garbage",
            "Bearer ",
            "",
            "Basic QTpC",
            &good,
        ] {
            let response = reqwest::Client::new()
                .post(format!("http://{addr}/api{path}"))
                .header("Authorization", header)
                .json(&body)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status().as_u16(), 401, "{path} {header:?}");
        }
    }
    assert_eq!(state.lobby.rooms.len(), 1);
    let room = state.lobby.get_room(code).unwrap();
    let room = room.lock().await;
    assert!(room.spectators.is_empty() && !room.players[1].is_human());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn what_belongs_to_an_account_is_not_for_a_name() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let body = json!({ "player_name": "Alice" });

    // A seat that was matched, whoever says it is theirs.
    let alice = env.claims("Alice");
    let seats = [alice.sub, Uuid::new_v4()];
    queue::handle_event(&state, &env.accounts, request(&seats, &[], true, None)).await;
    let code = env.acks()[0]["room_code"].as_str().unwrap().to_string();
    let (status, why) = common::post(addr, &format!("/rooms/{code}/join"), body.clone()).await;
    let reserved = json!("This table is reserved for matched players");
    assert_eq!((status, why), (400, reserved));

    // A seat of an account: its session token alone does not open it, and its
    // name gets another seat.
    let access = env.fake.issuer.issue(&alice);
    let (_, room) = post_as(addr, "/rooms", &access, &body).await;
    let code = room["room_code"].as_str().unwrap();
    let token = room["session_token"].as_str().unwrap();
    let mut thief = Client::introduce(addr, code, token, None).await;
    thief.send(json!({ "type": "StartGame" })).await;
    assert_eq!(thief.until_closed().await, 1008);
    let (_, other) = common::post(addr, &format!("/rooms/{code}/join"), body.clone()).await;
    assert_ne!(other["session_token"], room["session_token"]);
    let mut owner = Client::connect_as(addr, code, token, Some(&access)).await;
    owner.until("RoomState").await;

    assert_eq!(get(addr, "/me/rooms", None).await.0, 401);
    let game = submission(Uuid::new_v4());
    assert_eq!(common::post(addr, "/history/local", game).await.0, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_table_says_who_may_watch_the_replay() {
    let env = Env::new().await;
    let state = state(env.lobby());
    for account in [true, false] {
        let alice = env.player("Alice");
        let lobby = &state.lobby;
        let created = lobby.create_room("Ann".into(), false, account.then_some(&alice), None);
        let code = created.unwrap().0;
        lobby.join_room(&code, "Bob".into(), None).await.unwrap();
        let room = lobby.get_room(&code).unwrap();
        {
            let mut g = room.lock().await;
            g.pace = common::NO_WAIT;
            g.start_game().unwrap();
            assert_eq!(g.state().replay_for, None);
        }
        play_out(&room).await;
        let g = room.lock().await;
        let owner = g.players[0].member.unwrap();
        assert!(g.state().last_replay_ref.is_some());
        assert_eq!(g.state().replay_for, account.then(|| vec![owner]));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn without_accounts_there_is_no_trace_of_them() {
    let addr = serve(state(Lobby::new(10))).await;
    let (_, meta) = get(addr, "/meta", None).await;
    assert!(meta.get("accounts").is_none());
    assert_eq!(meta["bots"].as_array().unwrap().len(), 10);
    assert_eq!(get(addr, "/me/rooms", None).await.0, 404);
    let body = json!({ "player_name": "Bob" });
    assert_eq!(post_as(addr, "/rooms", "whatever", &body).await.0, 200);
    let submitted = post_as(addr, "/history/local", "whatever", &json!({})).await;
    assert_eq!(submitted.0, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_matched_room_starts_once_everyone_is_there() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let claims = [env.claims("Alice"), env.claims("Bob")];
    let ids = claims.each_ref().map(|c| c.sub);
    let bot = env.accounts.bot_account("Racer").unwrap();
    let event = request(&ids, &[bot], false, None);
    queue::handle_event(&state, &env.accounts, event.clone()).await;
    // Delivered twice, it is still one room.
    queue::handle_event(&state, &env.accounts, event).await;
    let acks = env.acks();
    assert_eq!(acks[0]["state"], "created");
    assert_eq!(acks[0], acks[1]);
    assert_eq!(state.lobby.rooms.len(), 1);
    let code = acks[0]["room_code"].as_str().unwrap();

    let path = format!("/rooms/{code}/join");
    let body = json!({ "player_name": "m" });
    assert_eq!(
        post_as(addr, &path, &env.token("Mallory"), &body).await.0,
        400
    );
    let mut alice = join_as(addr, code, &env.fake.issuer.issue(&claims[0])).await;
    let room_state = alice.until("RoomState").await["state"].clone();
    assert_eq!(room_state["queue"], "waiting");
    assert_eq!(room_state["seats"][0]["name"], "Alice");
    alice.send(json!({ "type": "StartGame" })).await;
    assert_eq!(alice.until("Error").await["code"], "refused");
    let mut bob = join_as(addr, code, &env.fake.issuer.issue(&claims[1])).await;
    let step = alice.until("Step").await;
    assert_eq!(bob.until("Step").await, step);
    assert_eq!(step["view"]["names"], json!(["Alice", "Bob", "Mia"]));

    let room = state.lobby.get_room(code).unwrap();
    let id: Uuid = local_ref(&room).await.parse().unwrap();
    let m = env.fake.match_state(id).unwrap();
    assert_eq!(m.open.source, MatchSource::Queue);
    assert!(m.open.seats[2].bot && !m.open.rated);
    let index = step["view"]["action_count"].as_u64().unwrap();
    if let Some((seat, action)) = sensible(&step["view"])
        && seat < 2
    {
        let client = if seat == 0 { &mut alice } else { &mut bob };
        client.act(index, action).await;
    }
    alice.until("Step").await;
    let path = format!("{id}/turn");
    for _ in 0..100 {
        if env.fake.calls().iter().any(|(_, p, _)| p.ends_with(&path)) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("accounts never heard whose turn it is");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_match_that_does_not_come_together_closes_its_room() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let two = || [Uuid::new_v4(), Uuid::new_v4()];

    // Accounts says no at the last moment.
    queue::handle_event(&state, &env.accounts, request(&two(), &[], true, None)).await;
    let code = env.acks()[0]["room_code"].as_str().unwrap().to_string();
    let room = state.lobby.get_room(&code).unwrap();
    {
        let mut g = room.lock().await;
        for i in 0..2 {
            let member = g.players[i].member.unwrap();
            g.connect(member).unwrap();
        }
    }
    env.fake.fail_next(409);
    queue::maybe_start(&state, &room).await;
    for _ in 0..100 {
        if state.lobby.rooms.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(state.lobby.rooms.is_empty() && state.lobby.sessions.is_empty());

    // Someone cancels.
    let event = request(&two(), &[], true, None);
    let AccountsEvent::CreateRoom { request_id, .. } = event else {
        unreachable!()
    };
    queue::handle_event(&state, &env.accounts, event).await;
    assert_eq!(state.lobby.rooms.len(), 1);
    let cancel = AccountsEvent::CancelRoom { request_id };
    queue::handle_event(&state, &env.accounts, cancel).await;
    assert!(state.lobby.rooms.is_empty());

    // Not everyone turns up.
    let soon = Some(unix_now() + 1);
    queue::handle_event(&state, &env.accounts, request(&two(), &[], true, soon)).await;
    assert_eq!(state.lobby.rooms.len(), 1);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert!(state.lobby.rooms.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn matchmaking_requests_are_checked() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let bot = env.accounts.bot_account("Banker").unwrap();
    let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
    let nine: Vec<Uuid> = (0..9).map(|_| Uuid::new_v4()).collect();
    let mut other_rules = request(&[a, b], &[], true, None);
    if let AccountsEvent::CreateRoom { rules_version, .. } = &mut other_rules {
        *rules_version = "0".into();
    }
    let mut wrong_pool = request(&[a, b], &[], true, None);
    if let AccountsEvent::CreateRoom { rated, .. } = &mut wrong_pool {
        *rated = false;
    }
    let cases = [
        request(&[a, b], &[bot], true, None),
        request(&[a], &[], false, None),
        request(&[a, a], &[], false, None),
        request(&nine, &[], true, None),
        request(&[a], &[Uuid::new_v4()], false, None),
        request(&[a, b], &[], true, Some(unix_now() - 1)),
        other_rules,
        wrong_pool,
    ];
    let count = cases.len();
    for event in cases {
        queue::handle_event(&state, &env.accounts, event).await;
    }
    let acks = env.acks();
    assert_eq!(acks.len(), count);
    assert!(acks.iter().all(|a| a["state"] == "failed"), "{acks:?}");
    assert_eq!(acks[0]["reason"], "bot_present");
    assert!(state.lobby.rooms.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_replay_is_for_those_who_played() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let access = env.token("Alice");
    let alice = env.accounts.verify(&access).unwrap();
    let mut rooms = Vec::new();
    for player in [Some(&alice), None, None] {
        let created = state.lobby.create_room("Ann".into(), false, player, None);
        let room = state.lobby.get_room(&created.unwrap().0).unwrap();
        {
            let mut g = room.lock().await;
            g.pace = common::NO_WAIT;
            g.configure_slot(1, Some("Racer".into())).unwrap();
            g.start_game().unwrap();
        }
        rooms.push((format!("/replays/{}", local_ref(&room).await), room));
    }
    assert_eq!(get(addr, &rooms[0].0, Some(&access)).await.0, 404, "live");
    for (_, room) in &rooms {
        play_out(room).await;
    }
    let mallory = env.token("Mallory");
    for who in [None, Some(mallory.as_str()), Some("garbage")] {
        assert_eq!(get(addr, &rooms[0].0, who).await.0, 404);
    }
    let (status, bundle) = get(addr, &rooms[0].0, Some(&access)).await;
    for (index, expected) in [(0, Some("0")), (1, None)] {
        let response = reqwest::Client::new()
            .get(format!("http://{addr}/api{}", rooms[index].0))
            .bearer_auth(&access)
            .send()
            .await
            .unwrap();
        assert_eq!(
            response
                .headers()
                .get("x-flip7-seat")
                .and_then(|s| s.to_str().ok()),
            expected
        );
    }
    assert_eq!((status, &bundle["replay_format"]), (200, &json!(1)));
    assert!(!bundle.to_string().contains(&alice.id.to_string()));
    assert_eq!(get(addr, &rooms[1].0, None).await.0, 200);

    // Without knowing who played it is not shown to anyone.
    let db = rusqlite::Connection::open(env.dir.path().join("game.db")).unwrap();
    let id = |i: usize| rooms[i].0.strip_prefix("/replays/").unwrap().to_string();
    db.execute("DELETE FROM game_rooms WHERE local_ref = ?1", [id(1)])
        .unwrap();
    db.execute(
        "UPDATE game_rooms SET seats = 'not json' WHERE local_ref = ?1",
        [id(2)],
    )
    .unwrap();
    assert_eq!(get(addr, &rooms[1].0, None).await.0, 404);
    assert_eq!(get(addr, &rooms[2].0, None).await.0, 500);
}

fn time(secs: i64) -> String {
    chrono::DateTime::from_timestamp(secs, 0)
        .unwrap()
        .to_rfc3339()
}

/// A finished game from someone's browser.
fn submission(id: Uuid) -> Value {
    let names = ["Me", "Banker", "Racer"].map(String::from).to_vec();
    let mut game = InteractiveGame::new(Arc::new(StandardRules), names, Seed::Small(42)).unwrap();
    while !game.is_over() {
        let action = game.bot_action(&RandomStrategy).unwrap();
        game.apply_action(action).unwrap();
    }
    json!({
        "schema": 1,
        "client_game_id": id,
        "rules_rev": RULES_REV,
        "engine_build": "test",
        "started_at": time(unix_now() - 300),
        "ended_at": time(unix_now()),
        "human_seat": 0,
        "record": {
            "seed": 42,
            "seats": [{ "name": "Me" }, { "name": "Banker", "bot": "Banker" }, { "name": "Racer", "bot": "Racer" }],
            "actions": game.history().actions,
        }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_game_from_the_browser_is_checked_and_recorded() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let claims = env.claims("Alice");
    let access = env.fake.issuer.issue(&claims);
    let other = env.token("Mallory");
    let id = Uuid::new_v4();
    let body = submission(id);
    let submit =
        async |access: &str, body: &Value| post_as(addr, "/history/local", access, body).await;

    let (status, answer) = submit(&access, &body).await;
    assert_eq!(
        (status, &answer["status"]),
        (200, &json!("stored")),
        "{answer}"
    );
    let expected = local_history::local_ref(claims.sub, id);
    assert_eq!(answer["local_ref"], expected.to_string());
    assert_eq!(answer["replay_url"], format!("/replay/{expected}"));
    let again = submit(&access, &body).await;
    assert_eq!((again.0, &again.1["status"]), (200, &json!("duplicate")));
    let mut changed = body.clone();
    changed["engine_build"] = json!("other");
    assert_eq!(submit(&access, &changed).await.0, 409);
    assert_eq!(submit(&other, &body).await.0, 200, "their own game");

    env.deliver().await;
    let h = env.fake.history(expected).unwrap();
    assert_eq!(
        (h.end, h.rated, h.pool.as_str()),
        (HistoryEnd::Completed, false, CASUAL_POOL)
    );
    assert_eq!(h.facets["mode"], "local");
    assert_eq!(h.seats[0].account_id, Some(claims.sub));
    assert_eq!(h.seats[0].display_name.as_deref(), Some("Alice"));
    assert_eq!(h.seats[1].account_id, env.accounts.bot_account("Banker"));
    assert!((299..=310).contains(&h.duration_secs));
    let replay = format!("/replays/{expected}");
    assert_eq!(get(addr, &replay, Some(&access)).await.0, 200);
    assert_eq!(get(addr, &replay, Some(&other)).await.0, 404);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_made_up_game_from_the_browser_is_refused() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let access = env.token("Alice");
    let submit =
        async |access: &str, body: &Value| post_as(addr, "/history/local", access, body).await;
    assert_eq!(submit("garbage", &submission(Uuid::new_v4())).await.0, 401);
    let mut guest = env.claims("Guest");
    guest.kind = AccountKind::Guest;
    let guest = env.fake.issuer.issue(&guest);
    let ignored = submit(&guest, &submission(Uuid::new_v4())).await;
    assert_eq!(ignored, (200, json!({ "status": "ignored" })));

    type Change = fn(&mut Value);
    let changes: [(&str, Change); 8] = [
        ("unfinished", |b| {
            b["record"]["actions"].as_array_mut().unwrap().pop();
        }),
        ("another deck", |b| b["record"]["seed"] = json!(43)),
        ("a deck by hand", |b| {
            b["record"]["scripted"] = json!(["flip_three"])
        }),
        ("two people", |b| {
            b["record"]["seats"][1] = json!({ "name": "Bo" })
        }),
        ("wrong seat", |b| b["human_seat"] = json!(1)),
        ("unknown bot", |b| {
            b["record"]["seats"][1]["bot"] = json!("HAL")
        }),
        ("too many seats", |b| {
            let bot = b["record"]["seats"][1].clone();
            b["record"]["seats"] = json!(vec![bot; 9]);
        }),
        ("other rules", |b| b["rules_rev"] = json!(RULES_REV + 1)),
    ];
    for (what, change) in changes {
        let mut body = submission(Uuid::new_v4());
        change(&mut body);
        let (status, answer) = submit(&access, &body).await;
        assert_eq!(status, 422, "{what}: {answer}");
    }
    env.deliver().await;
    assert_eq!(env.fake.history_count(), 0);

    let bob = env.token("Bob");
    let junk = json!({ "schema": 1 });
    for _ in 0..local_history::RATE_LIMIT {
        assert_eq!(submit(&bob, &junk).await.0, 422);
    }
    assert_eq!(submit(&bob, &junk).await.0, 429);
}

/// Every move tells accounts whose turn it is, which is a transaction in the
/// same database. One worker has to manage both.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn matched_games_and_the_accounts_client_share_one_worker() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let all_started = Arc::new(AtomicBool::new(false));
    let mut games = Vec::new();
    for _ in 0..4 {
        let (room, id) = matched(&env, &state, 4, true).await;
        let all_started = all_started.clone();
        let play = async move {
            loop {
                let before = std::time::Instant::now();
                if !step(&room).await {
                    break;
                }
                // SQLite has no queue: without a rest after each move, the next
                // game would wait for seconds to start on a slow disk.
                if !all_started.load(Ordering::Relaxed) {
                    tokio::time::sleep(before.elapsed() * 4).await;
                }
            }
        };
        games.push((tokio::spawn(play), id));
    }
    all_started.store(true, Ordering::Relaxed);
    for (game, id) in games {
        // If they waited for each other, a move would fail after five seconds.
        game.await.unwrap();
        let status = state.lobby.store.status(&id.to_string()).unwrap();
        assert_eq!(status.as_deref(), Some("finished"));
    }
}

/// One HTTP answer: status, headers and raw text.
async fn ask(
    addr: SocketAddr,
    method: &str,
    path: &str,
    access: Option<&str>,
) -> (u16, reqwest::header::HeaderMap, String) {
    let url = format!("http://{addr}/api{path}");
    let mut request = reqwest::Client::new().request(method.parse().unwrap(), url);
    if let Some(access) = access {
        request = request.bearer_auth(access);
    }
    let response = request.send().await.unwrap();
    let (status, headers) = (response.status().as_u16(), response.headers().clone());
    (status, headers, response.text().await.unwrap())
}

/// The link after a share request, which must work.
async fn share(addr: SocketAddr, method: &str, game: Uuid, access: &str) -> Option<String> {
    let path = format!("/replays/{game}/share");
    let (status, headers, text) = ask(addr, method, &path, Some(access)).await;
    assert_eq!(status, 200, "{method}: {text}");
    assert_eq!(headers["cache-control"], "private, no-store");
    let body: Value = serde_json::from_str(&text).unwrap();
    body["url"].as_str().map(String::from)
}

async fn shares(addr: SocketAddr, access: &str) -> Value {
    let (status, headers, text) = ask(addr, "GET", "/shares", Some(access)).await;
    assert_eq!(
        (status, &headers["cache-control"]),
        (200, &"private, no-store".parse().unwrap())
    );
    serde_json::from_str::<Value>(&text).unwrap()["shares"].take()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn players_share_a_replay_with_links_of_their_own() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let lobby = &state.lobby;
    let (alice_token, stranger) = (env.token("Alice"), env.token("Mallory"));
    let alice = env.accounts.verify(&alice_token).unwrap();
    let mut claims = env.claims("Guest-Gwendolyn");
    claims.kind = AccountKind::Guest;
    let guest_token = env.fake.issuer.issue(&claims);
    let guest = env.accounts.verify(&guest_token).unwrap();

    let party = Uuid::new_v4();
    let (code, _) = lobby
        .party_room(party, "x".into(), Some(&alice), None, || true)
        .unwrap();
    lobby
        .join_room(&code, "x".into(), Some(&guest))
        .await
        .unwrap();
    lobby
        .join_room(&code, "Zebulon".into(), None)
        .await
        .unwrap();
    lobby
        .spectate_room(&code, "Wilhelmina".into(), None)
        .await
        .unwrap();
    let room = lobby.get_room(&code).unwrap();
    let (bot_name, sessions) = {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        g.configure_slot(5, Some("Banker".into())).unwrap();
        g.start_game().unwrap();
        let tokens = g.players.iter().filter_map(|p| p.session_token.as_ref());
        let sessions: Vec<String> = tokens.map(ToString::to_string).collect();
        (g.players[3].name.clone(), sessions)
    };
    assert_eq!(sessions.len(), 3);
    let game: Uuid = local_ref(&room).await.parse().unwrap();
    let (nameless, _) = common::start_game(lobby).await;
    let nameless_game: Uuid = local_ref(&nameless).await.parse().unwrap();

    let missing = ask(addr, "GET", "/replays/nothing", Some(&alice_token)).await;
    let refused = async |method: &str, game: Uuid, access: Option<&str>| {
        let path = format!("/replays/{game}/share");
        let (status, _, text) = ask(addr, method, &path, access).await;
        assert_eq!((status, &text), (404, &missing.2), "{method} {access:?}");
    };
    for method in ["GET", "POST", "DELETE"] {
        refused(method, game, Some(&alice_token)).await;
    }
    play_out(&room).await;
    play_out(&nameless).await;
    for method in ["GET", "POST", "DELETE"] {
        for access in [None, Some("garbage"), Some(stranger.as_str())] {
            refused(method, game, access).await;
        }
        refused(method, nameless_game, Some(&alice_token)).await;
        refused(method, Uuid::new_v4(), Some(&alice_token)).await;
    }

    assert_eq!(share(addr, "GET", game, &alice_token).await, None);
    assert_eq!(shares(addr, &alice_token).await, json!({}));
    let alices = share(addr, "POST", game, &alice_token).await.unwrap();
    for method in ["POST", "GET"] {
        let again = share(addr, method, game, &alice_token).await;
        assert_eq!(again.as_ref(), Some(&alices));
    }
    assert_eq!(share(addr, "GET", game, &guest_token).await, None);
    let guests = share(addr, "POST", game, &guest_token).await.unwrap();
    assert_ne!(guests, alices);
    let game_key = game.to_string();
    assert_eq!(
        shares(addr, &alice_token).await,
        json!({ &game_key: alices })
    );
    assert_eq!(
        shares(addr, &guest_token).await,
        json!({ &game_key: guests })
    );
    assert_eq!(shares(addr, &stranger).await, json!({}));
    for access in [None, Some("garbage")] {
        assert_eq!(ask(addr, "GET", "/shares", access).await.0, 401);
    }

    let everyone = ["Alice", "Guest-Gwendolyn", "Zebulon", "Wilhelmina"];
    for (link, seat, names) in [
        (&alices, 0, ["Alice", "Player 2", "Player 3", &bot_name]),
        (
            &guests,
            1,
            ["Player 1", "Guest-Gwendolyn", "Player 3", &bot_name],
        ),
    ] {
        let (status, headers, text) = ask(addr, "GET", link, None).await;
        assert_eq!(status, 200);
        for (name, value) in game_accounts::share::SHARED_HEADERS {
            assert_eq!(headers[name], value);
        }
        let body: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(body["shared_by"], seat);
        assert_eq!(body["history"]["names"], json!(names));
        for (i, name) in names.iter().enumerate() {
            assert_eq!(body["seats"][i]["name"], *name);
        }
        let keys =
            |value: &Value| -> Vec<String> { value.as_object().unwrap().keys().cloned().collect() };
        assert_eq!(
            keys(&body),
            [
                "game",
                "history",
                "mode",
                "odds",
                "replay_format",
                "seats",
                "shared_by",
                "state_hash",
                "turn_timer_secs"
            ]
        );
        assert_eq!(keys(&body["seats"][0]), ["name"]);
        assert_eq!(keys(&body["seats"][3]), ["bot", "name"]);

        let mut secrets = vec![code.clone(), alices.replace("/shared/", "")];
        for id in [game, party, alice.id, guest.id] {
            secrets.extend([id.to_string(), id.simple().to_string()]);
        }
        secrets.extend(sessions.clone());
        let bots = env.accounts.client.bots().await.unwrap();
        secrets.extend(bots.iter().map(|b| b.account_id.to_string()));
        let others = everyone.iter().filter(|name| **name != names[seat]);
        secrets.extend(others.map(ToString::to_string));
        for secret in secrets {
            assert!(!text.contains(&secret), "{secret} is in the public copy");
        }
    }

    // Stopping one leaves the other, and the old link never comes back.
    assert_eq!(share(addr, "DELETE", game, &alice_token).await, None);
    assert_eq!(share(addr, "GET", game, &alice_token).await, None);
    assert_eq!(shares(addr, &alice_token).await, json!({}));
    let status = async |link: &str| ask(addr, "GET", link, None).await.0;
    assert_eq!((status(&alices).await, status(&guests).await), (404, 200));
    let renewed = share(addr, "POST", game, &alice_token).await.unwrap();
    assert_ne!(renewed, alices);
    assert_eq!((status(&alices).await, status(&renewed).await), (404, 200));
    let (dead, headers, text) = ask(addr, "GET", &alices, None).await;
    let unknown = format!("/shared/{}", "0".repeat(40));
    let unknown = ask(addr, "GET", &unknown, None).await;
    assert_eq!((dead, text), (unknown.0, unknown.2));
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(status(&format!("/shared/{game}")).await, 404);

    // Losing touch with accounts changes nothing for those who watch.
    let verifier = env.accounts.client.verifier();
    verifier.require_snapshot().unwrap();
    assert_eq!((status(&renewed).await, status(&guests).await), (200, 200));
    for path in [&format!("/replays/{game}/share"), "/shares"] {
        assert_eq!(ask(addr, "GET", path, Some(&alice_token)).await.0, 503);
    }
    // Alice deleting her account does.
    let apply = |event| {
        let envelope = EventEnvelope { seq: 0, event };
        env.accounts.client.apply_event(envelope, unix_now())
    };
    let snapshot = AccountsEvent::Snapshot {
        revoked_sids: vec![],
        suspended_accounts: vec![],
        keys: env.fake.issuer.jwks(),
    };
    apply(snapshot).await.unwrap();
    let account_id = alice.id;
    apply(AccountsEvent::Suspended { account_id })
        .await
        .unwrap();
    assert_eq!((status(&renewed).await, status(&guests).await), (404, 200));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn an_unreadable_replay_is_not_shared_but_its_link_can_be_stopped() {
    let env = Env::new().await;
    let state = state(env.lobby());
    let addr = serve(state.clone()).await;
    let access = env.token("Alice");
    let alice = env.accounts.verify(&access).unwrap();
    let created = state
        .lobby
        .create_room("x".into(), false, Some(&alice), None);
    let room = state.lobby.get_room(&created.unwrap().0).unwrap();
    {
        let mut g = room.lock().await;
        g.pace = common::NO_WAIT;
        g.configure_slot(1, Some("Banker".into())).unwrap();
        g.start_game().unwrap();
    }
    play_out(&room).await;
    let game: Uuid = local_ref(&room).await.parse().unwrap();
    let link = share(addr, "POST", game, &access).await.unwrap();

    let db = rusqlite::Connection::open(env.dir.path().join("game.db")).unwrap();
    db.execute("UPDATE game_replays SET bundle = CAST('{}' AS BLOB)", [])
        .unwrap();
    let (status, headers, text) = ask(addr, "GET", &link, None).await;
    assert_eq!(
        (status, &headers["referrer-policy"]),
        (422, &"no-referrer".parse().unwrap())
    );
    assert!(text.contains("another version"));
    assert_eq!(share(addr, "GET", game, &access).await, Some(link));
    assert_eq!(share(addr, "DELETE", game, &access).await, None);
    for method in ["GET", "POST"] {
        let path = format!("/replays/{game}/share");
        assert_eq!(ask(addr, method, &path, Some(&access)).await.0, 404);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn sharing_is_limited_per_address_and_needs_accounts() {
    let dir = tempfile::tempdir().unwrap();
    let mut inner = flip7_server::AppStateInner::new(common::persistent_lobby(dir.path()));
    inner.behind_proxy = true;
    let addr = serve(Arc::new(inner)).await;
    let http = reqwest::Client::new();
    let from = async |method: &str, path: &str, ip: &str| {
        let url = format!("http://{addr}/api{path}");
        let request = http.request(method.parse().unwrap(), url);
        let response = request.header("x-real-ip", ip).send().await.unwrap();
        response.status().as_u16()
    };
    let shared = format!("/shared/{}", "0".repeat(40));
    let link = format!("/replays/{}/share", Uuid::new_v4());
    for _ in 0..flip7_server::limits::MAX_SHARED_VIEWS {
        assert_eq!(from("GET", &shared, "203.0.113.8").await, 404);
    }
    assert_eq!(from("GET", &shared, "203.0.113.8").await, 429);
    assert_eq!(from("GET", &shared, "203.0.113.9").await, 404);
    for i in 0..flip7_server::limits::MAX_SHARES {
        let method = ["POST", "DELETE"][i % 2];
        assert_eq!(from(method, &link, "203.0.113.8").await, 404);
    }
    assert_eq!(from("POST", &link, "203.0.113.8").await, 429);
    assert_eq!(from("GET", &link, "203.0.113.8").await, 404);
    assert_eq!(from("GET", "/shares", "203.0.113.8").await, 404);
}

/// Whoever sends a browser's game writes the names of its bots.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_game_from_the_browser_is_shared_without_the_names_typed_in_it() {
    let env = Env::new().await;
    let addr = serve(state(env.lobby())).await;
    let access = env.token("Computer 2");
    let id = Uuid::new_v4();
    let mut body = submission(id);
    body["engine_build"] = json!("Engine of Zebulon");
    body["record"]["seats"][0]["name"] = json!("Wilhelmina");
    body["record"]["seats"][1]["name"] = json!("Grandma Zebulon");
    body["record"]["seats"][2]["name"] = json!("Racer 2");
    let (status, answer) = post_as(addr, "/history/local", &access, &body).await;
    assert_eq!(status, 200, "{answer}");
    let game: Uuid = answer["local_ref"].as_str().unwrap().parse().unwrap();

    let link = share(addr, "POST", game, &access).await.unwrap();
    let (status, _, text) = ask(addr, "GET", &link, None).await;
    assert_eq!(status, 200);
    let copy: Value = serde_json::from_str(&text).unwrap();
    let names = ["Computer 2", "Computer 2 (1)", "Racer 2"];
    assert_eq!(copy["history"]["names"], json!(names));
    for (i, name) in names.iter().enumerate() {
        assert_eq!(copy["seats"][i]["name"], *name);
    }
    assert_eq!(copy["seats"][1]["bot"], "Banker");
    assert_eq!(copy["mode"], "local");
    for secret in [
        "Zebulon",
        "Wilhelmina",
        "Engine",
        &id.to_string(),
        &game.to_string(),
    ] {
        assert!(!text.contains(secret), "{secret}");
    }
}
