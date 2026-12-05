//! HTTP + WebSocket server. Many rooms in one process, still no persistence: M0.

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::broadcast;

use crate::guard::{origin_allowed, same_secret, JoinLimiter};
use crate::protocol::{ClientMsg, MemberStatus, MemberView, RoomPolicy, ServerMsg, REACTIONS};
use crate::room::RoomSnapshot;
use crate::rooms::{normalise_code, HistoryEntry, JoinError, JoinIdentity, Registry, RoomHandle};

/// How far ahead of "now" a play/seek is scheduled, so clients can pre-buffer.
pub const LEAD_MS: i64 = 1_200;

#[derive(Clone)]
pub struct AppState {
    registry: Arc<Registry>,
    /// When set, `GET /api/rooms/{code}/history` requires this token. When unset the endpoint is
    /// disabled, because room history is privileged data.
    admin_token: Option<Arc<str>>,
    limiter: Arc<JoinLimiter>,
    /// Extra origins allowed to open a socket, beyond the page's own host.
    origins: Arc<[String]>,
    /// Behind Render/Fly the peer is the proxy; read the client IP from its header instead.
    trust_proxy: bool,
}

impl AppState {
    #[must_use]
    pub fn new() -> Self {
        Self::with_registry(Registry::new())
    }

    /// Used by tests that need small room limits.
    #[must_use]
    pub fn with_registry(registry: Registry) -> Self {
        Self {
            registry: Arc::new(registry),
            admin_token: None,
            limiter: Arc::new(JoinLimiter::default()),
            origins: Arc::from(Vec::new()),
            trust_proxy: false,
        }
    }

    /// Enables the admin history endpoint. `main` reads `COMMONWAVE_ADMIN_TOKEN`.
    #[must_use]
    pub fn with_admin_token(mut self, token: impl Into<String>) -> Self {
        self.admin_token = Some(Arc::from(token.into()));
        self
    }

    /// `COMMONWAVE_ALLOWED_ORIGINS`: origins that may open a socket besides the page's own.
    #[must_use]
    pub fn with_origins(mut self, origins: Vec<String>) -> Self {
        self.origins = Arc::from(origins);
        self
    }

    /// `COMMONWAVE_TRUST_PROXY=1`: take the client IP from `Fly-Client-IP` / `X-Forwarded-For`.
    #[must_use]
    pub fn with_trust_proxy(mut self, trust: bool) -> Self {
        self.trust_proxy = trust;
        self
    }

    /// Used by tests to exercise 429 without hundreds of sockets.
    #[must_use]
    pub fn with_limiter(mut self, limiter: JoinLimiter) -> Self {
        self.limiter = Arc::new(limiter);
        self
    }

    fn registry(&self) -> &Registry {
        &self.registry
    }

