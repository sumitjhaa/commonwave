//! Integration tests against a real server and real sockets on an ephemeral port.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::net::SocketAddr;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

use commonwave_m0::guard::JoinLimiter;
use commonwave_m0::rooms::Registry;
use commonwave_m0::server::{spawn, AppState};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Starts a server with default limits and returns its `/ws` base URL.
async fn start() -> String {
    start_with(AppState::new()).await
}

async fn start_with(state: AppState) -> String {
    format!("ws://{}/ws", start_addr(state).await)
}

async fn start_addr(state: AppState) -> SocketAddr {
    let (addr, handle) = spawn(state).await.expect("bind ephemeral port");
    drop(handle); // detached: the test runtime shuts the server down with the test
    addr
}

/// Minimal HTTP/1.1 GET so the admin-history route can be tested without another dependency.
async fn http_get(addr: SocketAddr, path: &str, token: Option<&str>) -> (String, String) {
    http(addr, "GET", path, token).await
}

async fn http(addr: SocketAddr, method: &str, path: &str, token: Option<&str>) -> (String, String) {
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    let auth = token
        .map(|value| format!("x-admin-token: {value}\r\n"))
        .unwrap_or_default();
    let request =
        format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\n{auth}Connection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.expect("write");
    let mut response = String::new();
    stream.read_to_string(&mut response).await.expect("read");
    let (head, body) = response.split_once("\r\n\r\n").unwrap_or((&response, ""));
    let status = head.lines().next().unwrap_or("").to_owned();
    (status, body.to_owned())
}

/// Connects and returns the socket plus its welcome frame.
async fn join(base: &str, room: &str, name: &str, device: &str) -> (Socket, Value) {
    let url = format!("{base}?room={room}&name={name}&device={device}");
    let (mut socket, _) = connect_async(url).await.expect("websocket handshake");
    let welcome = next_json(&mut socket).await;
    (socket, welcome)
}

async fn next_json(socket: &mut Socket) -> Value {
    let message = timeout(Duration::from_secs(2), socket.next())
        .await
        .expect("timed out waiting for a frame")
        .expect("socket closed early")
        .expect("websocket error");
    match message {
        Message::Text(text) => serde_json::from_str(&text).expect("server sent invalid json"),
        other => panic!("expected a text frame, got {other:?}"),
    }
}

/// Reads rosters until one has `size` members. Joins emit several rosters (each member's own
/// arrival, then everyone's view), so tests must not assume the first one is the interesting one.
async fn next_roster(socket: &mut Socket, size: usize) -> Value {
    for _ in 0..8 {
        let roster = next_matching(socket, "roster").await;
        if roster["members"].as_array().unwrap().len() == size {
            return roster;
        }
    }
    panic!("never saw a roster with {size} members");
}

async fn next_matching(socket: &mut Socket, wanted: &str) -> Value {
    for _ in 0..6 {
        let value = next_json(socket).await;
        if value["type"] == wanted {
            return value;
        }
    }
    panic!("never received a {wanted} frame");
}

async fn send(socket: &mut Socket, value: Value) {
    socket
        .send(Message::Text(value.to_string()))
        .await
        .expect("send frame");
}

async fn expect_silence(socket: &mut Socket) {
    if let Ok(Some(Ok(message))) = timeout(Duration::from_millis(300), socket.next()).await {
        panic!("expected no frame, got {message:?}");
    }
}

#[tokio::test]
async fn welcome_names_the_room_and_the_roster() {
    let base = start().await;
    let (_a, welcome) = join(&base, "wave23", "Sam", "dev-aaaa").await;

    assert_eq!(welcome["type"], "welcome");
    assert_eq!(
        welcome["room"], "WAVE23",
        "codes are normalised to upper case"
    );
    assert_eq!(welcome["members"].as_array().unwrap().len(), 1);
    assert_eq!(welcome["members"][0]["nickname"], "Sam");
    assert_eq!(welcome["members"][0]["device_id"], "dev-aaaa");
    assert_eq!(welcome["state"]["revision"], 0);
}

