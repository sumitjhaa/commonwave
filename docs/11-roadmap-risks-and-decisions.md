# 11 · Roadmap, risks and decisions

## 1. Phases

Estimates assume 2 engineers + 1 designer, full-time, with no prior codebase. Multiply by ~1.6 for a
solo developer.

### M0 · Sync spike (2–3 weeks)

**Goal:** prove the physics before designing the product.

- Two browsers, one laptop, WebRTC Opus, clock sync, scheduled start, drift correction.
- Measure: sync error p95, drift over 10 minutes, recovery after a 10 s network drop.
- Deliverable: a page with two tabs and a numeric sync readout.

**Exit criteria:** p95 sync error < 40 ms on LAN; < 80 ms with 100 ms artificial RTT; drift corrected
without audible artifacts.

### M1 · LAN room, 2–10 people (3–4 weeks)

- Host binary (Rust + axum + embedded SFU), self-signed TLS, QR join.
- Upload → transcode → shared library; shared queue; play/pause/seek/skip.
- Roles: owner/host/member; server-side capability checks.
- PWA shell, service worker, reconnect.
- **Exit:** a real party of 8 runs for 2 hours with no manual recovery.

### M2 · Cloud rooms, 100 listeners (6–8 weeks)

- Accounts (OAuth) or guest sessions; room service with Redis + Postgres.
- SFU at scale, TURN, LL-HLS fallback, region selection.
- Vote skip, fair queue, chat/reactions, moderation, host migration.
- Observability, SLO dashboards, load test with 100 headless clients.
- **Exit:** 100-client load test holds sync p95 < 80 ms and < 1 stall/30 min for an hour.

### M3 · Providers and polish (6–10 weeks)

- Remote mode: Spotify (desktop + Android), YouTube (all), Apple Music (Safari).
- Platform-aware add flow with honest "not supported here" states.
- Background playback path (HLS + Media Session) for iOS.
- Calibration flow, TV display mode, room history.
- **Exit:** a mixed room (Spotify + local + YouTube) runs an evening with no confusion about sync.

### M4 · Scale, cost and native (ongoing)

- CDN-fronted HLS to cut egress; SFU autoscaling; multi-region TURN.
- Optional Tauri/Capacitor wrapper for mDNS, background audio, certificate trust.
- Licensing partnerships if Broadcast grows beyond owned/CC content.

## 2. What to build first, and why

| Order | Thing | Reason |
|-------|-------|--------|
| 1 | Clock sync + drift correction | without it, nothing else matters |
| 2 | One broadcast stream, two clients | proves the media plane |
| 3 | Server-owned queue + revision | makes 100 clients tractable |
| 4 | Upload + transcode | the actual content path |
| 5 | LAN hosting | differentiator, cheap to run, low legal risk |
| 6 | Remote providers | breadth, but sync is inherently approximate |
| 7 | Moderation at 100 | only needed once rooms are big |

## 3. Risk register

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| **Legal: streaming copyrighted uploads** | high | fatal | owned/CC-first, attestation, takedown, counsel before launch |
| Provider ToS violation (re-streaming) | medium | fatal | Remote-only integration; no capture, no caching |
| Provider policy forbids synchronized playback (Spotify) | high | high | handoff mode only; written permission before any scheduled Spotify start |
| Sync not good enough on Bluetooth | high | high | calibration flow; headphones guidance; honest badges |
| iOS background audio limits | high | medium | HLS + Media Session path; set expectations |
| Spotify SDK unavailable on iOS | certain | medium | Apple Music or Broadcast for those users |
| Egress cost at 100 listeners | medium | medium | HLS + CDN, LAN mode, bitrate caps |
| NAT/firewall connectivity | medium | medium | TURN in several regions, TCP/443 |
| Host laptop sleeps / Wi-Fi collapses | high | medium | keep-awake, warnings, cloud mode suggestion |
| Ads break Remote sync | certain | low | show "ad break", never fake sync |
| Scope creep (social, native apps) | high | medium | explicit Won't list in [01](01-product-and-scope.md) |
| Abuse in public rooms | medium | medium | rate limits, moderation, report flow from day one |

## 4. Decisions (ADRs)

### ADR-001 · SFU, not mesh or MCU

*Accepted.* Mesh is O(N²) and impossible at 100; MCU decodes and re-encodes per room and kills
per-listener seek. SFU forwards one Opus stream to N, cheaply, and gives everyone the same bytes —
which is what sync needs.

