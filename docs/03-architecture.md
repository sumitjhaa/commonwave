# 03 · Architecture

## 1. Two planes, deliberately separated

```text
                    ┌──────────────────────────── CONTROL PLANE ────────────────────────────┐
  browser  ◄──WS──► │  gateway (auth, rate limit)  →  room service (state machine, queue)   │
  (PWA)             │        │                            │                                │
                    │        │                            ├── Redis: room state + pub/sub    │
                    │        │                            └── Postgres: rooms, tracks, audit │
                    └────────┼──────────────────────────────────────────────────────────────┘
                             │  "play item X at server time T, offset 12.4s"
                    ┌────────▼──────────────── MEDIA PLANE ────────────────────────────────┐
                    │  ingest/transcode (ffmpeg) → SFU (WebRTC) ──► listeners (Opus/RTP)     │
                    │                              └─ LL-HLS packager ──► fallback listeners │
                    │  object storage: originals + canonical Opus + HLS segments            │
                    └───────────────────────────────────────────────────────────────────────┘
```

**Why separate:** control messages are small, frequent, and must be ordered and durable-ish. Audio is
large, continuous, and loss-tolerant. Coupling them means a queue edit can stutter the stream, or a
burst of audio traffic delays a "pause". Different protocols, different scaling, different failure
domains.

## 2. Components

| Component | Responsibility | State | Scale |
|-----------|----------------|-------|-------|
| **Web client (PWA)** | render, queue UI, audio output, clock client, calibration | device-local | N/A |
| **Gateway** | TLS, WebSocket upgrade, auth, rate limits, request ids | stateless | horizontal |
| **Room service** | authoritative room state machine, commands, revisions | Redis + Postgres | sharded by room |
| **Clock service** | server time and offset estimation support (folded into gateway) | stateless | horizontal |
| **Media controller** | tells SFU what to publish, when, and to whom | per-room actor | 1 per active room |
| **SFU** | forwards one Opus stream to N subscribers | per-room session | 1 process, many rooms |
| **Transcoder** | upload → canonical Opus + HLS | job queue | workers |
| **Object storage** | originals, canonical audio, HLS segments, artwork | durable | managed |
| **Redis** | room snapshot, pub/sub fan-out, presence, rate limits | ephemeral | cluster |
| **Postgres** | rooms, members, tracks, audit log, provider tokens (encrypted) | durable | primary + replica |
| **TURN** | relay for restrictive NATs | stateless | regional |

## 3. Why an SFU, not mesh or MCU

- **Mesh** (every peer sends to every peer) is O(N²): 100 listeners would mean 4,950 connections per
  room. Impossible on phones. Only viable for 2–3 people in a direct LAN call.
- **MCU** (server mixes into one stream) costs a decode + mix + encode per room and destroys the
  ability to seek per listener. Also unnecessary: everyone hears the same thing.
- **SFU** (server forwards packets, no mixing) is the right shape: **one encode, N forwards**, cheap
  CPU, per-listener congestion control, and the same stream for everyone — which is exactly the
  property sync needs.

## 4. Room actor model

Each active room is an actor in the room service:

```text
RoomActor {
  snapshot: RoomSnapshot,      // queue, members, playback
  revision: u64,               // monotonic; every mutation increments
  media: MediaSession,         // publish handle from the SFU
}
```

- All commands for a room are serialised through its actor (single writer per room).
- The actor computes the new state, persists it (Redis snapshot + append to Postgres for audit), then
  broadcasts `state.changed` with the new revision.
- **Clients never mutate state locally.** They send a command and apply the resulting snapshot; this
  is what makes 100 clients consistent.
- On restart, the actor rehydrates from Redis; if missing, from Postgres + last playback position.

## 5. Playback timeline

```text
host presses play
   │
   ▼
room actor: state = Playing { item, offset_ms, started_at_server_ms = now + LEAD }
   │  (LEAD = 800–1500 ms, enough for clients to fetch and buffer)
   ├──► broadcast state.changed (revision+1)
   └──► media controller: publish(asset, seek=offset, start_at=started_at_server_ms)
                          │
                          ▼
                      SFU → listeners (RTP), pre-rolled and muted until start_at
```