#[tokio::test]
async fn ping_returns_four_timestamps_for_the_estimator() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;

    send(&mut a, json!({ "type": "ping", "t0": 1000.0 })).await;
    let pong = next_matching(&mut a, "pong").await;

    assert!((pong["t0"].as_f64().unwrap() - 1000.0).abs() < f64::EPSILON);
    assert!(pong["t1"].as_f64().unwrap() > 0.0);
    assert_eq!(
        pong["t1"], pong["t2"],
        "the server does no processing between stamps"
    );
}

#[tokio::test]
async fn play_reaches_both_members_of_a_room() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let (mut b, _) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;

    // The second join broadcasts a roster to both sockets.
    let _ = next_matching(&mut a, "roster").await;
    let _ = next_matching(&mut b, "roster").await;

    send(&mut a, json!({ "type": "play" })).await;

    let state_a = next_matching(&mut a, "state").await;
    let state_b = next_matching(&mut b, "state").await;

    assert_eq!(state_a["state"]["revision"], 1);
    assert_eq!(state_b["state"]["revision"], 1);
    assert_eq!(state_a["state"]["playback"]["status"], "playing");
    assert_eq!(state_b["state"]["playback"], state_a["state"]["playback"]);
    let started_at = state_a["state"]["playback"]["started_at_ms"]
        .as_i64()
        .unwrap();
    let server_time = state_a["server_time_ms"].as_i64().unwrap();
    assert!(started_at > server_time, "start is scheduled ahead of now");
}

#[tokio::test]
async fn rooms_are_isolated_from_each_other() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let (mut other, other_welcome) = join(&base, "ELSE42", "Kim", "dev-cccc").await;

    assert_eq!(other_welcome["room"], "ELSE42");
    assert_eq!(other_welcome["members"].as_array().unwrap().len(), 1);
    let _ = next_matching(&mut other, "roster").await;

    send(&mut a, json!({ "type": "play" })).await;
    assert_eq!(next_matching(&mut a, "state").await["state"]["revision"], 1);

    expect_silence(&mut other).await;
}

#[tokio::test]
async fn leaving_updates_everyone_elses_roster() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let (mut b, _) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;

    let roster = next_roster(&mut a, 2).await;
    assert_eq!(roster["members"].as_array().unwrap().len(), 2);

    b.close(None).await.expect("close");
    drop(b);

    let after = next_roster(&mut a, 1).await;
    assert_eq!(after["members"][0]["nickname"], "Sam");
}

#[tokio::test]
async fn malformed_frame_gets_a_typed_error_and_keeps_the_socket_open() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let _ = next_matching(&mut a, "roster").await;

    a.send(Message::Text("not json".to_owned()))
        .await
        .expect("send junk");
    let error = next_matching(&mut a, "error").await;
    assert_eq!(error["message"], "invalid message");

    send(&mut a, json!({ "type": "ping", "t0": 1.0 })).await;
    let _ = next_matching(&mut a, "pong").await;
}

#[tokio::test]
async fn invalid_room_code_is_refused_with_an_error_frame() {
    let base = start().await;
    let (socket, first) = join(&base, "nope", "Sam", "dev-aaaa").await;

    assert_eq!(first["type"], "error");
    assert_eq!(first["message"], "that room code is not valid");
    drop(socket);
}

