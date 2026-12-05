# 14 · Feature catalog

What M0 actually ships, what it should add next, and what it must not add. The inventory was read
from `m0/web/` and `m0/src/`; the recommendations were checked against current platform guidance
(2025–2026). Sources are numbered in §6.

Two conventions:

- The client has **eight** tabs (`web/tabs.js`). Document 13 still describes four. This catalog
  follows the code, not the older prose.
- No code changed to write this. Recommendations are proposals, not commitments.

## 1. Status, size, priority

| Term | Meaning |
|---|---|
| `shipped` | In the client or server today, reachable by hand. |
| `partial` | Present but bounded: browser-limited, memory-only, or one path only. |
| **S** | ≤ 1 engineer-day, no protocol or route change. |
| **M** | 2–5 days, or one protocol/route addition. |
| **L** | > 1 week, or a new subsystem. |
| **P0** | Before a room is opened to strangers. |
| **P1** | Next release; removes a real failure or exclusion. |
| **P2** | Opportunistic; only if the budget in §4 allows. |

## 2. Implemented inventory

### 01 Player

| Feature | What ships | Status |
|---|---|---|
| Room transport | play/pause, seek, ±10 s, previous/next, stop; commands are room-scoped | shipped |
| Repeat / shuffle | local modes: off → all → one, and shuffle; `aria-pressed` state | shipped |
| Volume / mute | 0–100 slider, mute toggle, persisted per device | shipped |
| Sleep timer | cycles off → 15 → 30 → 45 → 60 → 90 min, countdown readout | shipped |
| Queue | in-memory list, "Up next", play/remove, titles from file names | partial — lost on reload |
| File loading | file picker + drag-and-drop, decode in the browser; audio never uploaded | shipped |
| Missing file | keeps the room title, states "Missing on this device", offers Open file | shipped |
| Mini player | fixed transport on every tab except Player | shipped |
| Keyboard | Space/K, ←/→, M, S, R, `?` help sheet; ignored while typing | shipped |
| Media Session | metadata, playback state, position, action handlers; on/off pref | shipped |
| Output delay | applies a device delay so sound leaves the speaker on the room clock | shipped |

Not in this tab: queue persistence, crossfade, gapless playback, playback speed, loudness
normalisation (see §3).

### 02 Library

| Feature | What ships | Status |
|---|---|---|
| Summary instruments | tracks, runtime, size, decoded audio | shipped |
| Filter | case-insensitive title filter | shipped |
| Sort | queue order, title, duration | shipped |
| Reorder | Up/Down per row | shipped |
| Row actions | play, remove; current row marked | shipped |
| Clear | clears the device queue and decoded buffers | shipped |
| Drop target | audio files drop straight into the library | shipped |

Not in this tab: persistence, playlists, folder import, artist/album metadata, duplicate detection,
missing-file relocation (see §3).

### 03 Room

| Feature | What ships | Status |
|---|---|---|
| Invite link | origin-aware link, Copy | shipped |
| QR | generated locally by a vendored module loaded on idle; no third-party image | shipped |
| Share | native share sheet, copyable invite message | shipped |
| LAN switch | rewrites the link to the host's LAN address | shipped |
| Join by code | six-character input, normalises case, spaces, dashes; inline error | shipped |
| Create / leave | New room; leave to a new room | shipped |
| Roster | nicknames, device ids, presence | shipped |
| Recent rooms | last 12 joined rooms, reopenable | shipped |

Not in this tab: host/roles, room lock, listen-only join, approval, kick, per-room retention
controls (see §3).

### 04 Network

| Feature | What ships | Status |
|---|---|---|
| Summary | connection state, health, latency, clock RTT | shipped |
| Device facts | page origin, socket URL, online, effective type, downlink, clock offset | shipped |
| LAN facts | host, LAN address, addresses from `/api/network` | shipped |
| Actions | copy diagnostics, open LAN address, force reconnect | shipped |
| Hotspot guidance | explains the no-internet LAN path | shipped |
| Log | timestamped network events, `aria-live="polite"` | shipped |
| Reconnect | `700 · 2^n` for five tries, then a fixed 15 s retry; **no jitter** | partial |
| Offline handling | online/offline listeners update the log and readouts | partial — does not pause retries or retry on visibility |