    fn admin_token(&self) -> Option<&str> {
        self.admin_token.as_deref()
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// Server epoch milliseconds. The single clock authority for every room.
#[must_use]
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/", get(index_root))
        // Shareable links look like /r/ABCD23 and serve the same single-page app.
        .route("/r/{code}", get(index))
        .route("/health", get(health))
        .route("/api/network", get(network))
        .route(
            "/api/rooms/{code}/history",
            get(room_history).delete(delete_history),
        )
        .route("/app.js", get(app_js))
        .route("/sync.js", get(sync_js))
        .route("/store.js", get(store_js))
        .route("/share.js", get(share_js))
        .route("/player.js", get(player_js))
        .route("/calibrate.js", get(calibrate_js))
        .route("/tabs.js", get(tabs_js))
        .route(
            "/extras.js",
            get(|| async { js(include_str!("../web/extras.js"), "no-cache") }),
        )
        .route(
            "/transfer.js",
            get(|| async { js(include_str!("../web/transfer.js"), "no-cache") }),
        )
        .route(
            "/embeds.js",
            get(|| async { js(include_str!("../web/embeds.js"), "no-cache") }),
        )
        .route(
            "/ui.js",
            get(|| async { js(include_str!("../web/ui.js"), "no-cache") }),
        )
        .route(
            "/sw.js",
            get(|| async { js(include_str!("../web/sw.js"), "no-cache") }),
        )
        .route(
            "/manifest.webmanifest",
            get(|| async {
                (
                    [("content-type", "application/manifest+json")],
                    include_str!("../web/manifest.webmanifest"),
                )
            }),
        )
        .route(
            "/icon.svg",
            get(|| async {
                (
                    [
                        ("content-type", "image/svg+xml"),
                        ("cache-control", "public, max-age=86400"),
                    ],
                    include_str!("../web/icon.svg"),
                )
            }),
        )
        .route("/vendor/qrcode.mjs", get(qrcode_js))
        .route("/ws", get(ws))
        .layer(middleware::map_response(security_headers))
        // gzip/br for the page and scripts (~205 kB → ~56 kB); WebSocket upgrades pass through.
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(state)
}

/// One policy for every response. There is no inline script, so `script-src 'self'` is strict;
/// inline styles remain until the stylesheet is extracted. `microphone` stays allowed because
/// `setSinkId` needs it to reveal output device labels.
async fn security_headers(mut response: Response) -> Response {
    const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; \
manifest-src 'self'; frame-src https://www.youtube-nocookie.com https://www.youtube.com https://w.soundcloud.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    let headers = response.headers_mut();
    for (name, value) in [
        ("content-security-policy", CSP),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        ("cross-origin-opener-policy", "same-origin"),
        (
            "permissions-policy",
            "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

/// Binds an ephemeral port and serves in the background; used by integration tests.
pub async fn spawn(state: AppState) -> io::Result<(SocketAddr, tokio::task::JoinHandle<()>)> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = listener.local_addr()?;
    let handle = tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app(state).into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });
    Ok((addr, handle))
}

/// What the socket asks for. `room` is required; identity is optional and defaults are fine.
#[derive(Debug, Deserialize)]
pub struct JoinQuery {
    pub room: String,
    pub device: Option<String>,
    pub name: Option<String>,
    /// `?anon=1` starts an anonymous session. Any truthy spelling works.
    pub anon: Option<String>,
}

/// Accepts `1`, `true`, `yes`, `on`; everything else (including absent) is false.
#[must_use]
pub fn is_truthy(raw: Option<&str>) -> bool {
    raw.map(str::trim).is_some_and(|value| {
        matches!(
            value.to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

async fn index(Path(_code): Path<String>) -> Html<&'static str> {
    Html(include_str!("../web/index.html"))
}

async fn index_root() -> Html<&'static str> {
    Html(include_str!("../web/index.html"))
}

async fn health() -> &'static str {
    "ok"
}

/// Local IPv4 addresses a phone on the same network can use. Loopback cannot be scanned from a
/// phone, which is the usual reason a shared QR code "does nothing".
async fn network() -> impl IntoResponse {
    let body = serde_json::json!({ "addresses": local_ipv4() });
    (
        [
            ("content-type", "application/json"),
            ("cache-control", "no-store"),
        ],
        body.to_string(),
    )
}

/// Privileged room history. Anonymous events are already redacted at write time: they have no
/// actor, no device id, no nickname and no detail, so this endpoint cannot reveal them even to
/// an administrator.
async fn room_history(
    Path(code): Path<String>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let handle = match admin_room(&state, &headers, &code) {
        Ok(handle) => handle,
        Err(response) => return response,
    };
    let history = handle.history();
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "room": handle.code(),
            "count": history.len(),
            "history": history,
        })),
    )
        .into_response()
}

/// Erases one room's history now. Without this call it goes when the room has been empty for
/// `EMPTY_ROOM_TTL`.
async fn delete_history(
    Path(code): Path<String>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    match admin_room(&state, &headers, &code) {
        Ok(handle) => (
            StatusCode::OK,
            Json(serde_json::json!({ "room": handle.code(), "deleted": handle.clear_history() })),
        )
            .into_response(),
        Err(response) => response,
    }
}