#[tokio::test]
async fn room_ceiling_is_reported_not_silently_dropped() {
    let base = start_with(AppState::with_registry(Registry::with_limits(1, 1))).await;
    let (_a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;

    let (_b, refused) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    assert_eq!(refused["type"], "error");
    assert_eq!(refused["message"], "this room is full (100 listeners)");

    let (_c, no_room) = join(&base, "ZTHER2", "Kim", "dev-cccc").await;
    assert_eq!(
        no_room["message"],
        "the server is at capacity, try again shortly"
    );
}

#[tokio::test]
async fn a_late_joiner_sees_the_paused_position() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let _ = next_matching(&mut a, "roster").await;

    send(&mut a, json!({ "type": "play" })).await;
    let _ = next_matching(&mut a, "state").await;
    tokio::time::sleep(Duration::from_millis(60)).await;
    send(&mut a, json!({ "type": "pause" })).await;
    let paused = next_matching(&mut a, "state").await;
    assert_eq!(paused["state"]["playback"]["status"], "paused");
    let position = paused["state"]["playback"]["position_ms"].as_i64().unwrap();

    let (_b, welcome) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    assert_eq!(welcome["state"]["revision"], 2);
    assert_eq!(welcome["state"]["playback"]["status"], "paused");
    assert_eq!(welcome["state"]["playback"]["position_ms"], position);
}

#[tokio::test]
async fn seek_from_a_second_member_moves_the_whole_room() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let (mut b, _) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    let _ = next_matching(&mut a, "roster").await;
    let _ = next_matching(&mut b, "roster").await;

    send(&mut b, json!({ "type": "seek", "position_ms": 30_000 })).await;

    let state_a = next_matching(&mut a, "state").await;
    let state_b = next_matching(&mut b, "state").await;
    assert_eq!(state_a["state"]["revision"], 1);
    assert_eq!(state_b["state"]["revision"], 1);
    assert_eq!(state_b["state"]["playback"]["position_ms"], 30_000);
    assert_eq!(state_b["state"]["playback"]["status"], "paused");
}