Not in this tab: mDNS/WebRTC discovery (impossible from a browser), a liveness timeout on the
existing 1 s clock ping, per-peer RTT (see §3).

### 05 Devices

| Feature | What ships | Status |
|---|---|---|
| Output presets | wired 0 ms, Bluetooth 200 ms, smart speaker 150 ms, custom 0–1000 ms | shipped |
| Output routing | `AudioContext.setSinkId()` plus a device list when the browser supports it | partial — Chromium desktop only [3][4] |
| Tap calibration | four taps, median offset, stored | shipped |
| Test tone | plays a short tone through the current output chain | shipped |
| EQ | three bands, ±12 dB | shipped |
| Mono downmix | folds stereo to mono | shipped |
| Wake Lock | screen lock toggle, released when switched off | partial — not re-acquired on `visibilitychange` [7] |
| Media Session | mirror of the Player preference | shipped |
| Reduce motion | toggles a class that removes transitions and animation | partial — does not follow the OS setting on first load [31] |
| Readouts | sample rate, `baseLatency`, stored calibration | shipped |

Not in this tab: measured `outputLatency`, automatic compensation, per-output profiles, L/R
channel test (see §3).

### 06 Sound

| Feature | What ships | Status |
|---|---|---|
| Instruments | drift, offset, RTT, listener count | shipped |
| Clock state | revision, correction, rate, leader, output delay | shipped |
| Skew control | 0–300 ms manual slider | shipped |
| Event log | clock and correction events | shipped |
| Diagnostics | copyable text behind the Network tab | shipped |

Not in this tab: measured output latency, drift history, A/B sync test, automatic correction policy
tuning (see §3).

### 07 Social

| Feature | What ships | Status |
|---|---|---|
| Friends | add by nickname or device id, dedupe, presence, invite, remove | shipped |
| Sharing history | local, newest 50, clear | shipped |
| Privacy | anonymous mode suppresses identity, new shares, rooms and sessions | partial — memory/session only |

Not in this tab: consent to be added, block/report, reactions, chat (see §3).

### 08 Settings

| Feature | What ships | Status |
|---|---|---|
| Identity | nickname (32 chars), device id, new device identity | shipped |
| Anonymous mode | hides name/device from the room; stops new local writes | shipped |
| Export | JSON download of store, library metadata and room code | shipped |
| Local sessions | newest 30, listed and clearable | shipped |
| Cache | local-data and decoded-audio sizes; clear audio | shipped |
| History | clear sharing history | shipped |
| Reset | reset all local data | shipped |

Not in this tab: import/restore, schema version in the export, server-side deletion request,
retention statement (see §3).

### Server (not a tab)

