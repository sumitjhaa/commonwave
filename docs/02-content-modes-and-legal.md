# 02 · Content modes and legal reality

> This is an engineering plan, not legal advice. The rules below are the constraints engineers must
> design within; a lawyer must confirm them for each launch territory.

## 1. The core distinction

There are exactly two ways sound reaches a listener:

| | **Broadcast** | **Remote** |
|---|---|---|
| Who decodes | the room's media server → everyone | each listener's own device/service |
| What we handle | the audio bytes | metadata, queue, play/pause/seek commands |
| Legal posture | we are streaming a work → **we need rights** | the user plays what they already pay for; we never touch the audio |
| Sync | sample-accurate | best-effort (100–800 ms) |
| Content | owned, licensed, Creative Commons, public domain, user's own recordings | Spotify, Apple Music, YouTube Music, Tidal, SoundCloud, Deezer |

**Broadcast is the only mode that can deliver "no delay, perfectly together"** — and it is also the
only mode that creates streaming liability. Remote mode is legally clean but cannot be sample-perfect,
because every provider has its own buffering, ads and seek behaviour.

## 2. Per-source capability matrix

| Source | Metadata | Playback control | Audio we may forward | Practical integration |
|--------|----------|------------------|----------------------|------------------------|
| **Local file (user upload)** | from tags | full (we own the stream) | **yes, if the user has the rights** | upload → transcode → Broadcast |
| **Spotify** | Web API (search, playlists) | Web Playback SDK (Premium; mobile-only plans excluded), Connect API | **no** | Remote handoff: each device plays in its own player; the SDK's policy notes say **do not synchronize Spotify content** |
| **YouTube / YouTube Music** | Data API / oEmbed | IFrame Player API | **no** | Remote: embed player per device; ads break sync |
| **Apple Music** | MusicKit JS | MusicKit playback | **no** | Remote: MusicKit per device, Apple subscription |
| **SoundCloud** | public API | Widget API | **no** | Remote: widget per device |
| **Tidal / Deezer** | partner APIs | limited | **no** | Remote or link-only |
| **Bandcamp** | no public API | none | **no** | Link-only: show track, user opens it |
| **Internet radio / podcasts** | RSS | HLS/ICY stream | depends on licence | Broadcast only if the stream licence permits |

Design consequence: **the queue item stores a `mode`, not a URL.** A Spotify item is
`{ mode: Remote, provider: Spotify, provider_track_id }`; a local item is
`{ mode: Broadcast, asset_id }`.

## 3. What we must never do

- Ripping, downloading, decrypting, or caching provider audio.
- Capturing tab/system audio and re-streaming it to others. (Capturing is technically possible on some
  desktop browsers; doing it to redistribute is exactly the prohibited act.)
- Stripping or blocking ads to keep sync.
- Re-hosting provider content in our library.
- Circumventing region or account restrictions.
- Presenting Remote mode as if it were sample-accurate.

Violating any of these turns the product into a piracy tool, which ends the product and exposes the
operator personally. The engineering plan treats this as a hard constraint, not a policy toggle.

## 4. Licensing paths for Broadcast

In rough order of effort:

1. **User-owned content only.** The uploader attests they own the rights (their own recordings, bought
   DRM-free files, CC licences). Add an explicit checkbox and a report button; keep the audit trail.
   Lowest friction, smallest catalogue, viable for private rooms.
2. **Creative Commons / public-domain catalogue.** Curate a built-in library (Jamendo, Free Music
   Archive, ccMixter) so a room can start with zero uploads.
3. **Collective licensing** (per territory): mechanical + public-performance licences from collecting
   societies, or a service that already holds them. This is a commercial negotiation, not an API.
4. **Direct deals with labels/distributors.** Only at real scale.

For every path: **private rooms are not automatically exempt.** "Public performance" can include
streaming to a group, depending on jurisdiction. Territory matters. Get written advice.

## 5. Remote mode: design rules

- **One provider per listener, never a shared account.** Each device authenticates as its own user.
- **Policy beats cleverness.** Spotify's Web Playback SDK quick start lists "Do not synchronize
  Spotify content" among its policy notes, alongside "Spotify content may not be broadcasted". So a
  Spotify item is a **handoff**, not a synchronized start: we show what is playing, give a one-tap
  "play on my device", and report drift rather than hiding it. Where a provider's terms do permit
  alignment, the server announces a wall-clock start and each device starts itself.
- **Ads are part of the provider's experience.** If an ad plays, that listener is behind; the UI says
  "ad break" instead of pretending sync. No ad blocking.
- **Unavailable content is normal.** Region blocks, removed tracks, free-tier restrictions. Mark the
  item `unplayable for you` and let the room continue.
- **Provider auth tokens stay on the device or in our encrypted store**, never in the room state.

## 6. Uploads (Broadcast input)

- **Accept**: MP3, M4A/AAC, FLAC, WAV, OGG/Opus. Cap at e.g. 200 MB and 2 hours.
- **Transcode once** to a canonical Opus (48 kHz stereo, 128 kbps) for streaming, keep the original for
  download if the owner allows.
- **Verify ownership**: checkbox + terms + a per-room audit log (who uploaded what, when).
- **Scan** for malware and for obviously infringing content (hash matching against a known-infringing
  list if one is available); quarantine on report.
- **Strip or preserve metadata deliberately**: keep title/artist/artwork; strip personal paths.

## 7. Notice-and-takedown

Minimum viable compliance:

- A public **report** endpoint and email, with a ticket id.
- **Takedown workflow**: disable the asset, notify the room owner, retain the record.
- **Repeat-infringer policy** for accounts.
- **Counter-notice** process where the law requires one.
- **Log retention** sufficient to answer a subpoena (uploader identity, timestamps, IP).

## 8. Privacy-adjacent choices

- **No listening history by default.** Rooms are ephemeral; what was played dies with the room unless
  the host opts into history.
- **Uploader identity** is stored (needed for takedowns) but never shown publicly without consent.
- **Provider tokens** are per-user, encrypted at rest, revocable, and never logged.
- **Analytics** aggregate only; no per-user track profiling in v1.

## 9. Decision summary

| Question | Answer |
|----------|--------|
| Can a room mix Spotify and local files? | Yes — per-track mode. |
| Can everyone hear Spotify in perfect sync? | No — and Spotify's developer policy tells integrators not to synchronize its content. Hand off to each user's player. |
| Can we cache provider audio to smooth playback? | No. |
| Can we stream a user's MP3 to 100 friends? | Only with a rights story; default to private rooms + attestation, and get advice. |
| What do we ship first? | Broadcast for owned/CC content; Remote for Spotify/YouTube. |

## Sources

- Spotify Web Playback SDK overview — Premium requirement, browser/platform support:
  <https://developer.spotify.com/documentation/web-playback-sdk>
- Spotify Web Playback SDK quick start — policy notes ("Do not synchronize Spotify content",
  "Spotify content may not be broadcasted"):
  <https://developer.spotify.com/documentation/web-playback-sdk/quick-start/>
- Spotify Web API / Connect documentation:
  <https://developer.spotify.com/documentation/web-api>
- YouTube IFrame Player API:
  <https://developers.google.com/youtube/iframe_api_reference>
- Apple MusicKit JS:
  <https://developer.apple.com/documentation/musickitjs>

## Related

- [01](01-product-and-scope.md) for the modes as product features
- [04](04-audio-pipeline-and-sync.md) for why Remote cannot be sample-accurate
- [10](10-security-and-privacy.md) for tokens, takedowns and retention
- [11](11-roadmap-risks-and-decisions.md) for the legal risk entry
