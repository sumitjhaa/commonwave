# ListenTogether M0 — rooms, sharing and clock sync

The smallest thing that proves the product's hard parts: **one authoritative timeline, many
devices that agree on where they are in it, and an invitation that fits in a QR code.**

This is the M0 milestone from [the plan](../docs/11-roadmap-risks-and-decisions.md), not the final
product. There is no upload, no WebRTC, no accounts and no server-side database. Audio is decoded on
the device: every listener opens a file, and the room's timeline decides where in it everyone is.

## What it proves

1. **Rooms by link, QR or spoken code.** Every visit gets a code like `WAVE23`; the URL is
   `/r/WAVE23`, the QR encodes it, and typing the code (any case, spaces or dashes) joins the same
   room. Codes are per-room, and rooms are isolated from each other.
2. **Offset estimation works.** NTP-style `t0/t1/t2/t3` exchange, weakest-RTT sample kept, outliers
   rejected. Error is bounded by half the round trip.
3. **Scheduling works.** The server publishes `started_at_ms + position_ms` with a 1.2 s lead; each
   client computes its start time from its own synced clock, so arrival time does not matter.
4. **Drift correction works.** Under 20 ms is ignored, 20–600 ms is corrected with a ±2% playback
   rate, beyond that the client re-seeks. The skew slider demonstrates it.
5. **Presence and identity work.** Each browser keeps a device id and a nickname, sees a live roster,
   and can mark friends as present when they are in the room.
6. **Sharing is recorded.** Every link, QR, code or native share is logged locally, with the rooms
   you joined, so re-inviting and rejoining are one click.
7. **A phone on the same Wi-Fi can join.** The server binds `0.0.0.0`, prints its LAN URLs, and
   exposes them at `/api/network`; when the page is open on `localhost` the Invite panel offers a
   one-click switch to the network address, because a QR pointing at `127.0.0.1` is useless.
8. **Output delay is compensated.** Bluetooth adds 150–250 ms that the browser cannot report, so
   Output declares it and the schedule starts that much early. Network timing is untouched: the
   room can run over Wi-Fi while each listener is on Bluetooth headphones.
9. **It plays real music files.** Open any file the browser can decode — MP3, AAC/M4A, WAV, FLAC,
   Ogg, Opus — and it joins the queue with a decoded duration. Nothing is uploaded: the room shares
   a content id and a title, so a device that lacks the file is told to open it rather than
   silently playing something else.

## Run it

```bash
cargo run
# commonwave listening on http://127.0.0.1:3000
```

Open the URL in **two tabs**. Each tab lands in its own room; copy the first tab's link into the
second (or press **New room** in the second and swap), or simply open the same `/r/CODE` URL twice.
Press **Open files**, pick a track, and it starts for the room — the first click also unlocks audio.

Transport: play/pause, previous/next, ±10 s, a seek bar, volume and mute, repeat (off/all/one) and
shuffle. Space toggles play and the arrow keys seek ±5 s. Volume, repeat and shuffle are local to
your device; play, pause, seek and the track itself are shared.

- **Invite**: one button in the masthead opens the drawer with the link field, **Copy**, the native
  share sheet (when the browser has one), a copyable message, and a QR code rendered locally (no
  CDN, so it works on a LAN).
- **Friends**: add by nickname and/or device id (8–64 chars). Click **Invite** to copy a
  personalised message. A green dot means that friend is in this room right now.