| Feature | What ships | Status |
|---|---|---|
| Multi-room | in-memory registry, 500 rooms, 100 members each | shipped |
| Codes | six characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`; normalised joins | shipped |
| History | optional, 200 entries, anonymous redaction; token-protected read | shipped |
| Network API | `/api/network`, `/health`; static JS with `no-cache` | shipped |
| Origin check | none on the WebSocket upgrade | absent |
| Rate limiting | none on create, join or history | absent |
| Security headers | no CSP, nosniff, referrer or frame policy | absent |

## 3. Recommended additions

Each row states the smallest useful version. "Tab" is where the user meets it; server-only work is
marked **Server**. Risks are the reason to say no, or the condition that makes it safe.

### A. Security and privacy

| # | Addition | What / why | S/M/L | Pri | Tab | Risk |
|---|---|---|---|---|---|---|
| A1 | WebSocket origin allowlist | Reject an upgrade whose `Origin` does not match the served origin (or a configured LAN origin). A browser always sends it; a missing header means a non-browser client. | S | **P0** | Server | Reverse proxies and LAN hostnames disagree; make the allowlist env-driven and log rejects, do not guess. |
| A2 | Join/create rate limit | Per-IP token bucket on create and join, plus a global ceiling; `429` with `Retry-After`. Six characters are ~30 bits [25]; 500 live rooms give ~1 in 2.1 M per blind guess, which is hours unthrottled and months at 10/min. | S | **P0** | Server | Shared NAT and schools lock out together; keep the per-IP budget separate from the global one, and never lock a room code. [26][28] |
| A3 | Strict CSP + headers | `script-src 'self'` (there is no inline script), `style-src 'self' 'unsafe-inline'` until inline styles are extracted, `img-src 'self' data:`, `media-src blob:`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`. Add nosniff, `Referrer-Policy: no-referrer`, COOP. | S | **P0** | Server | `Permissions-Policy` must keep `microphone=(self)`: `setSinkId` uses it to reveal output labels [3]. Do not add `speaker-selection=()`. |
| A4 | Uniform join failure | Same status, body and timing for unknown, malformed and full-room codes. Stops code probing and room enumeration. | S | P1 | Server | Early validation still leaks a little timing; acceptable once A2 is in place. |
| A5 | Server history deletion | Token-protected `DELETE` for one room's history, plus a documented default retention (room close = delete). Export exists; deletion does not. | S | P1 | Server | The admin token is one shared secret. Rotate it, log use, and keep it off the public origin. |
| A6 | Export schema + import | Add `schema: 1` and an Import path that validates before writing; the payload already covers store, library metadata and room code. "Right to portability" is only real if the file can come back. [22][23] | M | P1 | Settings | Schema drift; validate every field and refuse unknown versions rather than half-restoring. |
| A7 | Consent to be added | A friend add by nickname should not silently create a mutual presence edge. Add a pending state or make friends one-way. | M | P1 | Social | Adds UI and state; nickname collisions make impersonation easy until this exists. |
| A8 | Code length only when needed | Keep six characters. Move to seven only above ~10,000 concurrent rooms; do not add a prefix before then. | S | P2 | Server | Longer codes cost read-aloud UX for a risk that rate limiting already covers. [25] |

### B. Synchronisation and audio

| # | Addition | What / why | S/M/L | Pri | Tab | Risk |
|---|---|---|---|---|---|---|
| B1 | Jittered reconnect + liveness | Replace the `700 · 2^n` ladder and fixed 15 s retry with base 700 ms, full jitter, cap 30 s, reset on open, immediate retry on `online` and `visibilitychange`. Turn the existing 1 s clock ping into a liveness check: if no pong arrives for 5 s, close and reconnect. | S | **P0** | Network | Jitter prevents a reconnect stampede; a shorter liveness window costs battery on mobile. The ping already exists, so this is mostly client-side. |
| B2 | Measured output latency | Read `baseLatency + outputLatency`, display it, and use it as the default instead of a fixed 200 ms Bluetooth preset. `outputLatency` is Baseline 2025 [1][2]; total audible latency is the sum. | M | P1 | Devices | The estimate moves and can be wrong on some routes. Clamp to 0–300 ms and let tap calibration override. |
| B3 | `getOutputTimestamp()` in Sound | Compare the audio clock to `performance.now()` to measure the real output path instead of inferring it from RTT. | M | P2 | Sound | Noisy on suspended contexts; only sample while playing. |
| B4 | Sleep fade-out | Fade 2–5 s before the timer pauses, with a "fade" preference. Abrupt silence at 90 minutes is the complaint. | S | P2 | Player | A fade must not move the room position; it is a local gain ramp only. |
| B5 | Crossfade | Optional 0–6 s local crossfade at track boundaries. | M | P2 | Player | Conflicts with a shared position; only safe when one device owns the transition, and it must be off by default. |
| B6 | Gapless playback | Dual-buffer the next decoded track so album joins do not gap. | L | P2 | Player | Large client work and another clock edge; defer until queue persistence ships. |
| B7 | Loudness normalisation | Per-track gain from a lightweight analysis pass, applied locally. | M | P2 | Devices | Extra decode CPU and a change in what users expect; make it opt-in. |

### C. Accessibility and platform