### ADR-002 · Per-track playback mode, not per-room

*Accepted.* A room must be able to mix a local file and a Spotify track. Mode lives on the track, is
visible in the UI, and changes the sync guarantee. A per-room mode would force users to choose between
their library and their subscription.

### ADR-003 · Server-authoritative timeline, client-side scheduling

*Accepted.* The server publishes `started_at_server_ms`; clients schedule against their synced clock.
No client mutates playback state. This is the only way 100 clients agree, and it survives reconnects.

### ADR-004 · LAN mode ships TLS, not plain HTTP

*Accepted.* WebRTC and microphone capture require a secure context. A self-signed certificate with the
fingerprint in the QR is the least-bad option; plain `http://192.168.x.x` would silently break the core
feature.

### ADR-005 · No "host on your phone"

*Accepted.* Phones cannot run a background server or accept inbound connections reliably. Hotspot +
laptop is the supported offline story; direct two-phone WebRTC with manual signaling is documented as
an advanced mode.

### ADR-006 · HLS is a first-class fallback, not a hack

*Accepted.* It is the only path that survives iOS backgrounding, restrictive firewalls, and cheap
egress at scale. Sync via program-date-time plus rate correction; latency is worse, and the UI says so.

### ADR-007 · Uploads are attestation-first, licence-later

*Accepted.* v1 accepts only content the uploader claims rights to, with an audit trail and takedown.
A licensed catalogue is a business development track, not an engineering prerequisite.

### ADR-008 · Provider playback is handoff, never synchronized without permission

*Accepted.* Spotify's SDK policy states that integrators must not synchronize Spotify content. The
"Remote" mode is therefore a handoff (show the track, open it in the user's player), and the sync
badge says "handoff", not "in sync". Any provider whose terms permit alignment can be added behind
the same interface, per provider, with the decision recorded here. This supersedes the earlier
assumption that every provider could be clock-aligned.

## 5. Open questions

1. **Private rooms and public performance.** Does a 100-person private room need a licence in our
   launch territories? Legal must answer before public launch.
2. **Room persistence.** How long should a closed room's library survive? Cost vs "play that playlist
   again".
3. **Free vs paid.** Broadcast egress is the cost driver. Is 100 listeners a paid feature? Is LAN free?
4. **Provider breadth.** Spotify + YouTube may be enough; Apple Music doubles integration work for a
   smaller audience.
5. **Native wrapper.** Only if background audio and mDNS prove to be the top complaints.
6. **Chat.** Is it needed at all, or are reactions enough? Chat is the main abuse surface.
7. **Calibration UX.** Tap-to-align works, but will people do it? Test with real groups.

## 6. Validation plan

- **Week 1–2:** 10 interviews with people who already try to listen together (co-working, gaming,
  long-distance couples, road trips).
- **M0 demo:** show two tabs drifting and correcting; ask if the sync readout matches perception.
- **M1 pilot:** three real gatherings of 5–10 people; observe join friction, calibration willingness,
  and what breaks.
- **M2 beta:** 20 rooms, instrumented; watch sync p95, stall rate, and which mode dominates.
- **Kill criteria:** if calibration is refused by most users and Bluetooth sync complaints dominate,
  narrow the promise to "one speaker, everyone connected" rather than "everyone on headphones".

## 7. Budget sketch (first 6 months)

| Item | Monthly |
|------|---------|
| 2 engineers + designer (loaded) | $35k–55k |
| Infrastructure (staging + small prod) | $300–800 |
| Legal review (one-off) | $5k–15k |
| Design/branding | $3k–8k |
| **Total** | **~$45k–80k/month** |

Infrastructure stays small until Broadcast rooms are common; egress is the only line that scales with
success.

## 8. Definition of shipped (v1)

- A stranger can create a room, share a link, and have five friends listening in under two minutes.
- Sync p95 < 80 ms cloud, < 40 ms LAN, measured in production.
- A phone can add a local file; a Spotify user can add a track and understand the sync badge.
- The room survives a host handover, a network drop, and one SFU restart.
- Nothing in the product requires capturing or re-streaming a paid service.
- Runbooks exist for every alert; a restore and a rollback have been rehearsed.

## Related

- [01](01-product-and-scope.md) — scope and non-goals this roadmap respects
- [02](02-content-modes-and-legal.md) — the legal risk in detail
- [04](04-audio-pipeline-and-sync.md) — what M0 must prove
- [09](09-reliability-scale-and-cost.md) — SLOs and cost levers
