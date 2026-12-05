# 09 · Reliability, scale and cost

## 1. SLOs

| SLI | Target | Measured at |
|-----|--------|-------------|
| Join success (click → audible) | 99% within 5 s | client |
| Broadcast sync error p95 | < 80 ms | client reports, aggregated |
| LAN sync error p95 | < 40 ms | client reports |
| Playback stalls | < 1 per 30 min per listener | client |
| Control latency (press → all clients applied) | p95 < 400 ms | server |
| Reconnect success after ≤ 10 s offline | > 99% | client |
| Room actor availability | 99.9% | server |
| Upload success (file ≤ 50 MB) | 99% within 2 min | server |

Sync error is the headline metric; it is also the one users describe as "broken".

## 2. Capacity math

**Broadcast, cloud, 100 listeners:**

```text
Opus 128 kbps = 16 KB/s per listener
100 × 16 KB/s = 1.6 MB/s = 12.8 Mbps egress per room
CPU: 1 encode (~5–10% of a core) + 100 forwards (~2–5% of a core total)
Memory: jitter buffers ~50–200 KB per listener → ~20 MB per room
```

**Per hour of listening:** ~58 MB per listener, ~5.8 GB per full room-hour.

**Remote mode:** near-zero media cost — only control messages (a few KB/s per room).

**LAN, 30 listeners:** ~480 KB/s on the host, trivial CPU; the Wi-Fi AP is the bottleneck.

## 3. Cost model (order of magnitude)

| Item | Assumption | Monthly |
|------|------------|---------|
| Egress (cloud broadcast) | 1,000 room-hours × 5.8 GB × $0.08/GB | ~$460 |
| SFU compute | 4 vCPU per ~20 concurrent rooms | ~$100–200 |
| TURN relay | 20% of listeners relayed | ~$50–150 |
| Postgres + Redis | managed small | ~$60 |
| Object storage | 50 GB + requests | ~$10 |
| Transcode workers | bursty | ~$50 |

Levers: push listeners to HLS behind a CDN (cheaper at scale), prefer 96 kbps on mobile, cap room
duration, and let LAN mode absorb party traffic (zero cloud cost).

## 4. Failure modes

| Failure | Detection | User impact | Mitigation |
|---------|-----------|-------------|------------|
| Room actor crash | health check, clients stall | one room freezes | restart, rehydrate from Redis/Postgres, clients resync |
| Redis failover | connection errors | brief control outage | retry, fall back to Postgres reads |
| SFU crash | ICE disconnected | audio stops | rejoin another SFU; playback position preserved |
| TURN down | ICE failures spike | restrictive NATs cannot connect | multiple TURN regions; TCP/443 fallback |
| Transcode backlog | queue age alert | uploads stay `processing` | autoscale workers; cap concurrent uploads |
| Provider API outage | 5xx from provider | remote tracks unplayable | mark item, skip, continue room |
| Clock drift on a client | drift reports | that listener off-beat | re-estimate offset, resync |
| Host disconnect (LAN) | WebSocket close | room ends | clear message; cloud rooms migrate host |
| Chat flood | rate limiter | UI spam | slow mode, mute, kick |
| Upload abuse | size/rate limits | storage cost | quotas per room/account |

## 5. Degradation ladder

```text
full quality (WebRTC 128k, sync p95 < 40ms)
  → lower bitrate (96k, then 64k) on poor uplink
  → HLS fallback (2–4 s latency, still synced to timeline)
  → progressive download
  → local cache replay
  → pause with a clear message (never silent failure)
```

Announce degradation with a badge, not an error dialog. Music should keep playing whenever possible.

## 6. Backpressure and limits

- **Bounded everything**: room members (100), queue per member (5), queue total (200), uploads per
  room (concurrent 2), chat rate (1/2 s), join attempts (10/min/IP).
- **Reject early with a typed error**; never queue unbounded work.
- **Upload quotas** per room per day; large files rejected before transfer where possible.
- **SFU subscriber cap** per process; new rooms routed to a less loaded process.

## 7. Host migration (cloud rooms)

- Heartbeat every 5 s; missing 3 → host considered gone.
- Promotion order from [07](07-roles-and-hierarchy.md); the room actor performs the change and
  broadcasts.
- Playback continues; the new host inherits control. No audio interruption, because the media plane is
  independent of who holds the capability.

## 8. Region strategy

- **One region per room**, chosen at creation (closest to the host).
- Cross-region listeners pay 100–200 ms RTT; broadcast sync still works because it is timeline-based,
  but the jitter buffer grows.
- No multi-region failover in v1: a region outage ends its rooms (documented, not hidden).
- TURN nodes in more regions than SFUs — cheap and it fixes the long tail of connectivity.

## 9. Observability

Metrics (per `docs/rust/16`):

```text
rooms_active, members_connected{room}
ws_reconnects_total, ws_message_latency_ms{type}
playback_sync_error_ms{room}            histogram from client reports
playback_stalls_total{room}
sfu_subscribers{process}, sfu_packets_lost_ratio
turn_allocations, turn_bytes
transcode_queue_age_seconds, transcode_failures_total
upload_bytes_total, upload_failures_total
```

Traces: one span per command (`queue.add`, `playback.play`) and one per media session setup.

Logs: room lifecycle, host changes, moderation actions, provider failures. Never log tokens or full
track metadata at info level.

## 10. Load and chaos testing

- **100 headless clients** in one room for an hour; assert sync p95 and stall count.
- **Network emulation**: 100–400 ms RTT, 1–5% loss, 1% reorder; assert the ladder engages.
- **Kill the SFU** mid-track; assert reconnect and resume under 5 s.
- **Pause Redis** for 30 s; assert control recovers without losing queue state.
- **Simulate a slow uploader** (1 Mbps) and a phone that backgrounds the tab.
- **Soak**: 24-hour room with rotating clients; watch memory growth in the actor and SFU.

## 11. Runbooks

| Alert | First action |
|-------|--------------|
| Sync error p95 > 150 ms for 10 min | check SFU packet loss, then client clock reports |
| Join failures > 5% | check TURN/ICE, region health, gateway 5xx |
| Transcode age > 10 min | scale workers, check ffmpeg failures |
| Room actor restarts > 3/hour | inspect panic logs, Redis latency |
| Egress anomaly | check for a room stuck forwarding to ghost members |

## 12. Checklist

- [ ] Each SLO has a dashboard panel and an alert.
- [ ] Capacity numbers are recorded and re-measured after changes.
- [ ] Every failure mode has a mitigation and, where user-visible, a UI state.
- [ ] All limits are enforced server-side with typed errors.
- [ ] Degradation is automatic, logged, and visible as a badge.
- [ ] Host migration is tested by killing the host.
- [ ] Chaos tests run before each major release.

## Related

- [03](03-architecture.md) — failure domains
- [04](04-audio-pipeline-and-sync.md) — what sync error means and how it is measured
- [05](05-network-modes-and-offline.md) — capacity per network mode
- `docs/rust/16-observability-slos-and-incidents.md` — the generic practice