| # | Addition | What / why | S/M/L | Pri | Tab | Risk |
|---|---|---|---|---|---|---|
| C1 | Finish the tab pattern | Roles, `aria-selected`, `aria-controls`, roving `tabindex` and ←/→ already work, and every panel has `tabindex="0"`. Add Home/End and state which activation model is intended (APG automatic or manual). [13][14] | S | P1 | All | Auto-activation is fine only because panels preload; do not add lazy panels without revisiting. |
| C2 | Follow the OS motion setting | Initialise the reduce-motion pref from `prefers-reduced-motion: reduce`; keep the manual override. | S | P1 | Devices | A stored `false` must not override an OS `reduce`; treat "never set" as unset. [31] |
| C3 | Announce state changes | `role="status"` for connection, track and sleep changes; keep the toast polite and do not double-announce. | S | P1 | All | Chatty live regions are worse than silence; announce transitions, not counters. |
| C4 | Target size and contrast audit | WCAG 2.2 AA needs 24×24 px targets and 3:1 non-text contrast. The palette is close: muted `#6b6b64` on paper is ≈5.0:1 and red `#d81e05` ≈4.8:1, but disabled, placeholder and hover states need measuring. [15][17][18] | S | P1 | All | The red-on-ink hover inverts contrast; check it rather than assuming. |
| C5 | Redundant status text | Pair the live dot and colour with a word (`live`, `reconnecting`); do not rely on red alone. | S | P1 | All | Mostly shipped in the masthead; extend to Network health. |
| C6 | PWA app shell | Manifest + service worker that precaches the HTML and app modules only; network-first for `/api`, never cache audio or the WebSocket. Version the cache and show an update prompt. [29][30] | M | P1 | Settings | Service workers need a secure context: HTTPS or localhost. Plain-HTTP LAN will not get offline support. A stale shell is worse than no shell without an update path. |
| C7 | Install and share target | Installable icon and a share target that accepts a room link. | M | P2 | Settings | Share-target payload varies by OS; validate the code and fall back to the join field. |
| C8 | Captions | No spoken content ships today, so there is nothing to caption. If voice announcements or a host mic arrive, live captions and a WebVTT track become **P0** for that feature. | — | P2 | — | Do not add a caption UI for music; it would be decoration. |

### D. Light product features

| # | Addition | What / why | S/M/L | Pri | Tab | Risk |
|---|---|---|---|---|---|---|
| D1 | Persist queue + resume | Store track metadata and the last position; re-decode on demand and state "missing" when a file is gone. Reload currently loses the queue. | M | P1 | Library | Files cannot be persisted without permission; store handles/metadata, not blobs. |
| D2 | Room lock / listen-only | Host sets a lock or a listen-only role; join requires approval, or a listener joins with playback following the room and no transport control. | M | P1 | Room | Roles are the start of a permission system; keep it to two states and no accounts (see doc 07). |
| D3 | Reactions | Ephemeral, rate-limited reactions relayed with the room state, never persisted. | S | P2 | Room | Abuse surface; cap rate, no free text, no history. |
| D4 | Queue voting | Upvote the next track; the leader still owns the transition. | M | P2 | Library | Tie-breaking and spam; require one vote per device and show the count. |
| D5 | Favourites / recently played | Local-only stars and a 20-item recent list, reusing the session store. | S | P2 | Library | Storage growth; cap and prune. |
| D6 | Diagnostics file | Download the Network/Sound log as JSON with the same redaction as anonymous export. | S | P2 | Network | Logs can contain LAN addresses and nicknames; redact by default. |
| D7 | Folder import | `webkitdirectory` to add a folder in one gesture. | S | P2 | Library | Browser support is Chromium/Safari only; keep the file picker as the baseline. |
| D8 | Track metadata | Read artist/album/duration from tags when the browser exposes them. | M | P2 | Library | Parsing cost and inconsistent tags; never block playback on metadata. |

Deliberately **not** recommended: room chat (main abuse surface), accounts/OAuth (adds a data
controller and a password surface), server-side library storage (breaks "audio never leaves the
device"), and WebRTC/mDNS discovery (browsers cannot browse the LAN; QR and code are the supported
path [9]).

## 4. The "keep it light" budget

