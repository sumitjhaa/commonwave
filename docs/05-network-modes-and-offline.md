# 05 · Network modes and offline

The product promise includes "with or without Wi-Fi or internet". That decomposes into four real
situations, each with different physics and different limits.

## 1. The four modes

| Mode | Path | Needs internet? | Max practical size | Notes |
|------|------|-----------------|--------------------|-------|
| **Cloud room** | client → our gateway/SFU | yes | 100 | default |
| **LAN host** | clients → host machine on same subnet | no | ~30 (host CPU/AP) | host runs the binary |
| **Hotspot** | clients → host laptop via phone hotspot | no (local only) | ~10–15 | phone is only the router |
| **Direct pair** | two browsers, P2P | no, if signaling is manual | 2 | QR/SDP exchange, no server audio |

"Two people without internet" is mode 3 or 4. "100 people" is mode 1. Be explicit in the UI about
which one you are in.

## 2. Why plain HTTP on a LAN is not enough

`getUserMedia` (microphone/line-in), service workers, and the Audio Session API require a **secure
context**: HTTPS, `localhost`, or `file://` (MDN). `RTCPeerConnection` on insecure origins varies by
browser and is not something to rely on. Plain `http://192.168.1.23:8080` is therefore not a
supported LAN mode; the host serves HTTPS with a one-time certificate trust.

Therefore LAN mode must ship:

- a **self-signed certificate** generated on first run, with the fingerprint in the QR code;
- a one-time browser trust screen ("Advanced → Proceed"), documented in the UI;
- or a native wrapper (Tauri/Capacitor) that owns the network stack and avoids the browser's secure
  context rules.

Do not promise "just open the IP" — it will not work for WebRTC.

## 3. Discovery and joining

Browsers cannot do mDNS/NSD discovery. Options, in order of usability:

1. **QR code** on the host screen: `https://192.168.1.23:8443/j/AB12CD#fp=sha256:...`.
2. **Short code** typed into the hosted app (if internet exists) or into the LAN page.
3. **`hostname.local`** works on Apple devices and some Linux/Windows setups via Bonjour; use as a
   convenience, never as the only path.
4. **Manual IP** shown on the host, for the determined.

Signal that a room is LAN-only (no cloud dependency) in the join screen, so people do not expect to
join from outside the network.

## 4. NAT, STUN, TURN

- **Same subnet**: host candidates connect directly; no STUN/TURN needed. This is why LAN mode is
  reliable.
- **Different networks (cloud rooms)**: ICE with STUN discovers the public mapping; symmetric NATs and
  corporate firewalls require **TURN relay**. Budget for it: TURN egress is real bandwidth.
- **TURN over TCP/443** for networks that block UDP; costs latency, saves the session.
- **Never assume UDP works.** Hospital Wi-Fi, hotels, and some carriers block it.

```text
ICE candidate priority: host > server-reflexive (STUN) > relay (TURN)
connection: direct if possible, relay if necessary, fail with a clear message if neither
```

## 5. Bandwidth

Per listener, Broadcast mode:

| Quality | Bitrate | Per hour |
|---------|---------|----------|
| Opus stereo 128 kbps | 16 KB/s | ~58 MB |
| Opus stereo 96 kbps | 12 KB/s | ~43 MB |
| HLS AAC 128 kbps | 16 KB/s | ~58 MB |

- 100 listeners × 128 kbps = **12.8 Mbps** egress from the SFU per room, continuously.
- A mobile listener on a 5 Mbps connection is fine; on 1 Mbps, cap at 64–96 kbps.
- **Upload from the host** is only needed in LAN mode (the host serves); in cloud mode the host uploads
  once and the SFU fans out.

## 6. Hosting on a laptop (LAN mode)

Requirements:

- Same subnet as listeners (or a hotspot they all join).
- Wired ethernet preferred; Wi-Fi AP client limits apply (a cheap router may cap at 20–30 clients).
- CPU: Opus encode for one stream is trivial; forwarding to 30 clients is mostly memory bandwidth.
- Power: disable sleep; show a "keep this open" warning.
- Firewall: allow the chosen port; macOS/Windows will prompt on first run.

