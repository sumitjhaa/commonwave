# 08 · Data model and protocol

The room is a small, strongly ordered state machine. Everything else (UI, SFU, storage) is a
projection of it.

## 1. Entities

```sql
-- Postgres flavour; SQLite uses the same shapes with TEXT timestamps.
CREATE TABLE rooms (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  owner_id      TEXT NOT NULL,
  mode          TEXT NOT NULL,              -- 'hosted' | 'remote' | 'hybrid'
  visibility    TEXT NOT NULL,              -- 'private' | 'link'
  max_members   INTEGER NOT NULL DEFAULT 100,
  created_at    TIMESTAMPTZ NOT NULL,
  closed_at     TIMESTAMPTZ
);

CREATE TABLE members (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id       TEXT,                        -- NULL for guests
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL,               -- owner|host|dj|mod|member|guest
  joined_at     TIMESTAMPTZ NOT NULL,
  last_seen_at  TIMESTAMPTZ NOT NULL,
  banned        BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE tracks (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  mode          TEXT NOT NULL,               -- 'broadcast' | 'remote'
  provider      TEXT,                        -- local|spotify|youtube|apple|soundcloud
  provider_ref  TEXT,                        -- provider track id
  asset_id      TEXT,                        -- broadcast: object storage key
  title         TEXT NOT NULL,
  artist        TEXT,
  duration_ms   INTEGER NOT NULL,
  artwork_url   TEXT,
  added_by      TEXT NOT NULL REFERENCES members(id),
  status        TEXT NOT NULL,               -- 'processing' | 'ready' | 'blocked'
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE queue_items (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  track_id      TEXT NOT NULL REFERENCES tracks(id),
  position      INTEGER NOT NULL,            -- dense, recomputed on reorder
  added_by      TEXT NOT NULL REFERENCES members(id),
  played_at     TIMESTAMPTZ,
  skipped       BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE audit_log (
  id            BIGSERIAL PRIMARY KEY,
  room_id       TEXT NOT NULL,
  actor_id      TEXT,
  action        TEXT NOT NULL,               -- 'playback.skip', 'member.kick', 'track.upload'
  detail        JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL
);
```

`played_at`, `skipped`, and the audit log are the only durable history. The queue itself lives in
Redis for speed and is rebuilt from Postgres on restart.

## 2. Playback state machine

```text
        ┌────────┐  play   ┌────────┐  end/pause  ┌────────┐
        │ Idle   │────────►│Playing │────────────►│Paused  │
        └────────┘         └───┬────┘             └───┬────┘
             ▲                 │ skip                 │ play
             │                 ▼                      │
             │            ┌────────┐                  │
             └────────────│Loading │◄─────────────────┘
                          └────────┘
```

Rules:

- Only the room actor mutates this machine.
- Every transition produces a **new revision**, a new `started_at_server_ms`, and one broadcast.
- `PlaybackState`:

```json
{
  "status": "playing",
  "item_id": "qi_01H...",
  "position_ms": 12400,
  "started_at_server_ms": 1767225600000,
  "rate": 1.0,
  "revision": 481,
  "updated_by": "mem_02H..."
}
```

`position_ms` is the position at `started_at_server_ms`; the current position is computed by clients
from their synced clock ([04](04-audio-pipeline-and-sync.md)).

## 3. WebSocket protocol

Transport: one JSON object per message, server-authoritative, every message carries `revision` and
`server_time_ms`.

### Client → server

```json
{ "type": "join",        "room": "AB12CD", "display_name": "sam", "last_revision": 480, "caps": { "webrtc": true, "hls": true, "output_latency_ms": 180 } }
{ "type": "queue.add",   "command_id": "c_91", "track": { "mode": "broadcast", "asset_id": "as_7" } }
{ "type": "queue.reorder","command_id": "c_92", "item_id": "qi_3", "position": 0 }
{ "type": "playback.play","command_id": "c_93", "item_id": "qi_3", "offset_ms": 0 }
{ "type": "playback.seek","command_id": "c_94", "position_ms": 45000 }
{ "type": "vote.skip",   "item_id": "qi_3" }
{ "type": "ping",        "t0": 1767225600123 }
```

### Server → client

```json
{ "type": "welcome", "server_time_ms": 1767225600000, "revision": 481, "member_id": "mem_9", "role": "member",
  "snapshot": { "room": { "...": "..." }, "queue": [], "playback": { "...": "..." }, "members": [] } }

{ "type": "state.changed", "revision": 482, "server_time_ms": 1767225600500,
  "changes": [ { "kind": "queue.item_added", "item": { "...": "..." } } ] }

{ "type": "playback.started", "revision": 483, "server_time_ms": 1767225601000,
  "item_id": "qi_4", "started_at_server_ms": 1767225602500, "position_ms": 0, "stream": { "kind": "webrtc", "url": "..." } }

{ "type": "pong", "t0": 1767225600123, "t1": 1767225600128, "t2": 1767225600128, "t3": null }
{ "type": "error", "command_id": "c_94", "code": "forbidden", "message": "seek requires playback.control" }
```