/// Shared gate for the admin routes: token first (constant-time), then the room.
#[allow(clippy::result_large_err)]
fn admin_room(
    state: &AppState,
    headers: &HeaderMap,
    code: &str,
) -> Result<Arc<RoomHandle>, Response> {
    let Some(expected) = state.admin_token() else {
        return Err((
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "admin_disabled",
                "message": "set COMMONWAVE_ADMIN_TOKEN to enable room history"
            })),
        )
            .into_response());
    };

    let bearer = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    let supplied = headers
        .get("x-admin-token")
        .and_then(|value| value.to_str().ok())
        .or(bearer);

    if !supplied.is_some_and(|token| same_secret(token, expected)) {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "unauthorized" })),
        )
            .into_response());
    }

    normalise_code(code)
        .and_then(|code| state.registry().find(&code))
        .ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "room_not_found" })),
            )
                .into_response()
        })
}

/// Asks the OS which local address it would use to reach the internet. No packet is sent:
/// `connect` on a UDP socket only selects a route, which is the standard trick for this.
#[must_use]
pub fn local_ipv4() -> Vec<String> {
    let mut addresses = Vec::new();
    if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("8.8.8.8:80").is_ok() {
            if let Ok(local) = socket.local_addr() {
                let ip = local.ip();
                if !ip.is_loopback() && !ip.is_unspecified() {
                    addresses.push(ip.to_string());
                }
            }
        }
    }
    addresses
}

async fn app_js() -> impl IntoResponse {
    js(include_str!("../web/app.js"), "no-cache")
}

async fn sync_js() -> impl IntoResponse {
    js(include_str!("../web/sync.js"), "no-cache")
}

async fn store_js() -> impl IntoResponse {
    js(include_str!("../web/store.js"), "no-cache")
}

async fn share_js() -> impl IntoResponse {
    js(include_str!("../web/share.js"), "no-cache")
}

async fn player_js() -> impl IntoResponse {
    js(include_str!("../web/player.js"), "no-cache")
}

async fn calibrate_js() -> impl IntoResponse {
    js(include_str!("../web/calibrate.js"), "no-cache")
}

async fn tabs_js() -> impl IntoResponse {
    js(include_str!("../web/tabs.js"), "no-cache")
}

async fn qrcode_js() -> impl IntoResponse {
    // Vendored and versionless: safe to cache for a year, and only fetched when a QR is shown.
    js(
        include_str!("../web/vendor/qrcode.mjs"),
        "public, max-age=31536000, immutable",
    )
}

fn js(source: &'static str, cache: &'static str) -> impl IntoResponse {
    (
        [
            ("content-type", "text/javascript; charset=utf-8"),
            ("cache-control", cache),
        ],
        source,
    )
}

async fn ws(
    upgrade: WebSocketUpgrade,
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<JoinQuery>,
) -> Response {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    if !origin_allowed(header("origin"), header("host"), &state.origins) {
        // Logged without the origin value or the peer: it is attacker-chosen text.
        eprintln!("ws: refused an upgrade from a foreign origin");
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    let ip = state
        .trust_proxy
        .then(|| {
            header("fly-client-ip")
                .or_else(|| header("x-forwarded-for").and_then(|v| v.split(',').next()))
                .and_then(|v| v.trim().parse().ok())
        })
        .flatten()
        .unwrap_or_else(|| peer.ip());
    if let Err(retry) = state.limiter.check(ip, Instant::now()) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [("retry-after", retry.to_string())],
            "too many joins, slow down",
        )
            .into_response();
    }
    upgrade
        .on_upgrade(move |socket| handle(socket, state, query))
        .into_response()
}

