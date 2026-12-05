# ListenTogether

**Listen together, from anywhere, on anything with a browser.**

ListenTogether is a group listening room: up to 100 people join one session, see one shared queue, and
hear the same music at the same moment — over the internet, on a home Wi-Fi network, or with no
network at all. One "common dashboard" holds the queue and the room's library; anyone can add music
from their own device or from a streaming service they already pay for.

This folder is the plan: product scope, the legal reality, architecture, the audio/sync design, the
network modes, roles, protocol, reliability, security, and a phased roadmap.

## The three hard truths (read these first)

1. **You cannot legally re-broadcast Spotify, Apple Music or YouTube audio.** Their APIs give you
   metadata, control, and per-user playback — not a stream you may forward. So ListenTogether has **two
   playback modes per track**, and the mode is a product feature, not a workaround:

   | Mode | How it sounds | Sync quality | Content |
   |------|---------------|--------------|---------|
   | **Broadcast** | the room streams one audio file to everyone | sample-accurate | files the host owns, has licensed, or that are Creative Commons |
   | **Remote** | each device plays through its own Spotify/YouTube/Apple account | approximate, or handoff where provider policy forbids syncing; always indicated | anything the user is entitled to play |

2. **"Zero delay" is physically impossible.** Sound takes time to encode, travel, buffer and decode.
   Realistic targets: **60–120 ms** on a LAN, **200–400 ms** over the internet. What we can promise is
   *everyone hears the same instant together* (sync error under ~40 ms), not that audio arrives
   instantly. Sync error, not latency, is what makes group listening feel broken.

3. **Bluetooth headphones add 100–300 ms each, and it differs per device.** Two people on different
   earbuds cannot be sample-perfect without a per-device calibration step. ListenTogether includes one:
   a 10-second click-alignment test that stores each device's output offset.

## What it is

- A **web app** (PWA) that runs in any modern browser on phone, tablet, laptop, TV browser.
- A **room** with a shared queue, playback state, roles, and chat/reactions.
- **Two transports**: WebRTC for low latency, HLS for scale and fallback.
- **LAN mode**: a laptop or Raspberry Pi runs the whole thing; no internet required.
- **Library**: uploads from the room's devices become a shared, transcoded library.

## What it is not

- Not a downloader, ripper, or DRM bypass. No audio is extracted from a paid service.
- Not a social network. Rooms are ephemeral; there are no public profiles in MVP.
- Not a replacement for Spotify's own Group Session — it is the neutral layer across services.

## Documents

| # | Document | What it settles |
|---|----------|-----------------|
| 01 | [Product and scope](docs/01-product-and-scope.md) | personas, modes, features, non-goals, success metrics |
| 02 | [Content modes and legal](docs/02-content-modes-and-legal.md) | what can be streamed, per-provider reality, licensing, DMCA |
| 03 | [Architecture](docs/03-architecture.md) | control plane vs media plane, components, deployments |
| 04 | [Audio pipeline and sync](docs/04-audio-pipeline-and-sync.md) | codecs, clock sync, drift correction, latency budgets, gapless |
| 05 | [Network modes and offline](docs/05-network-modes-and-offline.md) | cloud, LAN, hotspot, no-network, NAT, discovery, HTTPS |
| 06 | [Clients and devices](docs/06-clients-and-device-capabilities.md) | what phones/browsers can and cannot do, capture, providers |
| 07 | [Roles and hierarchy](docs/07-roles-and-hierarchy.md) | owner/host/DJ/moderator/member, capabilities, queue fairness |
| 08 | [Data model and protocol](docs/08-data-model-and-protocol.md) | entities, state machine, WebSocket messages, REST, errors |
| 09 | [Reliability, scale and cost](docs/09-reliability-scale-and-cost.md) | SLOs, failure modes, 100-listener math, egress cost |
| 10 | [Security and privacy](docs/10-security-and-privacy.md) | auth, room codes, uploads, moderation, retention |
| 11 | [Roadmap, risks and decisions](docs/11-roadmap-risks-and-decisions.md) | phases, estimates, risk register, ADRs, open questions |
| 12 | [Deployment and hosting](docs/12-deployment-and-hosting.md) | free hosts compared, Render/Fly/Docker steps, production gaps |
| 13 | [Swiss design system](docs/13-swiss-design-system.md) | grid, type, colour, components, what was removed, a11y |

## MVP, in one paragraph

Two people, one browser tab each, same room, one laptop hosting. One uploads an MP3; both hear it
within 100 ms of each other, with a shared queue and pause/skip that everyone sees instantly. No
accounts required for LAN mode — a room code and a display name. That single scenario proves the
audio pipeline, the sync algorithm, and the protocol. Everything else is expansion.

## Suggested stack (matching the Rust handbook in `docs/rust/`)

| Layer | Choice | Why |
|-------|--------|-----|
| Web client | TypeScript + PWA, Web Audio, `RTCPeerConnection` | universal, installable, no app store |
| Edge API / WS | Rust, axum + tokio | one binary, predictable latency, strong typing |
| Room state | Redis (ephemeral) + Postgres (durable rooms/tracks) | fast broadcast, durable history |
| Media | WebRTC SFU (LiveKit or `str0m`-based), Opus | one encode, N forwards |
| Fallback | LL-HLS (2–4 s) | cheap egress at 100 listeners |
| Library | object storage + ffmpeg transcode to Opus/AAC | one canonical format |
| LAN host | same Rust binary, embedded TLS, SQLite | single file to run at a party |

See [03](docs/03-architecture.md) for the component diagram and [11](docs/11-roadmap-risks-and-decisions.md)
for phase-by-phase estimates.