#[tokio::test]
async fn renaming_through_hello_is_visible_to_the_room() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let (mut b, _) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    let _ = next_matching(&mut a, "roster").await;
    let _ = next_matching(&mut b, "roster").await;

    send(&mut a, json!({ "type": "hello", "nickname": "Sam J" })).await;

    let roster = next_matching(&mut b, "roster").await;
    let names: Vec<&str> = roster["members"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["nickname"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Sam J", "Alex"]);
}

#[tokio::test]
async fn anonymous_join_hides_name_and_device_id() {
    let base = start().await;
    let url = format!("{base}?room=WAVE23&name=Sam&device=dev-aaaa&anon=1");
    let (mut socket, _) = connect_async(url).await.expect("websocket handshake");
    let welcome = next_json(&mut socket).await;

    assert_eq!(welcome["type"], "welcome");
    assert_eq!(welcome["members"][0]["nickname"], "Anonymous");
    assert_eq!(welcome["members"][0]["device_id"], "");
    assert_eq!(welcome["members"][0]["anonymous"], true);
}

#[tokio::test]
async fn admin_history_redacts_anonymous_members_and_requires_a_token() {
    let addr = start_addr(AppState::new().with_admin_token("secret")).await;
    let base = format!("ws://{addr}/ws");

    let (mut anon, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    // A second anonymous socket is the one under test.
    let anon_url = format!("{base}?room=WAVE23&name=Sam&device=dev-bbbb&anon=1");
    let (mut hidden, _) = connect_async(anon_url).await.expect("handshake");
    let _ = next_json(&mut hidden).await;
    let _ = next_matching(&mut hidden, "roster").await;

    send(&mut hidden, json!({ "type": "play" })).await;
    let _ = next_matching(&mut hidden, "state").await;
    send(&mut anon, json!({ "type": "ping", "t0": 1.0 })).await;
    let _ = next_matching(&mut anon, "pong").await;

    let (status, body) = http_get(addr, "/api/rooms/WAVE23/history", Some("secret")).await;
    assert!(status.starts_with("HTTP/1.1 200"), "{status}");
    let parsed: Value = serde_json::from_str(&body).expect("history json");
    let history = parsed["history"].as_array().expect("history array");
    assert!(history.iter().any(|entry| entry["kind"] == "join"));
    let anonymous: Vec<&Value> = history
        .iter()
        .filter(|entry| entry["anonymous"] == true)
        .collect();
    assert!(!anonymous.is_empty(), "anonymous join should be recorded");
    for entry in anonymous {
        assert!(entry["actor"].is_null(), "anonymous actor leaked: {entry}");
        assert!(
            entry["detail"].is_null(),
            "anonymous detail leaked: {entry}"
        );
    }
    assert!(!body.contains("dev-bbbb"), "device id leaked into history");

    let (unauthorised, _) = http_get(addr, "/api/rooms/WAVE23/history", None).await;
    assert!(unauthorised.starts_with("HTTP/1.1 401"), "{unauthorised}");

    let disabled = start_addr(AppState::new()).await;
    let (forbidden, _) = http_get(disabled, "/api/rooms/WAVE23/history", Some("secret")).await;
    assert!(forbidden.starts_with("HTTP/1.1 403"), "{forbidden}");
}

/// The client is a handful of ES modules with no bundler, so a missing route is a blank page.
/// This guards every module the page imports.
#[tokio::test]
async fn every_client_module_is_served() {
    let addr = start_addr(AppState::new()).await;
    for path in [
        "/",
        "/r/ABCD23",
        "/app.js",
        "/sync.js",
        "/store.js",
        "/share.js",
        "/player.js",
        "/calibrate.js",
        "/tabs.js",
        "/extras.js",
        "/transfer.js",
        "/embeds.js",
        "/ui.js",
        "/sw.js",
        "/manifest.webmanifest",
        "/icon.svg",
        "/vendor/qrcode.mjs",
    ] {
        let mut stream = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let request =
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.expect("write");
        let mut response = String::new();
        stream.read_to_string(&mut response).await.expect("read");
        assert!(
            response.starts_with("HTTP/1.1 200"),
            "{path} did not serve: {:?}",
            response.lines().next()
        );
    }
}

#[tokio::test]
async fn foreign_origin_is_refused_and_same_origin_is_allowed() {
    let addr = start_addr(AppState::new()).await;
    let url = format!("ws://{addr}/ws?room=WAVE23");
    let mut evil = url.as_str().into_client_request().unwrap();
    evil.headers_mut()
        .insert("origin", "https://evil.example".parse().unwrap());
    assert!(
        connect_async(evil).await.is_err(),
        "foreign origin must fail"
    );

    let mut same = url.as_str().into_client_request().unwrap();
    same.headers_mut()
        .insert("origin", format!("http://{addr}").parse().unwrap());
    assert!(connect_async(same).await.is_ok());
}

#[tokio::test]
async fn joins_past_the_budget_get_429_with_retry_after() {
    let addr =
        start_addr(AppState::new().with_limiter(JoinLimiter::new(2, 0.01, 100, 100.0))).await;
    let base = format!("ws://{addr}/ws");
    let _a = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    let _b = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    match connect_async(format!("{base}?room=WAVE23")).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            assert_eq!(response.status(), 429);
            assert!(response.headers().contains_key("retry-after"));
        }
        other => panic!("expected 429, got {other:?}"),
    }
}