The promise is a browser client that starts fast, works on a phone, and stores nothing it does not
need. Every addition must fit one of the first two lanes.

| Lane | Allowed | Examples | Ceiling |
|---|---|---|---|
| **Client-only** | State, UI, local persistence, feature detection | D1, D3, D5, D6, B4, C1–C5 | No new network round trip on boot; no new dependency over ~10 kB. |
| **Server, small** | One route or one check; in-memory state | A1–A5, B1, D2 | No database, no queue, no background worker. |
| **Avoid** | New subsystem or new data category | Accounts, chat, audio relay/SFU, cloud library, native wrapper | Revisit only with a product decision recorded in doc 11. |

### Performance budget

| Item | Now | Budget | Rule |
|---|---|---|---|
| Critical JS | ≈40 kB across the app modules | ≤60 kB | No framework; keep ES modules and split by tab, not by vendor. |
| QR chunk | ≈52 kB, fetched on idle | ≤55 kB | Never on the critical path; keep the local vendor copy. |
| Boot work | TTFB 1 ms, DOM interactive 6 ms, load 21 ms on loopback | LCP < 1.0 s on a mid-range phone | Do not decode audio or render the QR before first paint. |
| Audio in cache | none | none | Service worker precaches shell only; audio stays in memory or blobs. |
| Server state | in-memory, 500 rooms × 200 history entries | unchanged | Persistence is a product decision, not a default. |

Two rules keep the budget honest:

1. **Feature-detect, then fall back.** `setSinkId`, Wake Lock, Media Session and the Network
   Information API all have gaps [3][4][6][7][8]. The control must still render, disabled with a
   reason, not disappear.
2. **Measure before adding.** A row in §3 is not done until the Network/Sound readout shows the
   change it claims. If it cannot be measured, it is decoration.

## 5. Roadmap

Ordered by risk removed per day of work, not by novelty.

| Phase | # | Item | Pri | Size | Exit criterion |
|---|---|---|---|---|---|
| **M0.1 — before strangers** | A1 | WS origin allowlist | P0 | S | An upgrade from a foreign origin is refused and logged. |
| | A2 | Join/create rate limit | P0 | S | 429 with `Retry-After`; shared NAT can still join. |
| | A3 | CSP + security headers | P0 | S | No CSP violation on boot; `setSinkId` still lists outputs. |
| | B1 | Jittered reconnect + liveness | P0 | S | A killed socket recovers in < 5 s; a background tab recovers on focus. |
| | A4 | Uniform join failure | P1 | S | Unknown and full codes are indistinguishable. |
| **M0.2 — next release** | B2 | Measured output latency | P1 | M | Devices shows `baseLatency + outputLatency`; Bluetooth default is derived, not hard-coded. |
| | D1 | Persist queue + resume | P1 | M | Reload restores order and position; missing files are named. |
| | A5 | Server history deletion | P1 | S | One token call erases a room's history; retention is documented. |
| | A6 | Export schema + import | P1 | M | Export → reset → import restores identity, friends and sessions. |
| | C1–C5 | Accessibility completion | P1 | S | Tabs pass the APG keyboard table; AA contrast and 24 px targets verified. |
| | C6 | PWA app shell | P1 | M | Airplane mode reloads the shell and shows a clear offline state; no audio cached. |
| **M1 — growth** | D2 | Room lock / listen-only | P1 | M | A locked room admits only approved devices; a listen-only join cannot seek. |
| | A7 | Friend consent | P1 | M | No mutual presence without acceptance. |
| | D3 | Reactions | P2 | S | Rate-limited, ephemeral, absent from history. |
| | D4 | Queue voting | P2 | M | One vote per device; leader transition unchanged. |
| | B4/B5 | Sleep fade + crossfade | P2 | S/M | Fade is local; crossfade defaults off. |
| | B3 | `getOutputTimestamp` readout | P2 | M | Sound shows measured output delay against the clock. |

## 5a. Shipped in M0.1 (2026-12-05)