async fn handle(socket: WebSocket, state: AppState, query: JoinQuery) {
    let (mut sink, mut stream) = socket.split();

    let nickname = query.name.as_deref().unwrap_or("Listener");
    let anonymous = is_truthy(query.anon.as_deref());
    let join = match state.registry().join_with(
        &query.room,
        JoinIdentity {
            nickname,
            device_id: query.device.as_deref(),
            anonymous,
        },
    ) {
        Ok(join) => join,
        Err(error) => {
            reject(&mut sink, error).await;
            return;
        }
    };

    let handle = Arc::clone(&join.handle);
    let mut rx = handle.subscribe();
    record_member(&handle, "join", &join.member, None);

    let welcome = ServerMsg::Welcome {
        member_id: join.member.member_id.clone(),
        room: handle.code().to_owned(),
        server_time_ms: now_ms(),
        state: join.state.clone(),
        members: join.members.clone(),
        policy: handle.policy(),
    };
    let queue = ServerMsg::Queue {
        items: handle.queue(),
    };
    if !send_msg(&mut sink, &welcome).await || !send_msg(&mut sink, &queue).await {
        if let Some(member) = state.registry().take(&handle, join.key) {
            record_member(&handle, "leave", &member, None);
        }
        return;
    }
    broadcast_roster(&handle);
    let mut session = Session::default();
    let signal_me = format!("{}\"", join.member.member_id);

    loop {
        tokio::select! {
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Some(reply) = handle_client_text(text.as_str(), &handle, state.registry(), join.key, &mut session) {
                            if !send_msg(&mut sink, &reply).await {
                                break;
                            }
                        }
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(text) => {
                        // A host's kick removes the member; the socket notices on the next frame.
                        if handle.member(join.key).is_none() {
                            let _ = send_msg(&mut sink, &ServerMsg::Error { message: "removed by the host".to_owned() }).await;
                            let _ = sink.send(Message::Close(None)).await;
                            break;
                        }
                        // Signals are addressed: skip the ones for other members.
                        if text.starts_with(SIGNAL_PREFIX) && !text[SIGNAL_PREFIX.len()..].starts_with(&signal_me) {
                            continue;
                        }
                        if sink.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // A slow client missed frames: give it the current state, not a history.
                        let msg = ServerMsg::State { server_time_ms: now_ms(), state: handle.snapshot() };
                        if !send_msg(&mut sink, &msg).await {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    if let Some(member) = state.registry().take(&handle, join.key) {
        record_member(&handle, "leave", &member, None);
    }
    broadcast_roster(&handle);
    broadcast_queue(&handle);
}

/// Writes one history entry attributed to a member. Anonymous members are redacted by
/// `HistoryEntry::for_member`, which drops both actor and detail.
fn record_member(handle: &RoomHandle, kind: &str, member: &MemberView, detail: Option<String>) {
    handle.record(HistoryEntry::for_member(now_ms(), kind, member, detail));
}

fn record_action(handle: &RoomHandle, key: u64, kind: &str, detail: Option<String>) {
    if let Some(member) = handle.member(key) {
        record_member(handle, kind, &member, detail);
    }
}

/// Explains the refusal in the protocol's own shape, then closes the socket.
async fn reject(sink: &mut SplitSink<WebSocket, Message>, error: JoinError) {
    let message = ServerMsg::Error {
        message: error.message().to_owned(),
    };
    let _ = send_msg(sink, &message).await;
    let _ = sink.send(Message::Close(None)).await;
}

async fn send_msg(sink: &mut SplitSink<WebSocket, Message>, msg: &ServerMsg) -> bool {
    let text = serde_json::to_string(msg).expect("server messages are serializable");
    sink.send(Message::Text(text.into())).await.is_ok()
}

/// Shared queue and gapless hand-over. Listen-only is already enforced by the caller.
fn handle_queue_msg(msg: ClientMsg, handle: &RoomHandle, key: u64) -> Option<ServerMsg> {
    match msg {
        ClientMsg::QueueAdd {
            id,
            title,
            duration_ms,
        } => {
            let Some(track) = crate::room::Track::sanitized(&id, &title, duration_ms) else {
                return Some(ServerMsg::Error {
                    message: "that track id is not valid".to_owned(),
                });
            };
            if !handle.queue_add(track, key) {
                return Some(ServerMsg::Error {
                    message: "the room queue is full".to_owned(),
                });
            }
            broadcast_queue(handle);
            None
        }
        ClientMsg::QueueVote { id } => {
            if handle.queue_vote(&id, key) {
                broadcast_queue(handle);
            }
            None
        }
        ClientMsg::QueueRemove { id } => {
            if !handle.is_host(key) {
                return Some(ServerMsg::Error {
                    message: "only the host can remove queued tracks".to_owned(),
                });
            }
            if handle.queue_remove(&id) {
                broadcast_queue(handle);
            }
            None
        }
        ClientMsg::PlayNext {
            id,
            title,
            duration_ms,
            at_ms,
        } => {
            let Some(track) = crate::room::Track::sanitized(&id, &title, duration_ms) else {
                return Some(ServerMsg::Error {
                    message: "that track id is not valid".to_owned(),
                });
            };
            // Never in the past (clients could not schedule it) nor far ahead (a stuck room).
            let now = now_ms();
            let start = at_ms.clamp(now + 300, now + 15_000);
            let title = track.title.clone();
            if handle.queue_remove(&track.id) {
                broadcast_queue(handle);
            }
            publish_state(
                handle,
                handle.apply(|room| room.play_track_at(track, start)),
            );
            record_action(handle, key, "load_track", Some(title));
            None
        }
        _ => None,
    }
}

fn broadcast_queue(handle: &RoomHandle) {
    handle.publish(&ServerMsg::Queue {
        items: handle.queue(),
    });
}

fn broadcast_roster(handle: &RoomHandle) {
    handle.publish(&ServerMsg::Roster {
        server_time_ms: now_ms(),
        members: handle.members(),
        policy: handle.policy(),
    });
}

/// Per-socket throttles. Reactions and status reports are cheap but fan out to 100 sockets.
#[derive(Default)]
struct Session {
    last_react: Option<Instant>,
    last_status: Option<Instant>,
    /// Every message spends one: 40 at once, 8 a second after that. Stops a loop of votes,
    /// seeks or signals from fanning out to the whole room.
    budget: Option<crate::guard::Bucket>,
}

const MSG_BURST: f64 = 40.0;
const MSG_PER_SEC: f64 = 8.0;
const MAX_SIGNAL_BYTES: usize = 16_000;

/// True at most once per `gap_ms`; updates `last` when it lets one through.
fn throttle(last: &mut Option<Instant>, gap_ms: u64) -> bool {
    let now = Instant::now();
    if last.is_some_and(|at| now.saturating_duration_since(at).as_millis() < u128::from(gap_ms)) {
        return false;
    }
    *last = Some(now);
    true
}

const SIGNAL_PREFIX: &str = r#"{"type":"signal","to":""#;
const LISTEN_ONLY: &str = "listen-only room: only the host controls playback";

fn publish_state(handle: &RoomHandle, state: RoomSnapshot) {
    handle.publish(&ServerMsg::State {
        server_time_ms: now_ms(),
        state,
    });
}

fn handle_client_text(
    text: &str,
    handle: &RoomHandle,
    registry: &Registry,
    key: u64,
    session: &mut Session,
) -> Option<ServerMsg> {
    if session
        .budget
        .get_or_insert_with(|| crate::guard::Bucket::full(MSG_BURST))
        .take(Instant::now(), MSG_BURST, MSG_PER_SEC)
        .is_err()
    {
        return Some(ServerMsg::Error {
            message: "slow down: too many messages".to_owned(),
        });
    }
    let Ok(msg) = serde_json::from_str::<ClientMsg>(text) else {
        return Some(ServerMsg::Error {
            message: "invalid message".to_owned(),
        });
    };

    let controls_playback = matches!(
        msg,
        ClientMsg::LoadTrack { .. }
            | ClientMsg::Play
            | ClientMsg::Pause
            | ClientMsg::Seek { .. }
            | ClientMsg::PlayNext { .. }
            | ClientMsg::QueueRemove { .. }
    );
    if controls_playback && handle.policy().listen_only && !handle.is_host(key) {
        return Some(ServerMsg::Error {
            message: LISTEN_ONLY.to_owned(),
        });
    }

    match msg {
        ClientMsg::Hello { nickname } => {
            if let Some(updated) = registry.rename(handle, key, &nickname) {
                record_member(handle, "rename", &updated, Some(updated.nickname.clone()));
            }
            broadcast_roster(handle);
            None
        }
        ClientMsg::Ping { t0 } => {
            let t1 = now_ms() as f64;
            Some(ServerMsg::Pong { t0, t1, t2: t1 })
        }
        ClientMsg::LoadTrack {
            id,
            title,
            duration_ms,
        } => {
            if let Some(track) = crate::room::Track::sanitized(&id, &title, duration_ms) {
                let title = track.title.clone();
                if handle.queue_remove(&track.id) {
                    broadcast_queue(handle);
                }
                publish_state(handle, handle.apply(|room| room.set_track(track)));
                record_action(handle, key, "load_track", Some(title));
            } else {
                return Some(ServerMsg::Error {
                    message: "that track id is not valid".to_owned(),
                });
            }
            None
        }
        ClientMsg::Play => {
            publish_state(handle, handle.apply(|room| room.play(now_ms(), LEAD_MS)));
            record_action(handle, key, "play", None);
            None
        }
        ClientMsg::Pause => {
            publish_state(handle, handle.apply(|room| room.pause(now_ms())));
            record_action(handle, key, "pause", None);
            None
        }
        ClientMsg::Seek { position_ms } => {
            publish_state(
                handle,
                handle.apply(|room| room.seek(now_ms(), LEAD_MS, position_ms)),
            );
            record_action(
                handle,
                key,
                "seek",
                Some(format!("position_ms={position_ms}")),
            );
            None
        }
        other => handle_room_msg(other, handle, registry, key, session),
    }
}

/// Host controls, reactions and status reports: everything that is not the timeline.
fn handle_room_msg(
    msg: ClientMsg,
    handle: &RoomHandle,
    registry: &Registry,
    key: u64,
    session: &mut Session,
) -> Option<ServerMsg> {
    match msg {
        ClientMsg::React { emoji } => {
            if !REACTIONS.contains(&emoji.as_str()) {
                return Some(ServerMsg::Error {
                    message: "unknown reaction".to_owned(),
                });
            }
            if throttle(&mut session.last_react, 700) {
                if let Some(member) = handle.member(key) {
                    handle.publish(&ServerMsg::Reaction {
                        member_id: member.member_id,
                        emoji,
                    });
                }
            }
            None
        }
        ClientMsg::Status {
            drift_ms,
            has_track,
            output,
        } => {
            let output = match output.as_str() {
                "wired" | "bluetooth" | "speaker" | "custom" | "auto" => output,
                _ => "custom".to_owned(),
            };
            let status = MemberStatus {
                drift_ms: if drift_ms.is_finite() {
                    drift_ms.clamp(-10_000.0, 10_000.0).round() as i32
                } else {
                    0
                },
                has_track,
                output,
            };
            if throttle(&mut session.last_status, 2_000) && handle.set_status(key, status) {
                broadcast_roster(handle);
            }
            None
        }
        ClientMsg::Policy {
            locked,
            listen_only,
        } => {
            if !handle.is_host(key) {
                return Some(ServerMsg::Error {
                    message: "only the host can change room settings".to_owned(),
                });
            }
            handle.set_policy(RoomPolicy {
                locked,
                listen_only,
            });
            record_action(
                handle,
                key,
                "policy",
                Some(format!("locked={locked} listen_only={listen_only}")),
            );
            broadcast_roster(handle);
            None
        }
        msg @ (ClientMsg::QueueAdd { .. }
        | ClientMsg::QueueVote { .. }
        | ClientMsg::QueueRemove { .. }
        | ClientMsg::PlayNext { .. }) => handle_queue_msg(msg, handle, key),
        ClientMsg::Signal { to, data } => {
            if data.to_string().len() > MAX_SIGNAL_BYTES || handle.key_of(&to).is_none() {
                return Some(ServerMsg::Error {
                    message: "signal refused".to_owned(),
                });
            }
            let from = handle.member(key)?.member_id;
            handle.publish(&ServerMsg::Signal { to, from, data });
            None
        }
        ClientMsg::Kick { member_id } => {
            if !handle.is_host(key) {
                return Some(ServerMsg::Error {
                    message: "only the host can remove members".to_owned(),
                });
            }
            let target = handle.key_of(&member_id).filter(|target| *target != key);
            if let Some(removed) = target.and_then(|target| registry.take(handle, target)) {
                // The removed member is named only if they were identified; anonymity holds.
                record_action(
                    handle,
                    key,
                    "kick",
                    (!removed.anonymous).then(|| removed.nickname.clone()),
                );
                broadcast_roster(handle);
                broadcast_queue(handle);
            }
            None
        }
        _ => None,
    }
}
