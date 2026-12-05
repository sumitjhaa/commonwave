# 13 · Swiss design system

The M0 client is built in the Swiss / International Typographic Style. This document is the
contract: if a screen disagrees with it, the screen is wrong.

## 1. Why this style, here

ListenTogether is instrumentation and an invitation at the same time: a clock readout and a room to
share. Swiss design was made for exactly that mix — objective information set in a grid, plus a
single strong accent to direct attention. It also gives the interface a point of view that is not
the default "SaaS card" look.

Historical anchors: Josef Müller-Brockmann, *Grid Systems in Graphic Design* (1961); the Basel and
Zurich schools; Neue Haas Grotesk / Helvetica (1957); Emil Ruder's *Typographie* (1967).

## 2. Non-negotiables

| Rule | Decision | Why |
|---|---|---|
| Grid | 12 columns, one outer margin | every element aligns to the same structure |
| Type | one grotesque family, flush left, ragged right | no centred prose, no second display face |
| Colour | paper, ink, one red | red means "attention", never decoration |
| Rules | 1 px hairlines, full bleed of their panel | they replace card borders and shadows |
| Corners | `border-radius: 0` everywhere | geometry stays rectangular |
| Depth | no shadows, no blur, no glass | hierarchy comes from scale, weight and rules |
| Images | diagrams only, drawn as SVG | no stock art, no illustration, no emoji |
| Numbers | tabular, aligned, unit in the label | a readout has to be scannable |
| Motion | linear, ≤ 180 ms, state changes only | no bounce, no reveal animations |

## 3. Grid and spacing

```
┌──────────────────────────────────────────────────────────────┐
│ MASTHEAD                              ROOM  WAVE23  ● LIVE   │  rule
├──────────────────────────────────────────────────────────────┤
│ 01 PLAYER │ 02 ROOM │ 03 SOUND │ 04 SOCIAL                     │  tabs
├──────────────────────────────────────────────────────────────┤
│ TRACK TITLE (9 cols)                         STATE (3 cols)  │
│ meta line: playing · 3 files on this device                  │
│ 0:42 ──────────────────────────────────── 3:58   (seek)      │
│  ⤮  |◀  ↺10  [ || ]  ↻10  ▶|  ↻   │   ◖──vol──  100          │
│ OPEN FILES        formats and privacy line                   │
├──────────────────────────────────────────────────────────────┤
│ QUEUE                                 2 tracks · 3:35  CLEAR │
│ 01  Nightfall — Live Session   LOCAL   1:36   PLAY   REMOVE  │
└──────────────────────────────────────────────────────────────┘

On 02 ROOM: link · copy · QR · LAN switch · share sheet · invite
message · new room │ people in the room · rooms joined.
On 03 SOUND: drift/offset/RTT/listeners · output delay · clock
test · timeline · event log.
On 04 SOCIAL: friends · sharing history.

Outside the panels: a fixed mini player (title · seek · prev ·
play · next) that appears whenever the open tab is not 01.
```

- Page width: 1240 px max, 28 px side margin (18 px below 640 px).
- Spacing scale: 4, 6, 8, 12, 16, 22, 26, 40 px. Panels use 26 px top and 30 px bottom.
- Column gap is expressed as padding on the panel that owns the rule, never as a gap plus a border.
- Below 980 px the board collapses to one column and the vertical rules disappear; horizontal
  rules stay, so the reading order is still explicit.

## 4. Type

| Role | Size | Weight | Tracking | Case |
|---|---|---|---|---|
| Display (h1) | `clamp(38px, 7.2vw, 82px)` | 700 | −0.035em | sentence |
| Section (h2) | 11 px | 700 | 0.16em | UPPER |
| Label | 10 px | 400 | 0.14em | UPPER, muted |
| Figure | 40 px (22 px secondary) | 400 | −0.03em | tabular |
| Body | 14 px / 1.45 | 400 | 0 | sentence |
| Micro / meta | 10–11 px | 400–600 | 0.10–0.14em | UPPER |

Family stack: `"Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif`. Monospace
(`ui-monospace, "SF Mono", Menlo`) is reserved for machine literals: room codes, links, device IDs,
the log and the clock formula.

Rules: one weight jump maximum per block; no italics; no underline except controls that behave like
links; never centre a paragraph.

## 5. Colour

| Token | Value | Use | Contrast on paper |
|---|---|---|---|
| `--paper` | `#f7f7f4` | background | — |
| `--ink` | `#101010` | text, rules, filled controls | 18.9:1 |
| `--muted` | `#6b6b64` | labels, secondary meta | 5.4:1 |
| `--rule` | `#d3d3cb` | secondary hairlines only | 1.5:1 (non-text) |
| `--red` | `#d81e05` | live state, drift tone, section index, focus | 4.7:1 |

