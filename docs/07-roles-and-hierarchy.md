# 07 · Roles and hierarchy

A room of 100 needs order without bureaucracy. Use a small set of roles, a capability model underneath,
and let the queue policy decide how democratic the room is.

## 1. Roles

| Role | Who | Purpose |
|------|-----|---------|
| **Owner** | created the room (or pays for it) | delete room, transfer ownership, set limits |
| **Host** | runs the session | play/pause/seek/skip, reorder, promote, kick |
| **Co-host / DJ** | trusted curator | add/reorder/remove, skip within policy |
| **Moderator** | keeps order | mute, remove messages, kick guests, slow mode |
| **Member** | joined with an account or link | add tracks, vote, chat |
| **Guest** | joined by code, no account | listen, maybe vote (room setting) |

Roles are **assigned per room**, not globally. The same person can be host in one room and guest in
another.

## 2. Capabilities (the real model)

Roles are bundles; the server checks capabilities, never role names.

| Capability | Owner | Host | DJ | Mod | Member | Guest |
|------------|:-----:|:----:|:--:|:---:|:------:|:-----:|
| `room.delete` | ✓ | | | | | |
| `room.settings` | ✓ | ✓ | | | | |
| `room.transfer` | ✓ | | | | | |
| `playback.control` | ✓ | ✓ | ✓* | | | |
| `playback.seek` | ✓ | ✓ | | | | |
| `queue.add` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓/– |
| `queue.reorder` | ✓ | ✓ | ✓ | | | |
| `queue.remove_any` | ✓ | ✓ | ✓ | | | |
| `queue.remove_own` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `member.kick` | ✓ | ✓ | | ✓ | | |
| `member.mute` | ✓ | ✓ | | ✓ | | |
| `chat.send` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `chat.delete_any` | ✓ | ✓ | | ✓ | | |
| `vote.skip` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓/– |

\* DJ can skip/pause when the room policy is `dj` or `jukebox`; not when it is `host-only`.

Rules:

- **Check on the server, per command.** The client's UI hiding a button is convenience, not security.
- **Deny by default**: unknown capability or unknown role → reject.
- **Broadcast capability changes** so every client updates its UI from the same source of truth.
- **Audit** every privileged action (who, what, when) — needed for moderation disputes and takedowns.

## 3. Queue policies

The room chooses how power is distributed:

| Policy | Who controls playback | Who adds | Feel |
|--------|----------------------|----------|------|
| **host** | host only | everyone | a curated radio |
| **dj** | host + DJs | DJs + host | a party with a DJ booth |
| **jukebox** | anyone may skip with a vote | everyone | a shared iPod |
| **round-robin** | host | everyone, fair turns | no one dominates the queue |

Details:

- **Fair queue:** each member has a turn slot; a member's second track goes after everyone's first.
  Prevents one person adding 20 songs.
- **Vote skip:** threshold = `max(2, ceil(active_members * 0.5))` for small rooms, or a fixed
  percentage for large ones. Host skip is immediate. Votes reset per track and expire with it.
- **Queue cap:** e.g. 5 pending items per member, 200 per room. Reject with a clear error.
- **Ordering:** manual order (host) or automatic (fair). Never let a client reorder optimistically
  without server confirmation — two hosts reordering at once must converge.

## 4. Hierarchy edge cases

| Event | Rule |
|-------|------|
| Host leaves (cloud) | ownership passes to the highest-ranked present member: co-host → mod → earliest member; announce it |
| Host leaves (LAN) | room ends (the host *is* the server); show a clear message |
| Owner deletes room | immediate close; members see "room closed" |
| Two hosts promoted | allowed; all playback commands are ordered by the room actor |
| Member kicked | cannot rejoin for the room's lifetime unless unbanned by host |
| Room code leaked | host can rotate the code and invalidate old links |
| 100th member joins | additional joins get "room full"; host can raise cap up to 100 |
| Account deleted | rooms owned are transferred or closed; audit retained per policy |

## 5. Moderation tools

Minimum for a 100-person room:

- **Slow mode**: one message per N seconds per member.
- **Mute** (chat only) and **kick** (room), with reason recorded.
- **Delete message** (mod), **clear chat** (host).
- **Report track/message** → moderation queue with the asset and uploader id.
- **Ban list** per room (by account, or by device fingerprint for guests).
- **Rate limits** on joins, adds, and messages; abuse should cost the abuser, not the room.

## 6. Chat and reactions

- Ephemeral by default; no history after the room closes (privacy, and it keeps the design small).
- **Length and rate limits**; strip control characters; render as text, never HTML.
- **Reactions** (one-tap emoji) are cheaper than messages and better for a party.
- **No direct messages** in v1 — it invites abuse with no moderation capacity.

## 7. Invitations

| Method | Security | Use |
|--------|----------|-----|
| 6–8 char code | medium; rate-limited joins | LAN and casual rooms |
| Signed link with expiry | high; revocable | cloud rooms |
| QR code | same as the link it encodes | in-person |

Codes must be **random, not sequential**, and join attempts rate-limited per IP and per code
([10](10-security-and-privacy.md)).

## 8. What we deliberately do not build

- Custom role editors (capability bundles are fixed in v1).
- Per-song permissions.
- Nested groups or sub-rooms.
- Persistent "friends" lists.
- Anonymous public rooms.

Each adds a permission surface that is hard to reason about and easy to get wrong.

## 9. Testing permissions

- A **table-driven test** over (role, capability) → allowed/denied, run on the server.
- Property test: for any member, `kick` and `playback.control` are never granted to a guest.
- E2E: two browser sessions, one host one guest; assert the guest's skip is rejected by the server even
  when the client is modified to send it.

## 10. Checklist

- [ ] Capabilities are checked server-side for every command.
- [ ] Role bundles are documented in one table (this one) and implemented in one module.
- [ ] Host migration order is explicit, and tested.
- [ ] Queue policy is a room setting, visible in the UI.
- [ ] Fair queue and vote thresholds are implemented and tested with 2, 10, 100 members.
- [ ] Moderation actions are audited and reversible where reasonable.
- [ ] Codes are random, rate-limited, and rotatable.

## Related

- [08](08-data-model-and-protocol.md) — where roles and capabilities are stored and sent
- [10](10-security-and-privacy.md) — abuse, rate limits, reporting
- [01](01-product-and-scope.md) — which roles are in MVP
- [06](06-clients-and-device-capabilities.md) — UI states per role