| # | Item | Where |
|---|---|---|
| A1 | WebSocket origin check; `COMMONWAVE_ALLOWED_ORIGINS` for proxies/LAN names | `src/guard.rs` |
| A2 | Per-IP (20 burst, 1 per 2 s) and global (300 burst, 50/s) join buckets, `429` + `Retry-After`; `COMMONWAVE_TRUST_PROXY` | `src/guard.rs` |
| A3 | CSP, nosniff, `no-referrer`, frame deny, COOP, Permissions-Policy (`microphone=(self)` kept) | `src/server.rs` |
| A5 | `DELETE /api/rooms/{code}/history`; empty rooms (and their history) deleted after 10 min; constant-time token check | server |
| — | Fix: empty rooms were never removed, so 500 used codes locked the server forever | `src/rooms.rs` |
| A6 | Export `schema: 1` + validated import | Settings › Data |
| B1 | Full-jitter reconnect (0.25–30 s), 5 s liveness, retry on focus/online | client |
| B2 | Measured `baseLatency + outputLatency`, "Use measured delay"; L/R channel test | Devices › Output |
| B4 | Sleep fade (last 5 s, separate gain node) | Devices › Tone |
| C1–C3 | Sub-tabs with APG keys; OS reduced motion; announced reactions | all |
| C6 | Network-first service worker for the shell only; manifest + icon | `web/sw.js` |
| D1, D5, D7 | Queue names survive reload (missing until reopened); favourites, recent; folder import | Library |
| D2 | Host (longest present), lock, listen-only, remove member — server-enforced | Room › Host |
| D3 | Word reactions (6 fixed), 0.7 s throttle, never recorded | Player |
| D6 | Diagnostics JSON download (logs omitted in anonymous mode) | Network |
| X2/X3/X12 | Presence line from coarse self-reports (drift bucketed to 50 ms, sent only on change); "anonymous · not recorded" | Room › People |
| X6, X7 | A–B loop on the room timeline; 10-band EQ with presets and a −1 dBFS limiter | Player, Devices › Tone |
| F2–F8 | Dark/auto theme, large text, high contrast, ⌘K palette, waveform seek with hover time, undo toast (U), page-wide drop | all |

| UX round 3 | Bottom tab bar + More on phones; first-run guide; sync meter; coverage "N of M have this file"; reaction burst; ID3 titles/artist/album; lock-screen artwork; mini-player swipes; haptics; empty states with actions; Sound merged into Network › Sync; `theme-color` follows theme; System/Light/Dark picker; volume + EQ per output; LAN address in invites | client |
| Round 4 | Shared room queue with votes (counts only, voters never sent); gapless hand-over at an exact server time + crossfade 3/6/12 s; Auto output delay from `getOutputTimestamp`; M4A/FLAC tags; gzip/br compression; module preload; Android share target; rooms restored by the host after a server restart (no server storage); optional LAN HTTPS (`--features tls`) | server + client |
| Round 5 | Soft rounded design (cards instead of rules, pill tabs/chips, bolder type, equal-width tabs); gradient QR with rounded dots; device-to-device file transfer (WebRTC, server relays only the handshake, owner confirms); per-socket message budget (40 burst, 8/s); leavers' votes dropped; new leader advances if the old one left at a track end; Ogg/Opus tags | server + client |
| Round 6 | Streaming links in remote mode: YouTube, YouTube Music and SoundCloud play in each device's official embed, synced by seeking (YouTube measured ≈70 ms apart); no third-party script in the page (postMessage only); iPhone silent-switch fix (`audioSession.type = 'playback'`) and tap-anywhere audio unlock. Spotify/Apple Music excluded: their terms forbid synced playback | client + CSP |

Storage added per device: queue names (≤ 300 × id/title/duration), 100 favourite ids, 20 recent
ids, ten EQ integers, five flags and at most four output profiles (volume + ten bands). No audio, no new server state beyond policy and status per live room.

## 6. Sources

Platform and audio