Red is a state, not a mood: it marks the live dot, the section numerals, the focus ring, the seek
thumb and anything out of tolerance. A *healthy* reading is ink, not red — red always means "look
here". It is never a background for body text and never used as a gradient. Text on red is paper
only.

## 6. Components

- **Masthead** — wordmark, room code as a button with a 1 px underline, connection dot.
- **Tab bar** — numbered sections sharing one baseline rule; the active tab carries a 2 px red
  underline and an ink label, inactive tabs are muted. Numbers are 10 px red, labels 11 px/700
  uppercase. Tabs are a `role="tablist"` with arrow-key movement and `tabindex` roving.
- **Track title** — display type, one line, clipped with an ellipsis; the only large element on screen.
- **State tag** — 10 px uppercase boxed label (`in sync`, `paused`, `ended`); filled ink when healthy.
- **Seek bar** — 1 px rule, 12 × 18 px square thumb in red, elapsed left and duration right in
  monospace tabular figures. The whole rule is draggable.
- **Transport** — one outlined bar of 52 × 46 px cells separated by 1 px rules; the play/pause cell
  is 66 px and filled ink; `aria-pressed`-style state is shown by inverting the cell, never by a dot.
- **Instruments** — 4-up rule-separated readout: drift, offset, RTT, listeners.
- **Playlist row** — 10 px index, title, 10 px uppercase sub (`LOCAL` / `In the room`), monospace
  duration, underlined `PLAY` action. The current track's title is red.
- **Drawer** — `DIAGNOSTICS` is a closed `<details>`; Invite is a native `<dialog>` with a 1 px
  border and an ink 55% backdrop. Nothing else competes with the player.
- **Field** — square outline, label above, button fused to the right edge.
- **Toast** — ink block, paper uppercase text, bottom left, no rounding; only for actions the user
  just took, never for background state.
- **Diagram** — 1 px strokes, 8–9 px letterspaced labels, the room clock filled red, a dashed
  centre line; the formula sits on the baseline under the drawing.

## 7. What was removed (the "AI look")

The previous interface had the tells of a generated dashboard. They are all gone:

| Removed | Replaced by |
|---|---|
| indigo→violet gradients, glow behind the logo | flat paper, ink wordmark |
| rounded 18 px cards with soft shadows | panels delimited by hairlines |
| pill-shaped badges and status chips | uppercase labels, square state marks |
| emoji and decorative glyph in the logo | typography and numerals only |
| glossy gradient buttons | outlined / filled flat buttons |
| "hero" spacing with centred text | asymmetric grid, flush-left statement |
| generic marketing sub-headings | numbered sections 01–06 |

## 8. Accessibility

- Body ink on paper is 18.9:1; muted meta 5.4:1; red 4.7:1 — all at or above WCAG AA for their size.
- Focus is a 2 px red ring with a 2 px offset, applied through `:focus-visible` only.
- The diagram has `role="img"` and an `aria-label`; the readout values are text, not images.
- Colour never carries meaning alone: drift states also change the wording (`in sync`, `correcting`,
  `resyncing`), and presence is a dot plus a row that says "Invite"/"Remove".
- Hit targets are at least 32 px tall; the mobile board is a single column with the same order.

## 9. Checklist for any new screen

1. Does every element sit on the 12-column grid?
2. Is there exactly one red element competing for attention?
3. Are rules 1 px and full width of their panel?
4. Are all numbers tabular and right-aligned in their own column?
5. Is there any shadow, gradient, radius, emoji or stock illustration left? Remove it.
6. Does the screen still read with CSS disabled, in source order?

## 10. The player cockpit

The screen has one job: play the room's track. Everything that is not playback is one click away.

### What is visible without opening anything

| Group | Controls |
|---|---|
| Track | title, subtitle (`playing · 3 files on this device`), state tag |
| Time | seek bar, elapsed, duration |
| Transport | previous, −10 s, play/pause, +10 s, next |
| Modes | repeat (off → all → one), shuffle |
| Output | volume, mute |
| Library | Open files, drag-and-drop, queue |
| Room | Invite, room code, live dot, listeners |

That is the whole budget for the player tab. Everything else is grouped into the other three tabs
(Room, Sound, Social) rather than stacked on one scroll: drift, offset, RTT, correction rate, output
delay, clock test and the event log are on **03 SOUND**; friends and sharing history are on
**04 SOCIAL**. No tab is needed to listen, and the player keeps running while another tab is open.

### Local vs shared

| Control | Scope | Why |
|---|---|---|
| Play, pause, seek, ±10 s, previous/next, track | room | everyone must hear the same thing at the same time |
| Volume, mute, repeat, shuffle, output delay | device | these describe your ears and your room, not the session |
| Queue (opened files) | device | audio never leaves the machine that decoded it |