> **Shipped in M0** (`m0/`): the room travels in the socket query
> (`/ws?room=CODE&device=ID&name=NICK`); clients send `hello`, `ping`, `load_track`, `play`,
> `pause`, `seek`; the server answers `welcome` (carrying `room` and `members`), `state`, `roster`,
> `pong` and `error`. `load_track` carries `{ id, title, duration_ms }` — a content fingerprint and
> metadata, never audio — and its result appears as `track` on every `state` snapshot. Commands are
> unauthenticated, as M0 has no roles yet. The rest of this section is the M1 target.

Rules:

- **`command_id`** makes commands idempotent: replaying the same id returns the same outcome, never
  applies twice.
- **`revision`** is monotonic per room. A client that sees a gap requests a snapshot.
- **`server_time_ms`** on every message feeds the clock estimator; no extra round trip needed.
- **No binary in JSON.** Audio never travels over this socket.

### Local-first social state (M0)

Sharing, friends and history are deliberately **not** server tables in M0. They are per-device and
work with no account:

| Data | Where | Keyed by | Lifetime |
|---|---|---|---|
| Device identity | `localStorage` (`commonwave.v1.device`) | generated once per browser profile | until storage is cleared |
| Friends | `localStorage` (`friends`) | display name and/or device id | until removed |
| Sharing history | `localStorage` (`shares`) | room, method (`link`/`qr`/`code`/`native`), timestamp | capped at 50 |
| Recent rooms | `localStorage` (`rooms`) | room code | capped at 12 |

The only thing the server learns is the device id and nickname sent on the socket, so a friend who
is in the room can be shown as present. That keeps the privacy promise in [10](10-security-and-privacy.md)
and lets the same client work offline ([05](05-network-modes-and-offline.md)). When accounts arrive
in M1, these lists become server data with the same shape.

## 4. REST endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/v1/rooms` | create room |
| GET | `/v1/rooms/{code}` | public room info (name, count, mode) |
| POST | `/v1/rooms/{code}/join` | exchange code/link for a session token |
| GET | `/v1/rooms/{id}/state?since=482` | snapshot or diff (reconnect) |
| POST | `/v1/rooms/{id}/uploads` | start a resumable upload |
| PUT | `/v1/rooms/{id}/uploads/{id}` | upload a chunk |
| POST | `/v1/rooms/{id}/uploads/{id}/complete` | finalise, enqueue transcode |
| GET | `/v1/rooms/{id}/tracks` | library list |
| DELETE | `/v1/rooms/{id}/tracks/{tid}` | owner/host only |
| POST | `/v1/rooms/{id}/report` | report a track or message |
| GET | `/v1/rooms/{id}/stream/{asset}` | signed URL or HLS playlist |
| WS | `/v1/rooms/{id}/ws` | realtime channel |

Conventions: cursor pagination, RFC 9457 errors, `Idempotency-Key` on mutating POSTs
(see `docs/rust/13-cli-and-http-api.md`).

## 5. Error codes

| Code | Meaning |
|------|---------|
| `room_not_found` | bad or expired code |
| `room_full` | at capacity |
| `forbidden` | capability check failed |
| `conflict` | revision/idempotency conflict; retry with fresh state |
| `track_unplayable` | region/entitlement/provider issue for this user |
| `upload_too_large` / `unsupported_media` | upload validation |
| `rate_limited` | back off with `Retry-After` |
| `internal` | bug; includes `trace_id` |

## 6. Consistency and concurrency

- **Single writer per room** (the actor) eliminates most races.
- **Optimistic UI** applies changes immediately, then reconciles with the server revision; on
  `conflict`, roll back and show the authoritative state.
- **Reorder** is the only operation where two users can fight; server wins, last writer's intent is
  preserved as `position` applied to the current list.
- **Reconnect diff**: if `since` is older than the retained window (e.g. 500 revisions), send a full
  snapshot.

## 7. Versioning

- **Protocol version** in the join message (`"v": 2`); the server supports N-1 during rollout.
- **Event names are versioned** when payload shape changes (`queue.item_added.v2`), not silently
  mutated.
- **Wire types tolerate unknown fields**; never `deny_unknown_fields` on network payloads.

## 8. Storage layout (Broadcast)

```text
s3://commonwave/{room}/{asset}/
  original.{ext}
  canonical.opus        # 48 kHz stereo 128 kbps
  hls/index.m3u8        # LL-HLS
  hls/seg-00001.m4s
  artwork.jpg
```

- Signed URLs, short TTL, per-room scope.
- **Range requests** supported for progressive fallback.
- **Never** serve another room's asset, even with a valid session.

## 9. Checklist

- [ ] Room state has one writer and one monotonic revision.
- [ ] Every command is idempotent via `command_id`.
- [ ] Every message carries `server_time_ms`.
- [ ] Reconnect works from a revision, with snapshot fallback.
- [ ] Capability checks happen before any mutation.
- [ ] Errors are typed and matchable; no free-text-only failures.
- [ ] Assets are room-scoped and signed.

## Related

- [03](03-architecture.md) — where these components run
- [04](04-audio-pipeline-and-sync.md) — how `started_at_server_ms` is used
- [07](07-roles-and-hierarchy.md) — capabilities referenced by commands
- [09](09-reliability-scale-and-cost.md) — revision retention and failure recovery
