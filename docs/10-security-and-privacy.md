# 10 · Security and privacy

The threat model is unusual: mostly anonymous guests, a shared audio stream, user uploads, and
third-party provider tokens. Design for abuse from the first public room.

## 1. Identity

| Context | Identity | Notes |
|---------|----------|-------|
| LAN host | display name only | no accounts; the host machine is trusted |
| Cloud room, guest | display name + device-held session | no email required |
| Cloud room, account | OAuth (email, Google, Apple) | needed for history, moderation, provider links |

- **Guests get a random session token** bound to the room, short-lived, revocable.
- **Accounts are optional**; never force sign-up to listen.
- **Provider tokens** (Spotify/Apple/YouTube) are stored encrypted, per user, and never in room state.

## 2. Room access

- **Codes**: 6–8 characters from an unambiguous alphabet (Crockford base32). ~30 bits for 6 chars.
- **Rate-limit joins** per IP, per code, and globally; lock a code after repeated failures.
- **Signed links** for cloud rooms: `?t=<token>` with expiry and a room-scoped claim.
- **Rotate** the code/link to evict lurkers; old links stop working immediately.
- **Do not leak existence**: a wrong code returns the same error whether the room is absent or
  private.
- **Capacity is enforced** at join, not at the WebSocket handshake (avoid holding sockets for rooms
  that are full).

## 3. Authorisation

- Every command checks a **capability**, server-side ([07](07-roles-and-hierarchy.md)).
- **Never trust** `member_id`, `role`, `room_id`, or `user_id` from the client beyond identification;
  look them up from the session.
- **Object scope**: a session for room A cannot read room B's assets, queue, or chat, even with a
  guessed id.
- **Asset URLs are signed** and short-lived; a leaked URL expires.

## 4. Uploads

- **Size cap** enforced during transfer, not after (`413` when exceeded).
- **Type sniffing**, not just the `Content-Type` header or extension; reject mismatches.
- **Duration cap**; reject a 40-hour FLAC before transcoding.
- **Malware scan** (ClamAV or a scanning service) before the asset becomes playable.
- **Filename sanitisation**: never use the client's filename as a storage key; generate ids.
- **Metadata**: keep title/artist/artwork; strip paths, device names, GPS from EXIF in artwork.
- **Quota** per room/account per day.
- **Report + takedown** flow for infringing uploads ([02](02-content-modes-and-legal.md)).

## 5. Web risks

| Risk | Control |
|------|---------|
| XSS via track titles, display names, chat | render as text; sanitise; CSP with no inline scripts |
| CSRF on REST mutations | SameSite cookies or bearer tokens; require `Origin` |
| Clickjacking | `frame-ancestors` CSP, `X-Frame-Options` |
| Mixed content | HTTPS only; HSTS |
| Open redirect | allowlist return URLs |
| Chat flooding | rate limit, slow mode, length cap |
| Enumeration | uniform errors, rate limits, random codes |

CSP baseline: `default-src 'self'; media-src 'self' blob: https://cdn.example; connect-src 'self' wss://...; img-src 'self' https: data:`.

## 6. Transport and storage

- **TLS everywhere**, including the LAN host (self-signed with a fingerprint in the QR).
- **WebRTC is encrypted** (DTLS-SRTP) by construction; do not disable it.
- **Encrypt provider tokens at rest** with a KMS-managed key; decrypt only in the request that uses
  them.
- **Encrypt backups**; restrict restore access; log restores.
- **No audio at rest beyond the room's library**; delete assets when the room closes, per policy.

## 7. Privacy

- **Data minimisation**: display name, room membership, uploader id. No contact book, no location.
- **No listening history by default**; opt-in for accounts, with a visible off switch.
- **IP addresses**: kept briefly for abuse and legal requests; document the retention (e.g. 30 days).
- **Analytics**: aggregate counts only; no per-user track profiling.
- **Deletion**: account deletion removes personal data and transfers/ closes owned rooms; retention
  exceptions (legal holds, takedown records) are stated.
- **Minors**: rooms are general-audience; if you target under-13, additional consent rules apply. In
  v1, require 13+ in the terms.

## 8. Moderation and abuse

- **Report** endpoint with a ticket id; reporter identity kept private.
- **Blocklist** for accounts and, for guests, device/session fingerprints (weak, but raises cost).
- **Moderator tools** are audited; abuse of mod power is a support issue with a log to inspect.
- **Emergency kill switch**: owner can close a room instantly; platform staff can disable a room or an
  asset.
- **Rate limits** on room creation per IP/account to stop resource exhaustion.

## 9. Legal-facing controls

- **Uploader attestation** at upload time (checkbox + terms version + timestamp), stored in the audit
  log.
- **Takedown workflow**: disable asset → notify owner → record → repeat-infringer policy.
- **Provider compliance**: respect each provider's terms (no caching, no ad blocking, no re-streaming);
  a provider may require attribution or branding.
- **Terms of service and privacy policy** drafted before public launch, not after.

## 10. Operational security

- Secrets in a managed store; never in the repo, image, or client bundle.
- **Least privilege** for service accounts; separate keys per environment.
- **Dependency auditing** in CI (`cargo audit`, `cargo deny`, `npm audit`), pinned lockfiles.
- **Admin access** via SSO with MFA; all admin actions logged.
- **Incident response**: a contact, a channel, and a rule for notifying affected users.

## 11. Checklist

- [ ] Every command checks a capability server-side.
- [ ] Guests get scoped, expiring sessions; assets are signed per room.
- [ ] Codes are random, rate-limited, rotatable, and errors do not leak existence.
- [ ] Uploads are size/type/duration checked, scanned, and quota-limited.
- [ ] CSP, CSRF protection, and HTTPS/HSTS are configured.
- [ ] Provider tokens are encrypted and never logged.
- [ ] Retention and deletion are documented and implemented.
- [ ] Report/takedown flow exists with an audit trail.
- [ ] Admin actions are audited and protected by MFA.

## Related

- [02](02-content-modes-and-legal.md) — rights, takedowns, provider terms
- [07](07-roles-and-hierarchy.md) — capability model
- [08](08-data-model-and-protocol.md) — commands and scoping
- `docs/rust/11-security-and-trust-boundaries.md` — generic hardening rules