Clients compute `position = (server_now() - started_at_server_ms) + offset_ms`, where `server_now()`
uses the estimated clock offset. Audio is scheduled, not started on receipt — that is the whole trick
([04](04-audio-pipeline-and-sync.md)).

## 6. Clock and time

- **One authority:** the room actor's monotonic `Instant` plus a wall-clock epoch stamp.
- Every WS message carries `server_time_ms`. Clients run the NTP-style estimator on those stamps and
  on explicit `ping`/`pong`.
- **Never trust client timestamps** for ordering; only for offset estimation.
- Store `started_at_server_ms` in the snapshot so a late joiner can compute the current position
  without asking for a special message.

## 7. Deployments

### Cloud (default)

```text
CDN/WAF → gateway (region) → room service → Redis
                              → SFU (same region) → TURN
                              → Postgres (primary region)
```

- **One region per room**, chosen at creation. Cross-region listeners get 100–200 ms RTT; acceptable
  for broadcast, bad for Remote-mode provider sync.
- Horizontal gateway, sharded room actors, SFU processes with a room-to-process map.

### LAN host (no internet)

One binary: HTTPS with a self-signed certificate, embedded room actor, SQLite, SFU, and the PWA
assets. Listeners open the QR-coded LAN URL and trust the certificate once.

Why HTTPS is mandatory, how discovery works, and what a phone cannot host are in
[05 §2](05-network-modes-and-offline.md#2-why-plain-http-on-a-lan-is-not-enough) and
[05 §8](05-network-modes-and-offline.md#8-no-network-at-all-two-phones).

### Hotspot / no router

Phone hotspot + host laptop is the practical answer. A phone alone cannot host a server. Document
this instead of pretending otherwise ([05](05-network-modes-and-offline.md)).

## 8. Technology choices

| Need | Choice | Alternative |
|------|--------|-------------|
| HTTP + WS | Rust, axum + tokio + `tungstenite` | actix-web |
| WebRTC SFU | LiveKit (battle-tested) | `str0m` if you want a single custom binary |
| Codec | Opus 48 kHz stereo, 96–128 kbps, 20 ms frames | AAC-LC for HLS |
| HLS | LL-HLS, 2 s parts | DASH |
| Transcode | ffmpeg via a job worker | GStreamer |
| DB | Postgres + `sqlx` | SQLite for LAN mode |
| Cache/bus | Redis | NATS for pub/sub |
| Client | TypeScript, no framework requirement; Web Audio + WebRTC | Svelte/React for velocity |

The backend rules from `docs/rust/` apply directly: typed config, one error enum per boundary,
private fields, bounded queues, idempotent commands
([05 · System design](../../docs/rust/05-system-design.md)).

## 9. Failure domains

| Failure | Impact | Containment |
|---------|--------|-------------|
| Room actor crashes | one room freezes | restart actor, rehydrate, clients resync via snapshot |
| Redis loss | room state lost | rebuild from Postgres + last known position; rooms are ephemeral by design |
| SFU process dies | audio stops | reconnect to another SFU; state survives in room service |
| Gateway restarts | brief WS drops | clients reconnect with backoff and `since_revision` |
| Transcoder backlog | uploads delayed | queue depth alert; uploads are asynchronous |
| Region outage | rooms in that region down | no automatic failover in v1; document it |

## 10. What this architecture refuses to do

- No audio in WebSocket frames (head-of-line blocking, memory blowup).
- No per-listener transcoding (CPU and cost explode).
- No client-authoritative playback (100 clients cannot agree).
- No mesh for rooms larger than 3.
- No "just add a queue in the client" — the server owns the truth.

## Related

- [04](04-audio-pipeline-and-sync.md) — the media plane in detail
- [05](05-network-modes-and-offline.md) — LAN and NAT specifics
- [08](08-data-model-and-protocol.md) — messages and state machine
- [09](09-reliability-scale-and-cost.md) — capacity and failure handling
