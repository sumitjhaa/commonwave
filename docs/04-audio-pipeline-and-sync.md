# 04 · Audio pipeline and sync

This is the part that determines whether the product feels magic or broken. Two separate problems:

1. **Latency** — how long from the host's intent to sound in ears.
2. **Sync error** — how far apart listeners are from each other.

Latency can be 300 ms and still feel instant if everyone is 300 ms behind together. Sync error is what
people notice.

## 1. The pipeline

```text
file/asset ──► decode ──► Opus encode (48 kHz, 20 ms frames, 128 kbps)
                                 │
                                 ▼
                          SFU forwards RTP to N listeners
                                 │
                    ┌────────────┴────────────┐
                    ▼                         ▼
             jitter buffer (120–400 ms)   LL-HLS fallback (2–4 s)
                    │
                    ▼
             decode → Web Audio scheduled output
```

- **One encode per source.** Never per listener.
- **20 ms frames** balance packet overhead against loss resilience. Opus in-band FEC plus NACK
  recovers most single-packet loss without an audible gap.
- **Stereo 128 kbps** is transparent enough for music; 96 kbps is acceptable on mobile data.
- **DTX off for music** (silence suppression saves bandwidth but causes level pumping on music).

## 2. Clock synchronisation

Every client estimates its offset from the server using the standard four-timestamp exchange:

```text
client → server: t0
server receives: t1        (server clock)
server replies:  t2
client receives: t3

offset ≈ ((t1 - t0) + (t2 - t3)) / 2
rtt    = (t3 - t0) - (t2 - t1)
server_now(client) = local_now + offset
```

Practical rules:

- **Keep the sample with the lowest RTT.** Offset error is bounded by RTT/2; a lucky fast round trip is
  a better estimate than an average of slow ones.
- Re-measure every 10–30 s, keep a rolling window of the best 8 samples, apply a slow EMA to avoid
  jitter in the correction itself.
- **Never jump the audio on a clock correction.** Adjust the *scheduling* of the next start, or nudge
  the rate (below).

```rust
#[derive(Debug, Clone, Copy)]
pub struct ClockSync { offset_ms: f64, best_rtt_ms: f64, samples: u32 }

impl ClockSync {
    pub fn observe(&mut self, t0: f64, t1: f64, t2: f64, t3: f64) {
        let rtt = (t3 - t0) - (t2 - t1);
        if rtt < 0.0 { return; }                       // bogus sample
        if self.samples == 0 || rtt <= self.best_rtt_ms * 1.25 {
            let offset = ((t1 - t0) + (t2 - t3)) / 2.0;
            let a = if self.samples == 0 { 1.0 } else { 0.2 };
            self.offset_ms = self.offset_ms * (1.0 - a) + offset * a;
            self.best_rtt_ms = if self.samples == 0 { rtt } else { self.best_rtt_ms.min(rtt) };
            self.samples += 1;
        }
    }

    pub fn server_now(&self, local_ms: f64) -> f64 { local_ms + self.offset_ms }
}
```

Target: **offset error under 10 ms** on a stable connection. That leaves room for jitter and output
latency differences.

## 3. Scheduled start

The server never says "play now". It says "item X is at position P, and the room's timeline started at
server time T".

```text
client position_at(server_now) = (server_now - T) + P
```

- **Lead time**: 800–1500 ms between the command and `T`, so every client can fetch, decode and
  pre-roll. On a LAN, 300–500 ms is enough.
- Clients schedule the first buffer with `AudioContext`:

```ts
const startAt = ctx.currentTime + (targetServerMs - serverNow()) / 1000;
source.start(startAt, offsetSeconds);
```

- **Everyone schedules against the same T**, so differences are only clock-offset error plus output
  latency — not arrival time.

## 4. Drift correction

After playback starts, each client measures its actual position against the timeline:

```text
drift = actual_position_ms - expected_position_ms
```

| Drift | Action |
|-------|--------|
| < 20 ms | ignore (below perception for music) |
| 20–250 ms | nudge `playbackRate` by ±1–3% until corrected, then restore 1.0 |
| 250–600 ms | seek quietly (only if the track has a quiet moment, else accept briefly) |
| > 600 ms | hard resync: seek, show a brief "syncing" indicator |
| persistent | treat as clock problem: re-estimate offset |

Rate nudging is inaudible at ±2% for most material and avoids the click of a seek. Never correct by
pausing — a pause is more noticeable than 100 ms of drift.

## 5. Output latency calibration (the Bluetooth problem)

Wireless audio adds latency the browser does not report reliably. Measured averages across phones:
SBC ≈ 308 ms, aptX ≈ 316 ms, LDAC ≈ 324 ms, AAC ≈ 369 ms, with up to ~90 ms of variation between
devices; other benches put SBC at 150–250 ms and AAC at 190–240 ms. Only low-latency codecs supported
at **both** ends get near wired (aptX LL ≈ 40 ms, LC3 ≈ 50 ms). Two people on different earbuds will
be audibly apart even with a perfect clock, which is why calibration exists.

Calibration flow:

1. The room plays a short click track (or the host taps "calibrate").
2. Each listener taps the screen on the beat (3–5 taps).
3. The median tap offset becomes that device's **output offset**, stored locally.
4. Playback scheduling subtracts the offset: `start_at -= output_offset`.

For Broadcast mode this aligns the *perceived* sound, not the buffers. For Remote mode it can only
align the start command, since the provider controls buffering.

Also: **two speakers in one physical room** create an echo. Recommend headphones, or a "single speaker"
mode where only the host's device outputs audio and others mute.

## 6. Late join and reconnect

- A joiner receives the snapshot with `item`, `offset_ms`, `started_at_server_ms`, and `revision`.
- It computes the current position, seeks a fresh buffer there, and fades in over ~150 ms.
- **Gap handling**: fetch 3–5 s before the current position so the decoder has history; a codec
  without pre-roll produces artifacts.
- **Reconnect** after a drop: same path, plus `since_revision` so the client can replay missed state
  changes instead of guessing.

## 7. Gapless and pre-buffering

- When the current item has < 5 s left, the client pre-fetches and pre-decodes the next item.
- On Broadcast, the SFU switches the published source at the boundary; clients receive a
  `track.changed` event with the new timeline and keep their buffer.
- **Crossfade** is optional and broadcast-only; it must be applied server-side so everyone hears the
  same fade, not per-device.

## 8. Latency budget (what "no delay" actually means)

| Stage | LAN | Cloud |
|-------|-----|-------|
| capture/read + encode | 20–30 ms | 20–30 ms |
| network one way | 2–10 ms | 30–80 ms |
| SFU forward | 2–5 ms | 5–20 ms |
| client jitter buffer | 60–120 ms | 120–300 ms |
| decode + output | 20–40 ms | 20–40 ms |
| **total** | **~100–200 ms** | **~200–450 ms** |

Sync error is a different number: **10–40 ms** typical, because everyone shares the timeline. Publish
both numbers honestly in the UI if needed; users feel sync, not latency.

## 9. Remote mode (Spotify/YouTube) constraints

- Each provider has its own load time, ads, and seek granularity (Spotify ~100–300 ms, YouTube
  variable).
- **Provider policy comes first.** Spotify's SDK policy says not to synchronize its content, so those
  items are a handoff to each listener's own player, not a scheduled start. See
  [02 §5](02-content-modes-and-legal.md#5-remote-mode-design-rules).
- Where alignment *is* permitted, we can only synchronise **start commands**, then measure and report
  drift. Practical target: **within 300–800 ms**, with a visible "sync confidence" badge.
- If a listener's provider stalls or plays an ad, the room does not wait; that listener catches up or
  is marked behind.

This is why Broadcast exists: exact sync requires owning the bytes.

## 10. Fallback ladder

1. **WebRTC/SFU** — primary, lowest latency.
2. **LL-HLS** — 2–4 s latency, cheap, works through any proxy; sync via program-date-time plus a rate
   correction.
3. **Progressive download** (HTTP range requests) — last resort, no live edge; sync to timeline by
   seeking.
4. **Local cache** — if the listener already fetched the asset, play from cache and sync to the
   timeline; no network needed mid-track.

Each step is automatic and logged; the UI shows a small "quality" indicator rather than an error.

## 11. Measuring sync in production

- Each client reports, every 10 s: estimated offset, drift, buffer depth, stall count, output offset.
- The server aggregates p50/p95 sync error per room — this is the primary quality metric
  ([09](09-reliability-scale-and-cost.md)).
- A synthetic canary client joins a room on a schedule and asserts sync error, so regressions are
  caught without users.

## 12. Test plan for sync

- **Virtual clock**: unit-test the offset estimator and drift controller with injected timestamps and
  jitter distributions.
- **Network simulation**: `tc netem` (Linux) or a browser proxy adding 50–400 ms delay, 1–5% loss,
  reordering.
- **100 fake clients** (headless Chromium) joining one room, reporting drift; assert p95 < 80 ms.
- **Chaos**: kill the SFU, pause Redis, drop a client for 10 s, move a client between Wi-Fi and LTE.

## Sources

- NTP-style offset estimation (four timestamps, min-RTT sample): RFC 5905, §8:
  <https://www.rfc-editor.org/rfc/rfc5905>
- Web Audio `AudioContext` scheduling (`start(when)`):
  <https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/start>
- Web Audio `outputLatency` / `baseLatency`:
  <https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency>
- Bluetooth codec latency measurements (SoundGuys, four phones):
  <https://www.soundguys.com/android-bluetooth-latency-22732>
- Bluetooth codec latency overview (Habr measurements):
  <https://habr.com/en/articles/456182>
- aptX Low Latency design target (~40 ms):
  <https://www.qualcomm.com/products/features/aptx>

## Related

- [03](03-architecture.md) — where the media controller sits
- [05](05-network-modes-and-offline.md) — RTT and NAT realities
- [06](06-clients-and-device-capabilities.md) — browser audio constraints
- [09](09-reliability-scale-and-cost.md) — SLOs derived from these numbers