Capacity guidance: a modern laptop handles 30 listeners of one 128 kbps stream comfortably; the Wi-Fi
access point, not the CPU, is usually the limit.

## 7. Hosting on a Raspberry Pi

- Works for ~10–20 listeners at 96–128 kbps over wired ethernet.
- Use a USB ethernet adapter if the Pi shares its single NIC with Wi-Fi.
- Prefer the Pi as an SFU + HTTP host; do not transcode FLAC on it during a party.
- SD card wear: put the SQLite DB on a USB SSD if the room runs for hours.

## 8. No network at all (two phones)

There is no way for two browsers to connect without *some* transport. Options:

- **Phone hotspot + host laptop** — the practical answer.
- **Direct WebRTC with manual signaling**: one phone displays a QR containing its SDP offer; the other
  scans, produces an answer QR; both paste. Works on the same hotspot with host candidates, no
  internet. Clunky but genuinely offline.
- **Native app with mDNS** — later, if demand exists ([06](06-clients-and-device-capabilities.md)).

A phone alone cannot host a server (no background server, no inbound ports). Say so in the docs rather
than shipping a broken "host on your phone" button.

## 9. Offline-first web app

- **Service worker** caches the app shell and assets, so joining a LAN room works after the first load.
- **Room state is in memory + IndexedDB**: a refresh reconnects to the LAN host and resyncs.
- **No fonts/CDN dependencies at runtime** for LAN mode; bundle everything (self-hosted, no external
  calls), or the app will hang on a captive portal.
- **Captive portals** intercept HTTP and break TLS; detect (`fetch` a known local endpoint) and tell
  the user to dismiss the portal.

## 10. Failure ladder for connectivity

Transport degradation (WebRTC → TURN → LL-HLS → progressive → local cache) is defined once in
[09 §5](09-reliability-scale-and-cost.md#5-degradation-ladder) so the thresholds and the UI badge stay
in one place. The music should not stop because the transport changed.

## 11. Reconnect policy

- Exponential backoff with jitter: 0.5 s, 1 s, 2 s, 4 s, capped at 15 s.
- On reconnect: send `join` with `last_revision`; server returns a snapshot if the client is too far
  behind, or a diff of `state.changed` events.
- **Resume at the current timeline position**, not where the client left off. The room moved on.
- If the client was the host in LAN mode, the room is gone when the host is gone — warn prominently.

## 12. Checklist per mode

**Cloud**
- [ ] ICE with STUN + TURN; UDP and TCP/443 paths tested.
- [ ] Region chosen per room; RTT shown in diagnostics.
- [ ] CDN for HLS; signed URLs for assets.

**LAN**
- [ ] HTTPS with a self-signed cert and fingerprint in the QR.
- [ ] No external asset requests (fonts, CDNs) at runtime.
- [ ] Port and firewall instructions shown before the room starts.
- [ ] Sleep prevention / "keep this open" warning.

**Hotspot**
- [ ] Test with the phone's own data off, to prove no hidden internet dependency.
- [ ] Cap listeners at a tested number (10–15), not an aspirational one.

**Offline pair**
- [ ] Manual signaling documented; QR fallback if the camera is unavailable.
- [ ] Clear copy: "this mode is for two people, no internet".

## Sources

- MDN, secure contexts (HTTPS, localhost, `file://`):
  <https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts>
- MDN, `getUserMedia` secure-context requirement:
  <https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia>
- MDN, features restricted to secure contexts (service workers, wake lock, screen capture):
  <https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts/features_restricted_to_secure_contexts>
- W3C, Secure Contexts:
  <https://www.w3.org/TR/secure-contexts>
- WebKit bug 198277 (Web Audio is "ambient" and stops on iOS in the background):
  <https://bugs.webkit.org/show_bug.cgi?id=198277>

## Related

- [03](03-architecture.md) — deployment shapes
- [04](04-audio-pipeline-and-sync.md) — jitter and latency under these conditions
- [06](06-clients-and-device-capabilities.md) — secure context and mobile limits
- [09](09-reliability-scale-and-cost.md) — capacity per mode