1. MDN, *AudioContext.outputLatency* — Baseline 2025 — https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency
2. W3C, *Web Audio API 1.1* — `baseLatency`, `outputLatency`, `getOutputTimestamp` — https://www.w3.org/TR/webaudio/
3. Chrome for Developers, *Change the destination output device in Web Audio* (`setSinkId`, Chrome 110) — https://developer.chrome.com/blog/audiocontext-setsinkid
4. MDN, *AudioContext.setSinkId()* — limited availability, secure context — https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/setSinkId
5. web.dev, *Synchronize audio and video playback on the web* — https://web.dev/articles/audio-output-latency
6. MDN, *Media Session API* — https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API
7. MDN, *Screen Wake Lock API* — https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API
8. MDN, *Network Information API* — https://developer.mozilla.org/en-US/docs/Web/API/Network_Information_API
9. Bluetooth SIG, *Introduction to LE Audio* (A2DP 100–200 ms; LE Audio 20–30 ms) — https://www.bluetooth.com/wp-content/uploads/2025/01/Introduction-to-LE-Audio-2.0.pdf
10. audioXpress, *Ultra-Low Latency Audio Transmission Over Bluetooth LE Audio* (2025) — https://audioxpress.com/article/wireless-audio-ultra-low-latency-audio-transmission-over-bluetooth-le-audio
11. Bluetooth SIG, *Improving latency with LE Audio* — https://www.bluetooth.com/blog/improving-latency-and-broadening-audio-horizons-with-le-audio/
12. SoundGuys, *Understanding Bluetooth codecs* (SBC 150–300 ms; LC3 ≈50 ms real world) — https://www.soundguys.com/understanding-bluetooth-codecs-15352

Accessibility

13. W3C WAI-ARIA APG, *Tabs Pattern* — https://www.w3.org/WAI/ARIA/apg/patterns/tabs/
14. MDN, *ARIA: tablist role* — https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/tablist_role
15. W3C, *WCAG 2.2* — https://www.w3.org/TR/WCAG22
16. W3C WAI, *Understanding 2.4.11 Focus Not Obscured (Minimum)* — https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html
17. W3C WAI, *Understanding 1.4.11 Non-text Contrast* — https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast
18. W3C WAI, *WCAG 2.2 Quick Reference* (1.4.3, 2.5.8) — https://www.w3.org/WAI/WCAG22/quickref/

Security and privacy

19. OWASP, *Content Security Policy Cheat Sheet* — https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html
20. web.dev, *Mitigate XSS with a strict CSP* — https://web.dev/articles/strict-csp
21. W3C, *Content Security Policy Level 3* — https://www.w3.org/TR/CSP3/
22. European Commission, *Information for individuals — GDPR rights* — https://commission.europa.eu/law/law-topic/data-protection/information-individuals_en
23. ICO, *Right to data portability* — https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-data-portability
24. EDPB, *2025 Coordinated Enforcement Action: right to erasure* — https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf

Room codes, rate limits, product patterns

25. *6 characters, 32 symbols, 3 rooms a minute* — collision and entropy arithmetic — https://dev.to/succday/6-characters-32-symbols-3-rooms-a-minute-the-arithmetic-behind-account-less-room-codes-3p6b
26. central-city-code, *Join links* — uniform 404s, per-IP and global join budgets — https://github.com/centralcity-ai-org/central-city-code/blob/main/docs/JOIN_LINKS.md
27. signal-fish-server, *Rooms and lobbies* — 32-symbol alphabet, capped namespace — https://github.com/Ambiguous-Interactive/signal-fish-server/blob/main/docs/concepts/rooms-and-lobbies.md
28. OWASP, *Authentication Cheat Sheet* — rate limits and lockout — https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
29. MDN, *Service Worker API* — https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
30. web.dev, *Learn PWA* — https://web.dev/learn/pwa/
31. MDN, *prefers-reduced-motion* — https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion

## Related

- [04 · Audio pipeline and sync](04-audio-pipeline-and-sync.md) — the clock and latency numbers the UI shows
- [05 · Network modes and offline](05-network-modes-and-offline.md) — LAN, HTTPS and reconnect policy
- [10 · Security and privacy](10-security-and-privacy.md) — the baseline this catalog hardens
- [11 · Roadmap, risks and decisions](11-roadmap-risks-and-decisions.md) — what is deliberately out of scope
- [13 · Swiss design system](13-swiss-design-system.md) — the visual and interaction contract