#[tokio::test]
async fn responses_carry_security_headers() {
    let addr = start_addr(AppState::new()).await;
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream
        .write_all(b"GET /health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    let lower = response.to_ascii_lowercase();
    assert!(lower.contains("content-security-policy: default-src 'self'"));
    assert!(lower.contains("x-content-type-options: nosniff"));
    assert!(lower.contains("referrer-policy: no-referrer"));
}

#[tokio::test]
async fn host_controls_listen_only_lock_and_kick() {
    let base = start().await;
    let (mut host, welcome) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    assert_eq!(welcome["members"][0]["host"], true);
    let (mut guest, guest_welcome) = join(&base, "WAVE23", "Alex", "dev-bbbb").await;
    let guest_id = guest_welcome["member_id"].as_str().unwrap().to_owned();
    next_roster(&mut host, 2).await;

    // A guest cannot change policy.
    send(
        &mut guest,
        json!({ "type": "policy", "locked": true, "listen_only": true }),
    )
    .await;
    let refused = next_matching(&mut guest, "error").await;
    assert!(refused["message"].as_str().unwrap().contains("host"));

    send(
        &mut host,
        json!({ "type": "policy", "locked": true, "listen_only": true }),
    )
    .await;
    let roster = next_matching(&mut guest, "roster").await;
    assert_eq!(roster["policy"]["listen_only"], true);

    send(&mut guest, json!({ "type": "play" })).await;
    let blocked = next_matching(&mut guest, "error").await;
    assert!(blocked["message"].as_str().unwrap().contains("listen-only"));

    // Locked: a third device is refused.
    let (_late, refused) = join(&base, "WAVE23", "Kim", "dev-cccc").await;
    assert_eq!(refused["type"], "error");
    assert!(refused["message"].as_str().unwrap().contains("locked"));

    send(&mut host, json!({ "type": "kick", "member_id": guest_id })).await;
    let removed = next_matching(&mut guest, "error").await;
    assert_eq!(removed["message"], "removed by the host");
    let roster = next_roster(&mut host, 1).await;
    assert_eq!(roster["members"][0]["nickname"], "Sam");
}

#[tokio::test]
async fn reactions_are_relayed_but_never_recorded() {
    let addr = start_addr(AppState::new().with_admin_token("secret")).await;
    let base = format!("ws://{addr}/ws");
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    send(&mut a, json!({ "type": "react", "emoji": "fire" })).await;
    let reaction = next_matching(&mut a, "reaction").await;
    assert_eq!(reaction["emoji"], "fire");
    send(&mut a, json!({ "type": "react", "emoji": "<script>" })).await;
    assert_eq!(
        next_matching(&mut a, "error").await["message"],
        "unknown reaction"
    );

    let (_, body) = http_get(addr, "/api/rooms/WAVE23/history", Some("secret")).await;
    assert!(!body.contains("react"), "reactions are ephemeral: {body}");

    let (status, body) = http(addr, "DELETE", "/api/rooms/WAVE23/history", Some("secret")).await;
    assert!(status.contains("200"), "{status}");
    assert!(body.contains(r#""deleted":1"#), "{body}");
    let (status, _) = http(addr, "DELETE", "/api/rooms/WAVE23/history", Some("wrong")).await;
    assert!(status.contains("401"), "{status}");
    let (_, body) = http_get(addr, "/api/rooms/WAVE23/history", Some("secret")).await;
    assert!(body.contains(r#""count":0"#), "{body}");
}

#[tokio::test]
async fn status_reports_reach_the_roster() {
    let base = start().await;
    let (mut a, _) = join(&base, "WAVE23", "Sam", "dev-aaaa").await;
    send(
        &mut a,
        json!({ "type": "status", "drift_ms": 31.6, "has_track": false, "output": "bluetooth" }),
    )
    .await;
    let roster = next_matching(&mut a, "roster").await;
    let roster = if roster["members"][0]["status"].is_null() {
        next_matching(&mut a, "roster").await
    } else {
        roster
    };
    assert_eq!(roster["members"][0]["status"]["drift_ms"], 32);
    assert_eq!(roster["members"][0]["status"]["has_track"], false);
    assert_eq!(roster["members"][0]["status"]["output"], "bluetooth");
}

#[tokio::test]
async fn shared_queue_counts_votes_and_play_next_starts_on_time() {
    let base = start().await;
    let (mut a, _) = join(&base, "QUEU23", "Sam", "dev-aaaa").await;
    let (mut b, _) = join(&base, "QUEU23", "Kim", "dev-bbbb").await;
    let track =
        |id: &str| json!({ "type": "queue_add", "id": id, "title": id, "duration_ms": 1000 });
    send(&mut a, track("aaaa1111")).await;
    send(&mut b, track("bbbb2222")).await;
    // Sockets race each other: vote only once the suggestion is visible.
    while next_matching(&mut a, "queue").await["items"]
        .as_array()
        .is_none_or(|items| items.len() < 2)
    {}
    send(&mut a, json!({ "type": "queue_vote", "id": "bbbb2222" })).await;
    let mut queue = next_matching(&mut b, "queue").await;
    while queue["items"][0]["votes"] != 2 {
        queue = next_matching(&mut b, "queue").await;
    }
    assert_eq!(queue["items"][0]["id"], "bbbb2222");
    assert!(
        queue["items"][0].get("voters").is_none(),
        "voters stay private"
    );

    send(&mut b, json!({ "type": "queue_remove", "id": "aaaa1111" })).await;
    assert_eq!(
        next_matching(&mut b, "error").await["message"],
        "only the host can remove queued tracks"
    );

    let at = commonwave_m0::server::now_ms() + 3_000;
    send(
        &mut a,
        json!({ "type": "play_next", "id": "bbbb2222", "title": "B", "duration_ms": 1000, "at_ms": at }),
    )
    .await;
    let state = next_matching(&mut b, "state").await;
    assert_eq!(state["state"]["playback"]["started_at_ms"], at);
    assert_eq!(state["state"]["track"]["id"], "bbbb2222");
    // Older queue frames (the vote) may still be in flight; wait for the one without it.
    let mut queue = next_matching(&mut a, "queue").await;
    while queue.to_string().contains("bbbb2222") {
        queue = next_matching(&mut a, "queue").await;
    }
    assert_eq!(queue["items"][0]["id"], "aaaa1111");
}

#[tokio::test]
async fn pages_are_compressed_when_the_browser_asks() {
    let addr = start_addr(AppState::new()).await;
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    stream
        .write_all(b"GET /app.js HTTP/1.1\r\nHost: localhost\r\nAccept-Encoding: gzip\r\nConnection: close\r\n\r\n")
        .await
        .expect("write");
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.expect("read");
    let head = String::from_utf8_lossy(&raw[..raw.len().min(1_500)]).to_lowercase();
    assert!(head.contains("content-encoding: gzip"), "{head}");
    assert!(
        raw.len() < 60_000,
        "gzip shrinks app.js: {} bytes",
        raw.len()
    );
}

#[tokio::test]
async fn signals_reach_only_their_target_and_floods_are_cut() {
    let base = start().await;
    let (mut a, wa) = join(&base, "SGNX23", "Sam", "dev-aaaa").await;
    let (mut b, wb) = join(&base, "SGNX23", "Kim", "dev-bbbb").await;
    let (mut c, _) = join(&base, "SGNX23", "Lee", "dev-cccc").await;
    let to_b = wb["member_id"].clone();
    send(
        &mut a,
        json!({ "type": "signal", "to": to_b, "data": { "sdp": "x" } }),
    )
    .await;
    let got = next_matching(&mut b, "signal").await;
    assert_eq!(got["from"], wa["member_id"]);
    assert_eq!(got["data"]["sdp"], "x");
    send(
        &mut a,
        json!({ "type": "signal", "to": "nobody", "data": {} }),
    )
    .await;
    assert_eq!(
        next_matching(&mut a, "error").await["message"],
        "signal refused"
    );
    // C never sees B's signal: drain C and check.
    send(&mut c, json!({ "type": "react", "emoji": "fire" })).await;
    loop {
        let frame = next_json(&mut c).await;
        assert_ne!(frame["type"], "signal", "signals are private: {frame}");
        if frame["type"] == "reaction" {
            break;
        }
    }
    for _ in 0..60 {
        send(&mut c, json!({ "type": "queue_vote", "id": "none0000" })).await;
    }
    assert_eq!(
        next_matching(&mut c, "error").await["message"],
        "slow down: too many messages"
    );
}