- **Sharing history**: every link/QR/code/share-sheet action with a timestamp, plus the rooms you
  joined, each with **Open**/**Join**.

## Test it

```bash
cargo test                       # 49 unit + 20 HTTP/WebSocket integration + 1 doctest
cargo clippy --all-targets -- -D warnings
cargo fmt --all -- --check
bun test web/                    # 113 client tests (timing, player, tags, queue, share, store, extras, tabs, markup)
```

Rust coverage: clock estimator, drift policy, timeline maths, room-code normalisation and limits,
roster add/remove/rename, per-room broadcast isolation, protocol serialisation, and a real server
with real sockets (two members see one revision, rooms do not leak into each other, a late joiner
sees the paused position, an invalid code gets a typed error, malformed JSON does not drop the
socket, leaving shrinks everyone's roster).

Client coverage: offset bounds and outlier rejection, position maths, correction thresholds and a
30 s convergence simulation; track identity, format detection, time formatting, queue advance under
repeat/shuffle and end-of-track decisions; share-code and URL rules that mirror the server; and the
local store (identity, friend dedupe by device id or nickname, presence matching, history caps,
corrupt-storage recovery, player settings).

## Performance

Measured on loopback with a warm browser cache: TTFB 1 ms, DOM interactive 6 ms, load event 21 ms.
The critical path is about 40 kB of JavaScript across four modules; the 52 kB QR encoder is fetched
on `requestIdleCallback`, after the page is interactive (started at 23 ms, i.e. after load). Clock
sync settles in under half a second thanks to a short ping burst (0/100/250/500 ms) instead of
waiting a full second per sample. The correction loop runs at 50 ms only while audio plays and drops
to 500 ms when idle.

## Interface

The client follows a documented Swiss grid system: hairline rules, Helvetica, one red accent, no
radius, no shadows, no gradients, tabular numerals. The rules, the type scale, the components and
the list of things deliberately removed are in
[13 · Swiss design system](../docs/13-swiss-design-system.md).

## Share the room

| Thing | Value |
|---|---|
| Link | `https://<host>/r/<CODE>` |
| QR | rendered in the Invite card from the same URL |
| Code | 6 characters from `A–Z` without `I`/`O`, plus `2–9` |

The client generates codes locally (`crypto.getRandomValues`), and the server validates the format
and normalises case, spaces and dashes — so a code read aloud still works.

## Deploy it

The binary embeds the client, so hosting is one container. See
[12 · Deployment and hosting](../docs/12-deployment-and-hosting.md) for the free-tier comparison.

```bash
# Render (free, no card): push the commonwave/ folder to GitHub, New → Blueprint (uses ../render.yaml)
# Fly.io ($5/month credit, card required):
fly launch --no-deploy --copy-config && fly deploy
# Anywhere with Docker:
docker build -t commonwave . && docker run --rm -p 3000:3000 commonwave
```

`BIND` defaults to `0.0.0.0` so a phone on the same Wi-Fi can join; set `BIND=127.0.0.1` to keep a
session on one machine. The image sets `PORT=3000`, and platforms may override it. `GET /health`
returns `ok` for health checks.

Free instances spin down after 15 minutes without traffic. The client pings once a second, so an
open tab keeps the room awake; the first visitor after everyone leaves waits about a minute.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | app (creates a room code in the browser) |
| GET | `/r/{code}` | same app, room preselected |
| GET | `/ws?room=CODE&device=ID&name=NICK[&anon=1]` | WebSocket: `hello`, `ping`, `load_track`, `play`, `pause`, `seek`, `react`, `status`, `policy`, `kick` |
| GET | `/api/network` | LAN addresses a phone can use |
| GET / DELETE | `/api/rooms/{code}/history` | admin only (`COMMONWAVE_ADMIN_TOKEN`); anonymous members are never named |
| GET | `/health` | liveness |
| GET | `/app.js`, `/sync.js`, `/store.js`, `/share.js`, `/player.js`, `/vendor/qrcode.mjs` | client modules |

## What lives on the device

Nothing about you is stored on the server. `localStorage` under `commonwave.v1` holds the device id
and nickname, the friends list, the sharing history (50 entries) and recent rooms (12). Clearing
site data resets them; the socket only ever sends the device id and nickname.

## Design notes

| Decision | Why |
|----------|-----|
| Server owns the timeline | 100 clients cannot agree on their own |
| `started_at_ms` + `position_ms`, not "play now" | late joiners and reconnects compute position with no extra round trip |
| 1.2 s lead | enough to decode and pre-roll without feeling laggy |
| Rate nudge before seek | a seek is audible; ±2% is not |
| One `RoomHandle` per code, one broadcast channel each | isolation is structural, not a filter |
| Codes generated in the client | works offline and on a LAN with no server round trip |
| QR encoder vendored (`web/vendor/qrcode.mjs`, MIT) | the app must work with no internet |
| Friends/history in `localStorage` | no accounts in M0, and no personal data on the server |
| Presence by device id, falling back to nickname | device id is exact; nickname keeps name-only friends useful |
| Correction on a 50 ms timer | browsers pause `requestAnimationFrame` in hidden tabs while audio keeps playing |

## Files

```text
m0/
├── Cargo.toml
├── Dockerfile           multi-stage build, non-root runtime
├── fly.toml             Fly.io alternative
├── src/
│   ├── clock.rs         offset estimator (pure, tested)
│   ├── drift.rs         correction policy (pure, tested)
│   ├── room.rs          timeline + state machine (pure, tested)
│   ├── rooms.rs         codes, membership, limits, per-room channels (tested)
│   ├── protocol.rs      wire types (tested)
│   ├── server.rs        axum HTTP/WS, static assets, health
│   └── main.rs          binary (PORT, BIND)
├── tests/ws.rs          HTTP asset and two-client WebSocket integration tests
└── web/
    ├── index.html       player cockpit + invite drawer
    ├── app.js           socket, file decoding, audio scheduling, UI wiring
    ├── player.js        formats, track ids, queue rules (tested)
    ├── sync.js          clock and drift maths (tested)
    ├── store.js         identity, friends, history, settings (tested)
    ├── share.js         codes, links, invites (tested)
    ├── vendor/          vendored MIT QR encoder
    └── *.test.js        Bun tests
```

## Limits (deliberately)

- Rooms and timelines are in memory: a restart clears them. Clients reconnect and rejoin.
- No accounts: a room code is the only capability. The longest-present member hosts and can lock
  the room, make it listen-only or remove someone; hosting passes on when they leave.
- Server environment: `COMMONWAVE_ADMIN_TOKEN` (history API), `COMMONWAVE_ALLOWED_ORIGINS`
  (extra socket origins), `COMMONWAVE_TRUST_PROXY=1` (client IP from the proxy header, set in
  `../render.yaml`/`fly.toml`). Joins are rate-limited per IP and globally; every response carries a CSP.
- Retention: a room empty for 10 minutes is deleted with its history.
- Friends and history are per-device, so they do not follow you to another browser.
- Audio is never uploaded or transcoded: each device needs its own copy of the file, matched by a
  content id (name + first 64 kB + size), so a renamed file will not match.
- Repeat/shuffle act on your own queue; the room has one current track, and the lowest member id
  advances it at the end so two clients cannot race.
- No output-latency calibration yet (Bluetooth presets are manual until M3).
- One process: a second instance cannot see the first instance's rooms.

## Next

M1 keeps this timing and sharing layer and adds the real media path: upload → transcode → SFU,
accounts, roles, and durable rooms.

## HTTPS on your Wi-Fi (phone testing)

Phones only allow install, screen-awake and output switching on https pages. For LAN tests:

```sh
mkdir -p .certs && openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout .certs/key.pem \
  -out .certs/cert.pem -subj "/CN=ListenTogether LAN" -addext "subjectAltName=IP:<your-mac-ip>"
cargo build --release --features tls
PORT=3443 COMMONWAVE_TLS_CERT=.certs/cert.pem COMMONWAVE_TLS_KEY=.certs/key.pem ./target/release/commonwave-m0
```

Each phone shows a certificate warning once; accept it to continue. Hosted deploys (Render) get
real HTTPS from the platform and need none of this. `.certs/` is git-ignored.

## Staying awake on Render's free plan

Render sets `RENDER_EXTERNAL_URL`; when it (or `COMMONWAVE_KEEPALIVE_URL`) is present the server
requests its own `/health` through the public address every 10 minutes, so the free instance never
idles out. One always-on service uses ~730 of the 750 free hours a month.