### Rules that keep it calm

1. **One filled control per view.** The play/pause cell is the only permanently filled element; a
   mode button fills only while it is on.
2. **No spinners.** Connection state is a word (`connecting`, `live`, `reconnecting`) plus a square
   dot; the player keeps showing the last known position.
3. **Numbers never jump.** Times are tabular and always `m:ss` (or `h:mm:ss`), clamped to the track
   duration so a room clock running past the end cannot display `0:47 / 0:04`.
4. **End of track is explicit.** At the end the room pauses (or advances, if repeat is on), and one
   device — the lowest member id — performs the change so two listeners cannot race. The tag says
   `paused` or `ended`; the play icon returns.
5. **Missing audio is stated, not implied.** If the room's track is not on this device, the title
   stays, the tag reads `Missing on this device`, and a single red-ruled line offers **Open file**.
6. **Files are named, not numbered.** The track title is the file name without its extension; the
   queue shows its real duration. Formats are whatever the browser decodes, listed once under
   Open files.
7. **Keyboard matches desktop players.** Space toggles play, ←/→ seek ±5 s, ignored while typing.

### Why this is Swiss rather than "minimal"

Minimalism would hide the grid; this keeps it. The seek bar is a full-width hairline, the transport
is one continuous ruled bar, and the instruments sit in a shared 4-up grid, so the screen is a
single measured object. Fewer controls, same structure.

## 11. Tabs, sub-tabs, and the persistent transport

Seven groups, one visible at a time (Sound became Network › Sync; old `#sound` links redirect). Dense groups split again into **sub-tabs**: a quiet row of
uppercase labels under a hairline, the selected one underlined in red. Both levels are addressable
by hash (`#devices/tone`, `#room/host`), follow the APG tabs pattern (roving `tabindex`, ←/→,
Home/End, automatic activation), and a reload lands on the same sub-tab.

| Tab | Sub-tabs |
|---|---|
| 01 Player | — (track, waveform seek, transport, options row, reactions, up next) |
| 02 Library | Queue · Favourites · Recent |
| 03 Room | Invite · People · Join · Host |
| 04 Network | Status · Sync · Hotspot / LAN · Logs |
| 05 Devices | Output · Calibrate · Tone · Support |
| 06 Social | Friends · Sharing history |
| 07 Settings | Identity & privacy · Display · Data · Cache |

**Phones.** Under 640 px the tab bar moves to the bottom edge, within thumb reach: Player,
Library, Room, Devices and **More** (a sheet with Network, Social, Settings). The mini player sits
directly above it; both respect the iOS safe area. Touch screens get 40–44 px targets and 16 px
inputs (no zoom on focus). Swipe the mini player left/right for next/previous, up to open Player.

**Transport geometry.** A three-column grid: modes (shuffle, repeat) left, transport centre,
output (mute, volume, readout) right. Every icon cell is 44 × 44 px with one 1.6 px square-cap
stroke; skip and play glyphs are filled. Play is a 64 × 64 px ink square that turns red on hover.
"On" is red **plus** a 2 px red rule under the glyph, so state never depends on colour alone.
Secondary actions (stop, sleep, A–B loop) and word-only reactions sit in a centred row of hairline
chips beneath, so the main row stays seven controls. Under 700 px the columns stack:
transport, then modes, then volume.

**Sync meter.** Next to the sync badge, 24 hairline bars show the last 6 s of drift; a bar turns
red past the 20 ms sync band. It proves sync instead of only stating it.

**First run.** A three-step strip (open a file → invite → play), each step a button, shown until
dismissed. Reactions flash once as a large red word beside the title.

**Seek.** A waveform drawn once per track from the decoded buffer sits behind the seek rule at
35 % ink; hovering shows the time under the pointer.

**The transport never disappears.** On any tab but 01 a 44 px-target bar fixes to the bottom:
title, status, time, seek, previous, play, next. The body gains bottom padding so nothing is covered.

**Themes.** System (follows the OS, live), Light, Dark — a three-way segmented control in
Settings › Display and a one-click cycle button in the masthead. The browser's `theme-color`
follows, so the phone status bar matches. Dark swaps paper and ink and lifts the red to
`#ff5a3c` for contrast; the grid, rules and type do not change. Large text (120 %) and high
contrast (muted and rules become ink) are switches in Settings › Display. Reduce motion follows the
OS and can only be turned further on, never overridden off.

**Why not one long page.** One subject per screen; the Swiss structure — same grid, same rules,
same red, same type scale — is what stays constant across all of them.

## Related

- [12 · Deployment and hosting](12-deployment-and-hosting.md) — how the client is served
- [04 · Audio pipeline and sync](04-audio-pipeline-and-sync.md) — the numbers the interface shows
