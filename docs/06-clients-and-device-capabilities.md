# 06 · Clients and device capabilities

"Any device with a browser" is close to true, but each platform has holes. This document is the
honest capability map so the UI never promises something the platform cannot do.

## 1. Browser matrix

| Capability | Chrome/Edge desktop | Android Chrome | iOS Safari | Firefox | Notes |
|------------|--------------------|----------------|------------|---------|-------|
| Web Audio + scheduling | yes | yes | yes | yes | core of sync |
| WebRTC (`RTCPeerConnection`) | yes | yes | yes | yes | secure context required |
| Opus decode | yes | yes | yes | yes | universal |
| Native HLS | no | no | yes | no | use `hls.js` elsewhere |
| `getUserMedia` (mic/line-in) | yes | yes | yes | yes | needs HTTPS + permission |
| `getDisplayMedia` (tab audio) | yes (tab audio) | no | no | partial | desktop only; never for redistribution |
| Media Session (lock screen) | yes | yes | yes | partial | background controls |
| Screen Wake Lock | yes | yes | 16.4+ | no | keep screen on in a party |
| PWA install | yes | yes | "Add to Home Screen" | partial | iOS has no full PWA install |
| Background audio | yes | yes (with notification) | **limited** | yes | see §3 |
| EME (DRM) | yes | yes | yes (Apple's EME, not Widevine) | yes | provider players need it; codec support differs |

## 2. Autoplay policy

Every browser blocks audio without a user gesture. Therefore:

- The **join screen always has a "Join and listen" button** that performs the first
  `AudioContext.resume()`.
- A room that starts before the user interacts shows "Tap to hear" — never silently plays nothing.
- After the first gesture, scheduled starts work without further interaction.

## 3. Background and lock screen

This is where "listen on your phone" gets messy:

- **iOS Safari suspends Web Audio and WebRTC when the tab is backgrounded or the screen locks.** An
  `<audio>` element with a Media Session can continue, but a WebRTC `MediaStream` generally cannot.
- **iOS 16.4+ exposes `navigator.audioSession.type = "playback"`**, which marks Web Audio as media
  (it plays through the silent switch). Worth setting, but WebKit has open reports of `AudioContext`
  still being suspended in the background, so it is an improvement, not a guarantee.
- **Android Chrome** keeps audio alive with a media notification, but the tab can still be killed under
  memory pressure.
- **Mitigation:** for listeners who want background/locked playback, prefer the **HLS fallback** played
  through an `<audio>` element with `MediaSession` metadata (title, artist, artwork, play/pause
  handlers). The stream is slightly later but survives the lock screen.
- **Never claim** "keeps playing with the screen off" on iOS in WebRTC mode.

## 4. Audio capture on a phone

What the user can actually add:

| Source | Mechanism | Reality |
|--------|-----------|---------|
| Local file (MP3/M4A/FLAC) | `<input type="file">` + chunked upload | works everywhere; the main path |
| Microphone / line-in | `getUserMedia({ audio: true })` | live only; needs permission and HTTPS |
| Another app's audio | **not possible** | browsers cannot capture other apps |
| Tab audio (desktop) | `getDisplayMedia({ audio: true })` | desktop Chrome/Edge only; not for redistribution |
| System audio (desktop) | via tab capture only | not portable |

This is why the product's "bring my music" flow is **upload a file** or **connect a provider**, never
"capture what is playing".

## 5. Provider SDKs per platform

| Provider | SDK | Where it works | Blocker |
|----------|-----|----------------|---------|
| Spotify | Web Playback SDK | Chrome, Firefox, Safari — desktop and mobile, per Spotify's docs | Premium required (mobile-only plans excluded); iOS needs `activateElement()` for autoplay; **policy forbids synchronizing playback** |
| Spotify | Connect API | any browser (controls another device) | needs an active Spotify device |
| YouTube | IFrame Player API | all modern browsers, inline on iOS | ads, region blocks, autoplay rules |
| Apple Music | MusicKit JS | Safari, Chrome (with developer token) | Apple Music subscription |
| SoundCloud | Widget API | all browsers | limited catalogue, own ads |
| Tidal/Deezer | partner APIs | varies | partnership required |

**Design consequence:** on iOS, Spotify listeners cannot use the in-page SDK. Offer: (a) Broadcast
mode for licensed content, (b) "Open in Spotify" plus approximate sync, or (c) Apple Music via
MusicKit. Show the limitation at the point of adding a track, not after pressing play.

## 6. Upload pipeline (client side)

```text
pick file → read tags (title/artist/artwork) → validate type & size
   → request upload session (REST) → PUT chunks (resumable, parallel 2–4)
   → server transcodes → track becomes `processing` → `ready`
   → queue.add with asset_id
```

- **Resumable**: chunked upload with an offset; a phone losing signal mid-upload resumes.
- **Client-side validation** is UX, not security: the server re-checks MIME by sniffing, size, and
  duration.
- **Progress and cancel** are required; uploads on mobile data are slow and users need control.
- **Show processing state** in the queue; never let a `processing` track be played.

## 7. PWA details

- **Manifest** with name, icons, `display: standalone`, theme colour, `start_url` pointing at the last
  room.
- **Service worker**: cache the shell and static assets; never cache audio ranges or API responses.
- **Update flow**: new version available → prompt to reload between tracks, not mid-song.
- **Storage**: IndexedDB for room snapshot and calibration; quota is limited, so cache only metadata.

## 8. Native wrapper (later option)

A Tauri or Capacitor shell buys:

- mDNS discovery on the LAN,
- reliable background audio and lock-screen control,
- certificate trust for the LAN host,
- Bluetooth output latency APIs.

It costs app-store review, signing, and two more release pipelines. Only build it after the web
product proves demand, and only for the pieces the web cannot do.

## 9. Accessibility and inclusion

- Every control keyboard-reachable, labelled, and focus-visible.
- Announce track changes and sync status via `aria-live` (politely, not on every tick).
- Respect `prefers-reduced-motion` for animations (visualiser, transitions).
- Do not encode sync state by colour alone; pair with text ("in sync", "1.2 s behind").
- Support large text and portrait layouts; a party phone is used one-handed.

## 10. UI states that must exist

| State | What the user sees |
|-------|--------------------|
| Joining | room name, member count, "tap to listen" |
| Buffering | subtle spinner, "catching up" |
| In sync | small dot + optional latency detail in diagnostics |
| Behind (remote) | "+0.8 s" badge, "resync" button |
| Reconnecting | banner, music continues from cache if possible |
| Host left (LAN) | clear modal: room ended |
| Unplayable for you | track marked, room continues |
| Ad break (remote) | "ad on your account", no fake sync |

## 11. Checklist

- [ ] First audio requires an explicit tap; nothing autoplays muted.
- [ ] iOS limitations are visible before the user hits them.
- [ ] Background playback path (HLS + Media Session) exists and is documented.
- [ ] Upload is resumable, cancellable, and shows processing state.
- [ ] Provider add-flow checks platform support and says why when unsupported.
- [ ] Service worker never caches audio or API responses.
- [ ] All controls are keyboard and screen-reader accessible.

## Sources

- Spotify Web Playback SDK — browser/platform support and Premium requirement:
  <https://developer.spotify.com/documentation/web-playback-sdk>
- Spotify SDK quick start — policy notes and `activateElement()` on mobile:
  <https://developer.spotify.com/documentation/web-playback-sdk/quick-start/>
- WebKit bug 231105 — `AudioContext` stops when Safari is backgrounded:
  <https://bugs.webkit.org/show_bug.cgi?id=231105>
- WebKit bug 261554 — `AudioContext` suspended in background despite `audioSession.type = playback`:
  <https://bugs.webkit.org/show_bug.cgi?id=261554>
- Web Audio `outputLatency` (not reliable on all platforms):
  <https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency>
- MDN, Media Session API (background/lock-screen controls):
  <https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API>

## Related

- [04](04-audio-pipeline-and-sync.md) — why output latency differs per device
- [05](05-network-modes-and-offline.md) — secure context and LAN joining
- [07](07-roles-and-hierarchy.md) — what each role can do in the UI
- [10](10-security-and-privacy.md) — upload validation and token handling
