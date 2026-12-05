# 01 · Product and scope

## 1. The problem

Listening together is a shared experience that software keeps fragmenting. A group in one room shares
a speaker; a group on a call cannot. Existing tools solve a slice each: Spotify Group Session only
works for Spotify subscribers; YouTube "watch together" has no real queue; voice calls add latency and
compress music badly. Nobody offers a neutral room where a mixed group — some on Spotify, some on
local files, some on YouTube — can share one queue and one moment.

## 2. Personas

| Persona | Context | Needs |
|---------|---------|-------|
| **Host** | living room, party, road trip | start a room in one tap, keep it running, control playback |
| **DJ** | one friend curates | add/reorder, see what is next, skip without a vote |
| **Listener** | joins by link or code | one tap to join, sound in sync, see the queue, vote |
| **Moderator** | larger room, 20–100 | remove abuse, mute, keep order without hijacking playback |
| **Provider user** | pays for Spotify/Apple/YouTube | use their own account and library, no extra subscription |

## 3. Modes of a room

A room runs hosted on the LAN (2–30), hosted in the cloud (2–100), as a remote room where everyone
plays on their own device, or hybrid. The mode is chosen per **track**, not per room: a room can
broadcast a local file and then hand a Spotify track to each listener's player.

What each mode may legally do — and therefore how well it can sync — is defined once in
[02 §1](02-content-modes-and-legal.md#1-the-core-distinction). The UI shows a badge per track,
because the experience differs.

## 4. Jobs to be done

1. "Start a room and get everyone in within 60 seconds."
2. "Everyone hears the same song at the same time, on their own device or one speaker."
3. "Anyone can add a song from their phone, without installing anything."
4. "The queue does not get hijacked; the host can always steer."
5. "When the internet drops, the music does not stop."
6. "I can use the service I already pay for, from inside this room."

## 5. Feature scope (MoSCoW)

### Must (MVP)

- Create room, join by 6-character code or link; display name; no account for LAN mode.
- Shared queue: add local file, reorder (host/DJ), remove own item, next/previous.
- Playback control: play, pause, seek, skip — propagated to everyone within 200 ms.
- Sync engine: clock offset estimation, scheduled start, drift correction, per-device output
  calibration.
- Local upload → transcode → shared library (Broadcast mode).
- Roles: owner, host, member; capability checks server-side.
- Reconnect and resume: refresh/network blip rejoins at the right position.
- PWA shell, works on iOS Safari and Android Chrome.

### Should (v1)

- Remote mode: Spotify and YouTube per-device playback with a "sync confidence" indicator.
- Vote-to-skip, fair round-robin queue option.
- Chat + reactions (ephemeral).
- HLS fallback for listeners who cannot use WebRTC.
- Host migration when the host leaves (cloud mode).
- LAN host binary with a QR code and self-signed TLS.

### Could (v1.x)

- Apple Music (MusicKit), SoundCloud, Tidal, Deezer link/remote support.
- Room history and "play again".
- Sleep timer, crossfade (broadcast only), equaliser.
- 100-listener rooms with moderation tools and slow mode.
- TV/big-screen display mode.

### Won't (for now)

- Re-streaming DRM content. Never.
- Offline downloads of provider content.
- Public discoverable rooms, follower graphs, ads.
- Native iOS/Android apps (a thin Tauri/Capacitor wrapper is a later option).
- Music recognition, lyrics, recommendations (could integrate later).

## 6. Non-goals that keep the design small

- **No social feed.** Rooms are shared by link, not published.
- **No persistent personal library in MVP.** Files belong to a room; accounts can adopt them later.
- **No transcoding per listener.** One encode per source, forwarded to everyone.
- **No mixing.** We forward streams; we do not mix a "radio" in the cloud.
- **No DRM circumvention, ever.** This is both an ethical and a product boundary.

## 7. Success metrics

| Metric | Target (v1) |
|--------|-------------|
| Join time (click → sound) | < 3 s on LAN, < 5 s cloud |
| Room setup time (host) | < 30 s |
| Remote-mode sync confidence | shown per track; never silently wrong |
| Listener drop rate | < 0.5% per hour |

Engineering SLOs (sync error, stalls, reconnect, CPU) live in
[09 §1](09-reliability-scale-and-cost.md#1-slos) so product targets and service targets do not drift
apart.

## 8. Constraints that shape everything

- **Browsers cannot capture other apps' audio.** No Spotify/YouTube rip. This is why Remote mode
  exists ([02](02-content-modes-and-legal.md)).
- **Audio output latency differs per device**, especially Bluetooth. Calibration is mandatory for
  "same room" quality ([04](04-audio-pipeline-and-sync.md)).
- **WebRTC and microphone access require a secure context** (HTTPS or localhost). LAN mode therefore
  ships TLS, not plain HTTP ([05](05-network-modes-and-offline.md)).
- **Mobile browsers suspend background tabs.** A listener switching apps may be paused by the OS;
  Media Session API mitigates but does not eliminate this ([06](06-clients-and-device-capabilities.md)).
- **Egress is the dominant cloud cost** at 100 listeners × 128 kbps ([09](09-reliability-scale-and-cost.md)).

## 9. What "done" looks like for v1

A group of ten, in three cities, on mixed devices (two iPhones, three Androids, a laptop, a TV
browser), joins one room from a link. Six of them use Spotify accounts; four upload local files. They
hear the same songs in order, within 80 ms of each other, for an hour, with one person reconnecting
after a tunnel. The host skips a track; everyone responds in under a second. Nobody installs an app.

## Related

- [02](02-content-modes-and-legal.md) — why two playback modes exist
- [04](04-audio-pipeline-and-sync.md) — what the sync targets mean physically
- [07](07-roles-and-hierarchy.md) — roles referenced in the feature list
- [11](11-roadmap-risks-and-decisions.md) — phases that deliver this scope
