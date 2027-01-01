//! `flip7-server`: online tables over HTTP and WebSockets.
//!
//! `main.rs` only starts it, so that tests can run a server in their own
//! process.

pub mod accounts;
pub mod admin;
pub mod blocking;
pub mod compat;
pub mod history;
pub mod limits;
pub mod lobby;
pub mod local_history;
pub mod messages;
pub mod queue;
pub mod replay;
pub mod resume;
pub mod room;
pub mod session;
pub mod shared;
pub mod store;
pub mod ws;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, State, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use game_accounts::share::{ReplayShare, SHARED_HEADERS, ShareList, ShareState};
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;
use tower_http::set_header::SetResponseHeaderLayer;

use limits::{IpKey, IpLimits, RateLimiter};
use lobby::{Lobby, NoRoom};
use messages::{
    AccountsMeta, CreateRoomRequest, CreateRoomResponse, JoinRoomRequest, JoinRoomResponse,
    JoinedParty, MetaResponse, MyRoom, RoomInfoResponse,
};
use room::Refusal;

pub struct AppStateInner {
    pub lobby: Lobby,
    /// Turns `true` when the server is told to stop; open sockets then close
    /// with 1012.
    pub shutdown: tokio::sync::watch::Sender<bool>,
    /// Handed-in games per account.
    pub local_history_limit: RateLimiter<uuid::Uuid>,
    pub ip_limits: IpLimits,
    /// Every request comes through a proxy that sets `X-Real-IP`.
    pub behind_proxy: bool,
    /// Tests play faster than anyone could.
    pub messages_per_second: f64,
    sockets: Mutex<HashMap<IpKey, usize>>,
}

impl AppStateInner {
    pub fn new(lobby: Lobby) -> Self {
        Self {
            lobby,
            shutdown: tokio::sync::watch::channel(false).0,
            local_history_limit: RateLimiter::new(
                local_history::RATE_LIMIT,
                Duration::from_secs(local_history::RATE_WINDOW_SECS),
            ),
            ip_limits: IpLimits::default(),
            behind_proxy: false,
            messages_per_second: limits::MESSAGES_PER_SECOND,
            sockets: Mutex::new(HashMap::new()),
        }
    }

    pub fn behind_proxy(mut self, yes: bool) -> Self {
        self.behind_proxy = yes;
        self
    }
}

pub type AppState = Arc<AppStateInner>;

/// One open socket of an address, counted until it is dropped.
struct SocketPass(AppState, IpKey);

impl SocketPass {
    fn take(state: &AppState, ip: IpKey) -> Option<Self> {
        let mut sockets = state.sockets.lock().unwrap_or_else(|p| p.into_inner());
        let open = sockets.entry(ip).or_default();
        if *open >= limits::MAX_SOCKETS_PER_IP {
            return None;
        }
        *open += 1;
        Some(Self(state.clone(), ip))
    }
}

impl Drop for SocketPass {
    fn drop(&mut self) {
        let mut sockets = self.0.sockets.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(open) = sockets.get_mut(&self.1) {
            *open -= 1;
            if *open == 0 {
                sockets.remove(&self.1);
            }
        }
    }
}

type Failure = (StatusCode, String);

pub fn build_app(state: AppState, cors_origin: Option<HeaderValue>) -> Router {
    let api_routes: Router<AppState> = Router::new()
        .route("/rooms", post(create_room))
        .route("/rooms/{code}", get(room_info))
        .route("/rooms/{code}/join", post(join_room))
        .route("/rooms/{code}/spectate", post(spectate_room))
        .route("/rooms/{code}/ws", get(ws_upgrade))
        .route("/party/{party_id}", get(party_info).post(join_party))
        .route("/replays/{local_ref}", get(replay_bundle))
        .route(
            "/replays/{local_ref}/share",
            get(share_state).post(start_sharing).delete(stop_sharing),
        )
        .route("/shares", get(my_shares))
        .route("/shared/{token}", get(shared_replay))
        .route("/me/rooms", get(my_rooms))
        .route("/meta", get(meta))
        .layer(DefaultBodyLimit::max(limits::MAX_BODY))
        .route(
            "/history/local",
            post(submit_local_game).layer(DefaultBodyLimit::max(local_history::MAX_BODY_BYTES)),
        );

    let mut app = Router::new()
        .nest("/api", api_routes)
        .layer(CompressionLayer::new())
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));

    if let Some(origin) = cors_origin {
        let cors = CorsLayer::new()
            .allow_origin(origin)
            .allow_methods([Method::GET, Method::POST])
            .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION]);
        app = app.layer(cors);
    }

    app.with_state(state)
}

