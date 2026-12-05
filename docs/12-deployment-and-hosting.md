# 12 · Deployment and hosting

M0 is a single Rust binary with the web client embedded (`include_str!`). There is no database, no
object store and no third-party service, so almost anything that runs a container can host it.
The one hard requirement is a **persistent process**: the room lives on a WebSocket.

## 1. What the app needs

| Requirement | Why | Where it is handled |
|---|---|---|
| A long-lived process | playback state and sockets live in memory | `m0/src/server.rs` |
| One HTTP port, bound to `0.0.0.0` | platforms route to it | `PORT`, `BIND` env vars |
| TLS termination | `wss://` from HTTPS pages | the platform (or a reverse proxy on a LAN) |
| A health endpoint | liveness/readiness checks | `GET /health` → `ok` |
| Outbound bandwidth | small: JSON only, no audio in M0 | see [09](09-reliability-scale-and-cost.md) |

Audio never leaves the device in M0, so hosting cost does not scale with listeners the way the
full product will. That changes in M1, when Broadcast mode streams media.

## 2. Free options, checked December 2026

| Host | Free allowance | WebSockets | Idle behaviour | Verdict |
|---|---|---|---|---|
| **Render** | 750 instance hours/month | yes | spins down after 15 min with **no** inbound traffic; wakes in ~1 min | **recommended**: Docker + GitHub deploys, no card |
| **Fly.io** | $5 of usage/month on the Free plan (card required) | yes | machines can scale to zero | best for an always-on room; 256 MB ≈ $2.19/30 days |
| **Koyeb** | one free service, 512 MB, 0.1 vCPU (Frankfurt or Washington) | yes | free instance sleeps after ~1 h idle | good EU option |
| **Cloudflare Workers** | generous request allowance | yes | n/a | not usable as-is: axum/tokio needs a runtime rewrite (see §7) |
| **Vercel / Netlify / Pages** | static hosting | no long-lived sockets | n/a | not suitable |

Sources: [Render free tier](https://render.com/docs/free), [Render Rust hosting](https://render.com/hosting/rust),
[Fly.io free plan](https://docs.fly.io/about/free-plan), [Fly.io pricing](https://fly.io/pricing),
[Koyeb pricing FAQ](https://www.koyeb.com/docs/faqs/pricing).

A useful detail: Render only spins a service down after 15 minutes **without any traffic**, and
WebSocket messages count as traffic. The client sends a ping every second while a tab is open, so an
active listening session stays awake; the delay is only paid by the first person to arrive after
everyone left.

## 3. Deploy to Render (recommended, free)

1. Push this repository to GitHub.
2. In Render: **New → Blueprint**, pick the repo. `render.yaml` at the repo root is detected; it
   builds `m0/` (`rootDir: m0`). Free plan, no card, no paid add-ons.
3. Render builds `m0/Dockerfile`, injects `PORT`, and sets `BIND=0.0.0.0` from the blueprint.
4. Health check is `GET /health`.
5. Share the `https://<service>.onrender.com/r/<CODE>` link or its QR code.

Notes:

- The free plan has no persistent disk. Rooms are in memory, so a deploy or a spin-down clears
  them. Clients reconnect automatically and rejoin their room.
- Free instances are restarted at Render's discretion; treat this as a demo/hobby deployment.

## 4. Deploy to Fly.io (always-on within the credit)

```bash
cd m0
fly launch --no-deploy --copy-config   # uses the checked-in fly.toml
fly deploy
```

`fly.toml` maps public HTTPS to internal port 3000 and allows scale-to-zero. To keep a room alive
between sessions, set `min_machines_running = 1` (still inside the $5/month allowance at 256 MB).

## 5. Docker anywhere, or on your own LAN

```bash
cd m0
docker build -t commonwave .
docker run --rm -p 3000:3000 commonwave
# open http://127.0.0.1:3000
```

For a LAN party, run it on the host with a certificate the phones will accept. Browsers require a
secure context for `getUserMedia`, service workers and the Audio Session API ([05](05-network-modes-and-offline.md)),
so plain `http://192.168.x.x` will not do for capture:

- easiest: a tunnel that terminates TLS (Cloudflare Tunnel, Tailscale Serve), or
- a local reverse proxy (Caddy) with an internal certificate authority installed on the phones.

`BIND` defaults to `0.0.0.0` because a phone cannot reach `127.0.0.1`: the server prints every
local URL it can be reached on, and `GET /api/network` returns the same list so the client can show
a network share link when the page was opened on loopback. Set `BIND=127.0.0.1` for a machine-local
session with nothing exposed.

## 6. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `BIND` | `0.0.0.0` | listen address; loopback-only if you set `127.0.0.1` |
| `RUST_LOG` | unset | reserved for structured logging in M1 |

## 7. Known production gaps (and where they are fixed)

| Gap | Effect today | Fix |
|---|---|---|
| Rooms are in memory | restart or spin-down clears rooms and timelines | M1 persistence, or resume-from-snapshot |
| One process | a second instance cannot see the first instance's rooms | sticky sessions plus a shared bus, or a room-per-Durable-Object design |
| Room code is the only secret | anyone with the code can control playback | roles and tokens ([07](07-roles-and-hierarchy.md), [10](10-security-and-privacy.md)) |
| No rate limits | a client can spam play/seek | per-socket token bucket in M1 |
| No audio path | Broadcast/Remote modes are not in M0 | M1 media plane ([03](03-architecture.md)) |
| Cloudflare Workers | tokio/axum does not run on workerd | would need a `workers-rs` port of `server.rs`; JSON protocol and client stay the same |

## 8. Pre-share checklist

- [ ] `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt --check`, `bun test web/`
- [ ] `GET /health` returns `ok` on the deployed URL
- [ ] two browsers join the same `/r/CODE` link and see each other in the roster
- [ ] QR code scans to the same URL
- [ ] a third tab joins by typing the code in lower case
- [ ] the deployed origin is HTTPS so the microphone/capture work in M1

## Related

- [03 · Architecture](03-architecture.md) — component boundaries
- [05 · Network modes and offline](05-network-modes-and-offline.md) — LAN and TLS constraints
- [09 · Reliability, scale and cost](09-reliability-scale-and-cost.md) — what hosting will cost at scale