fn too_many() -> Failure {
    let message = "Too many requests. Please wait a little.";
    (StatusCode::TOO_MANY_REQUESTS, message.to_string())
}

fn no_room(why: NoRoom) -> Failure {
    match why {
        NoRoom::Updating => (StatusCode::SERVICE_UNAVAILABLE, "updating".to_string()),
        NoRoom::Full => (StatusCode::SERVICE_UNAVAILABLE, "full".to_string()),
        NoRoom::TooMany => too_many(),
    }
}

fn party_id(text: &str) -> Result<uuid::Uuid, Failure> {
    let invalid = |_| {
        let message = "This party link is not valid. Ask for a new one.";
        (StatusCode::BAD_REQUEST, message.to_string())
    };
    text.parse().map_err(invalid)
}

fn refused(refusal: Refusal) -> Failure {
    match refusal {
        Refusal::Paused => (StatusCode::SERVICE_UNAVAILABLE, "updating".to_string()),
        Refusal::Stale => (StatusCode::CONFLICT, "stale".to_string()),
        Refusal::No(why) => (StatusCode::BAD_REQUEST, why),
    }
}

/// The signed-in player from `Authorization: Bearer`, or `None` for someone who
/// plays by name and sends no such header. Anything else in it is a 401, so that
/// nobody loses their account without noticing, or a 503 when it cannot be checked
/// right now. Always `None` without accounts.
fn request_player(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Option<game_accounts::auth::Player>, Failure> {
    let Some(accounts) = &state.lobby.accounts else {
        return Ok(None);
    };
    let Some(header) = headers.get(header::AUTHORIZATION) else {
        return Ok(None);
    };
    let token = accounts::bearer(header.to_str().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "Not a valid sign-in".to_string()))?;
    accounts
        .verify(token)
        .map(Some)
        .map_err(|e| match accounts::unchecked(&e) {
            true => (StatusCode::SERVICE_UNAVAILABLE, "accounts".to_string()),
            false => (StatusCode::UNAUTHORIZED, e.to_string()),
        })
}

/// The same for what only an account can ask. 404 without accounts.
fn signed_in<'a>(
    state: &'a AppState,
    headers: &HeaderMap,
) -> Result<(&'a accounts::Accounts, game_accounts::auth::Player), Failure> {
    let disabled = (
        StatusCode::NOT_FOUND,
        "Accounts are not enabled".to_string(),
    );
    let accounts = state.lobby.accounts.as_deref().ok_or(disabled)?;
    let player = request_player(state, headers)?
        .ok_or((StatusCode::UNAUTHORIZED, "Sign in required".to_string()))?;
    Ok((accounts, player))
}

async fn create_room(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<CreateRoomRequest>,
) -> Result<Json<CreateRoomResponse>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.create.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let player = request_player(&state, &headers)?;
    let (room_code, token) = state
        .lobby
        .create_room(req.player_name, req.odds, player.as_ref(), Some(ip))
        .map_err(no_room)?;
    Ok(Json(CreateRoomResponse {
        room_code,
        session_token: token.to_string(),
    }))
}

async fn room_info(
    State(state): State<AppState>,
    Path(code): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<RoomInfoResponse>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.join.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let room = state
        .lobby
        .get_room(&code)
        .ok_or((StatusCode::NOT_FOUND, "Room not found".to_string()))?;
    let room = room.lock().await;
    let empty = |p: &&room::PlayerSlot| p.slot_type == messages::PlayerSlotType::Empty;
    Ok(Json(RoomInfoResponse {
        room_code: room.code.clone(),
        phase: room.phase.label().to_string(),
        players: room.players.len() - room.players.iter().filter(empty).count(),
        seats: room.players.len(),
    }))
}

async fn join_room(
    State(state): State<AppState>,
    Path(code): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<JoinRoomRequest>,
) -> Result<Json<JoinRoomResponse>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.join.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let player = request_player(&state, &headers)?;
    let token = state
        .lobby
        .join_room(&code, req.player_name, player.as_ref())
        .await
        .map_err(refused)?;
    Ok(Json(JoinRoomResponse {
        session_token: token.to_string(),
    }))
}

async fn spectate_room(
    State(state): State<AppState>,
    Path(code): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<JoinRoomRequest>,
) -> Result<Json<JoinRoomResponse>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.join.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let player = request_player(&state, &headers)?;
    let token = state
        .lobby
        .spectate_room(&code, req.player_name, player.as_ref())
        .await
        .map_err(refused)?;
    Ok(Json(JoinRoomResponse {
        session_token: token.to_string(),
    }))
}

/// Where a party is, so that a browser can tell whether it has a seat there.
async fn party_info(
    state: State<AppState>,
    Path(party): Path<String>,
    peer: ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<RoomInfoResponse>, Failure> {
    let room = state.lobby.parties.get(&party_id(&party)?);
    // No room has an empty code.
    let code = room.map(|code| code.clone()).unwrap_or_default();
    room_info(state, Path(code), peer, headers).await
}

/// Join the room of a party, or open it.
async fn join_party(
    State(state): State<AppState>,
    Path(party): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<JoinRoomRequest>,
) -> Result<Json<JoinedParty>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.join.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let party = party_id(&party)?;
    let player = request_player(&state, &headers)?;
    let name = req.player_name;
    let may_open = || state.ip_limits.create.allow(ip, Instant::now());
    let (room_code, opened) = state
        .lobby
        .party_room(party, name.clone(), player.as_ref(), Some(ip), may_open)
        .map_err(no_room)?;
    let created = opened.is_some();
    let token = match opened {
        Some(token) => token,
        None => state
            .lobby
            .join_room(&room_code, name, player.as_ref())
            .await
            .map_err(refused)?,
    };
    Ok(Json(JoinedParty {
        room_code,
        session_token: token.to_string(),
        created,
    }))
}

/// Opens for anyone: who they are comes in the first frame, and a close code
/// tells a browser more than a refused handshake would.
async fn ws_upgrade(
    State(state): State<AppState>,
    Path(code): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    let pass = SocketPass::take(&state, ip).ok_or_else(too_many)?;
    Ok(ws
        .max_message_size(limits::MAX_WS_MESSAGE)
        .max_frame_size(limits::MAX_WS_MESSAGE)
        .on_upgrade(move |socket| async move {
            ws::handle_socket(socket, state, code).await;
            drop(pass);
        }))
}

/// A game that is over, and what is known about who played it.
struct FinishedGame {
    bundle: Vec<u8>,
    seats: Vec<store::SeatRecord>,
    config: store::GameConfig,
}

fn no_replay() -> Failure {
    (StatusCode::NOT_FOUND, "Replay not found".to_string())
}

fn lookup_failed() -> Failure {
    let message = "Replay lookup failed".to_string();
    (StatusCode::INTERNAL_SERVER_ERROR, message)
}

/// 404 while a game is still being played, or if there never was one.
async fn finished_game(state: &AppState, local_ref: &str) -> Result<FinishedGame, Failure> {
    let store = state.lobby.store.clone();
    let lookup_ref = local_ref.to_string();
    let (bundle, seats) = tokio::task::spawn_blocking(move || {
        let Some(bundle) = store.replay_bundle(&lookup_ref)? else {
            return Ok::<_, rusqlite::Error>((None, None));
        };
        Ok((Some(bundle), store.game_seats(&lookup_ref)?))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| {
        tracing::error!(%local_ref, "replay seat lookup failed: {e}");
        lookup_failed()
    })?;
    let bundle = bundle.ok_or_else(no_replay)?;
    // Fail closed: without the seat record we can't tell who may view it.
    let Some((seats, config)) = seats else {
        tracing::warn!(%local_ref, "replay bundle without a game record; refusing");
        return Err(no_replay());
    };
    Ok(FinishedGame {
        bundle,
        seats,
        config,
    })
}

/// Who asks for a finished game. For someone who is not signed in, it does not
/// exist. The other answer is that this cannot be checked right now.
fn known_player(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<game_accounts::auth::Player, Failure> {
    match request_player(state, headers) {
        Err(e) if e.0 == StatusCode::SERVICE_UNAVAILABLE => Err(e),
        player => player.ok().flatten().ok_or_else(no_replay),
    }
}

/// The record of a finished game. When any of the players had an account, only
/// they may see it, and everyone else gets the 404 of a game that does not
/// exist. Otherwise knowing the reference is enough.
async fn replay_bundle(
    State(state): State<AppState>,
    Path(local_ref): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    let game = finished_game(&state, &local_ref).await?;
    let viewers = history::replay_viewers(&game.seats, &game.config);
    let mut response = Response::builder();
    if !viewers.is_empty() {
        let id = known_player(&state, &headers)?.id;
        if !viewers.contains(&id) {
            return Err(no_replay());
        }
        // Preserve the exact replay bytes and hash. Only the authenticated
        // participant gets their own seat; shared links never use this route.
        if let Some(seat) = game
            .seats
            .iter()
            .position(|s| s.account_id == Some(id) && s.kind == "Human" && !s.guest)
        {
            response = response.header("x-flip7-seat", seat);
        }
    }
    Ok(response
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::VARY, "Authorization")
        .body(axum::body::Body::from(game.bundle))
        .expect("static response parts"))
}

/// Someone who played in a finished game with an account, and may share it.
struct Participant {
    accounts: Arc<accounts::Accounts>,
    game: FinishedGame,
    local_ref: uuid::Uuid,
    account: uuid::Uuid,
}

/// Everyone else gets the 404 of a game that does not exist.
async fn participant(
    state: &AppState,
    local_ref: &str,
    headers: &HeaderMap,
) -> Result<Participant, Failure> {
    let accounts = state.lobby.accounts.clone().ok_or_else(no_replay)?;
    let player = known_player(state, headers)?;
    let id = local_ref.parse().map_err(|_| no_replay())?;
    let game = finished_game(state, local_ref).await?;
    if !history::replay_viewers(&game.seats, &game.config).contains(&player.id) {
        return Err(no_replay());
    }
    Ok(Participant {
        accounts,
        game,
        local_ref: id,
        account: player.id,
    })
}

type Private<T> = ([(header::HeaderName, &'static str); 1], Json<T>);

fn private<T>(body: T) -> Private<T> {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(body))
}

fn share_failed(e: game_accounts::RecordError) -> Failure {
    tracing::error!("replay link failed: {e}");
    lookup_failed()
}

/// The public copy, or `None` if this version cannot make one.
async fn public_copy(
    game: FinishedGame,
    sharer: uuid::Uuid,
) -> Result<Option<shared::PublicReplay>, Failure> {
    tokio::task::spawn_blocking(move || {
        shared::build(&game.bundle, &game.seats, &game.config, sharer)
    })
    .await
    .map_err(|_| lookup_failed())
}

async fn share_state(
    State(state): State<AppState>,
    Path(local_ref): Path<String>,
    headers: HeaderMap,
) -> Result<Private<ShareState>, Failure> {
    let p = participant(&state, &local_ref, &headers).await?;
    let store = p.accounts.client.store();
    let share = store.replay_share(p.local_ref, p.account).await;
    let share: Option<ReplayShare> = share.map_err(share_failed)?;
    // A link that is on can always be turned off.
    if share.is_none() && public_copy(p.game, p.account).await?.is_none() {
        return Err(no_replay());
    }
    Ok(private(share.into()))
}

async fn start_sharing(
    State(state): State<AppState>,
    Path(local_ref): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Private<ShareState>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.share.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let p = participant(&state, &local_ref, &headers).await?;
    if public_copy(p.game, p.account).await?.is_none() {
        return Err(no_replay());
    }
    let store = p.accounts.client.store();
    let now = game_accounts::client::unix_now();
    let share = store.share_replay(p.local_ref, p.account, now).await;
    Ok(private(Some(share.map_err(share_failed)?).into()))
}

async fn stop_sharing(
    State(state): State<AppState>,
    Path(local_ref): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Private<ShareState>, Failure> {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    if !state.ip_limits.share.allow(ip, Instant::now()) {
        return Err(too_many());
    }
    let p = participant(&state, &local_ref, &headers).await?;
    let store = p.accounts.client.store();
    let stopped = store.stop_sharing_replay(p.local_ref, p.account).await;
    stopped.map_err(share_failed)?;
    Ok(private(None.into()))
}

/// Every link the signed-in account has in this game. 404 without accounts.
async fn my_shares(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Private<ShareList>, Failure> {
    let (accounts, player) = signed_in(&state, &headers)?;
    let shares = accounts.client.store().replay_shares(player.id).await;
    Ok(private(shares.map_err(share_failed)?.into()))
}

/// A replay someone made public. The contract is `docs/replay-links.md` in
/// game-accounts.
async fn shared_replay(
    State(state): State<AppState>,
    Path(token): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let ip = limits::client(&headers, peer.ip(), state.behind_proxy);
    let mut response = if state.ip_limits.shared_view.allow(ip, Instant::now()) {
        find_shared(&state, &token).await.into_response()
    } else {
        too_many().into_response()
    };
    for (name, value) in SHARED_HEADERS {
        let value = HeaderValue::from_static(value);
        response.headers_mut().insert(name, value);
    }
    response
}

async fn find_shared(state: &AppState, token: &str) -> Result<Json<shared::PublicReplay>, Failure> {
    let stopped = || {
        let message = "This replay is not shared".to_string();
        (StatusCode::NOT_FOUND, message)
    };
    let accounts = state.lobby.accounts.as_ref().ok_or_else(stopped)?;
    let share = accounts.client.shared_replay(token).await;
    let share = share.map_err(share_failed)?.ok_or_else(stopped)?;
    let game = finished_game(state, &share.local_ref.to_string()).await;
    let game = game.map_err(|e| match e.0 {
        StatusCode::NOT_FOUND => stopped(),
        _ => e,
    })?;
    let copy = public_copy(game, share.account_id).await?;
    copy.map(Json).ok_or_else(|| {
        let message = "This replay was recorded by another version of the game".to_string();
        (StatusCode::UNPROCESSABLE_ENTITY, message)
    })
}

async fn meta(State(state): State<AppState>) -> Json<MetaResponse> {
    Json(MetaResponse {
        bots: room::bot_names(),
        accounts: state.lobby.accounts.as_ref().map(|a| AccountsMeta {
            public_url: a.public_url.clone(),
            rated_pool: accounts::RATED_POOL.to_string(),
            casual_pool: accounts::CASUAL_POOL.to_string(),
            variant: accounts::VARIANT.to_string(),
            rules_version: flip7_core::RULES_REV.to_string(),
        }),
    })
}

/// Rooms where the signed-in account has a seat, so that they can get back to
/// their game from any device. 404 without accounts.
async fn my_rooms(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<MyRoom>>, Failure> {
    let (_, player) = signed_in(&state, &headers)?;
    let mut mine = Vec::new();
    for room in state.lobby.all_rooms() {
        let room = room.lock().await;
        let theirs = |p: &room::PlayerSlot| p.account.is_some_and(|a| a.id == player.id);
        let Some(seat) = room.players.iter().position(theirs) else {
            continue;
        };
        let names = room.players.iter().map(|p| p.name.clone());
        mine.push(MyRoom {
            room_code: room.code.clone(),
            phase: room.phase.label().to_string(),
            names: names.filter(|name| !name.is_empty()).collect(),
            your_turn: room.deciding() == Some(seat),
        });
    }
    Ok(Json(mine))
}

/// `POST /api/history/local`: verify, store and report a finished
/// browser-played game (see `local_history`).
async fn submit_local_game(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    use local_history::{Rejection, StoreOutcome};
    use serde_json::json;
    let err = |code: StatusCode, e: &str| (code, Json(json!({ "error": e })));
    let Some(accounts) = state.lobby.accounts.clone() else {
        return Err(err(StatusCode::NOT_FOUND, "accounts_disabled"));
    };
    let token = accounts::bearer(
        headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok()),
    )
    .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    let player = accounts
        .verify(token)
        .map_err(|e| match accounts::unchecked(&e) {
            true => err(StatusCode::SERVICE_UNAVAILABLE, "accounts"),
            false => err(StatusCode::UNAUTHORIZED, "unauthorized"),
        })?;
    if player.guest {
        return Ok(Json(json!({ "status": "ignored" })));
    }
    let received = game_accounts::client::unix_now();
    if !state.local_history_limit.allow(player.id, Instant::now()) {
        return Err(err(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    }
    let invalid = || err(StatusCode::UNPROCESSABLE_ENTITY, "invalid_record");
    let sub: local_history::LocalSubmission =
        serde_json::from_slice(&body).map_err(|_| invalid())?;
    let local_ref = local_history::local_ref(player.id, sub.client_game_id);
    let sha = local_history::body_sha256(&body);
    let store = state.lobby.store.clone();
    let ok = |status: &str| {
        Json(json!({
            "status": status,
            "local_ref": local_ref,
            "replay_url": format!("/replay/{local_ref}"),
        }))
    };
    let conflict = || err(StatusCode::CONFLICT, "conflict");
    let internal = |e: String| {
        tracing::error!(%local_ref, "local game submission failed: {e}");
        err(StatusCode::INTERNAL_SERVER_ERROR, "internal")
    };
    let outcome = tokio::task::spawn_blocking(move || {
        match store.local_submission(&local_ref.to_string()) {
            Ok(Some(h)) if h == sha => return Ok(Ok(StoreOutcome::Duplicate)),
            Ok(Some(_)) => return Ok(Ok(StoreOutcome::Conflict)),
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
        let verified =
            match local_history::verify(&sub, &player, Some(&accounts), local_ref, received) {
                Ok(v) => v,
                Err(r) => return Ok(Err(r)),
            };
        local_history::store(&store, &verified, player.id, &sha)
            .map(Ok)
            .map_err(|e| {
                if store::is_paused_error(&e) {
                    "paused".to_string()
                } else {
                    e.to_string()
                }
            })
    })
    .await
    .map_err(|e| internal(e.to_string()))?;
    match outcome {
        Ok(Ok(StoreOutcome::Stored)) => Ok(ok("stored")),
        Ok(Ok(StoreOutcome::Duplicate)) => Ok(ok("duplicate")),
        Ok(Ok(StoreOutcome::Conflict)) => Err(conflict()),
        Ok(Err(Rejection::UnsupportedRules)) => {
            Err(err(StatusCode::UNPROCESSABLE_ENTITY, "unsupported_rules"))
        }
        Ok(Err(Rejection::InvalidRecord(why))) => {
            tracing::info!(%local_ref, "rejected local game: {why}");
            Err(invalid())
        }
        Err(e) if e == "paused" => Err(err(StatusCode::SERVICE_UNAVAILABLE, "updating")),
        Err(e) => Err(internal(e)),
    }
}
