# Task: web/extras.js — pure helpers for new client features

Goal: one ES module `web/extras.js` with pure, dependency-free functions (no DOM, no globals except
`Math`, `JSON`, `Number`). Plain JavaScript, ES2022, named exports only, JSDoc one-liners. Also write
`web/extras.test.js` using `import { test, expect } from 'bun:test'`. Output both files in full.

## Exports (exact names and behaviour)

1. `reconnectDelay(attempt, random = Math.random)` → integer ms. Full jitter:
   `cap = Math.min(30000, 700 * 2 ** Math.max(0, attempt))`; return `Math.max(250, Math.round(random() * cap))`.
   Non-finite attempt → treat as 0.
2. `isStale(lastPongAt, now, limitMs = 5000)` → true only if `lastPongAt > 0 && now - lastPongAt > limitMs`.
3. `EXPORT_SCHEMA = 1`.
   `buildExport({ store, library = [], room = null, at = Date.now() })` →
   `{ schema: 1, app: 'commonwave', exportedAt: new Date(at).toISOString(), room, store, library: library.map(queueEntry) }`
   where `queueEntry` keeps only `{ id, title, durationMs, size }`.
4. `parseImport(text)` → `{ ok: true, store, library }` or `{ ok: false, error: '<sentence>' }`.
   Rules: invalid JSON → error 'not a JSON file'; not an object → 'not a ListenTogether export';
   `app !== 'commonwave'` → 'not a ListenTogether export'; `schema !== 1` → 'unsupported export version';
   `store` must be a plain object with `version === 1` else 'store section is missing or unsupported';
   `store.friends`, `store.shares`, `store.rooms`, `store.sessions` must each be an array when present, else
   'store section is malformed'. `library` → `restoreQueue(parsed.library)`.
5. `restoreQueue(raw)` → array (max 500) of `{ id, title, durationMs, size, missing: true }` keeping only
   entries where `id` matches `/^[A-Za-z0-9_-]{4,80}$/`, `title` is a non-empty string (trimmed, cut to 200
   chars), `durationMs` finite ≥ 0 (rounded), `size` finite ≥ 0 (rounded, default 0). Non-array → `[]`.
   Duplicate ids keep the first.
6. `persistQueue(library)` → same shape as `restoreQueue` but without `missing`, max 500.
7. `toggleFavourite(ids, id, max = 200)` → new array: removes `id` if present, else prepends it; capped.
   `pushRecent(list, { id, title, at = Date.now() }, max = 20)` → new array newest first, deduped by id.
8. `EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]`.
   `EQ_PRESETS = { flat: [0x10], bass: [6,5,4,2,0,0,0,0,0,0], voice: [-4,-3,-1,1,3,4,4,2,0,-2], night: [-6,-4,-2,0,1,1,0,-2,-4,-6], treble: [0,0,0,0,0,1,2,4,5,6] }` (flat = ten zeros).
   `clampBands(values)` → array of exactly 10 integers in [-12, 12]; missing/non-finite → 0.
   `presetFor(values)` → the preset name whose bands equal `clampBands(values)`, else 'custom'.
9. A–B loop on a shared timeline:
   `nextLoop(loop, positionMs)`: `null` → `{ a: positionMs }`; `{ a }` → if `positionMs > a + 500` then
   `{ a, b: positionMs }` else `{ a }` unchanged; `{ a, b }` → `null`.
   `loopSeek(loop, positionMs)` → `loop.a` (number) when `loop?.b != null && positionMs >= loop.b`, else `null`.
10. `peaks(samples, buckets)` → array of `buckets` numbers in [0,1], each the max `Math.abs` of its slice,
    rounded to 3 decimals. Empty samples or buckets < 1 → `[]`. `samples` is any array-like of numbers.
11. `fuzzyScore(text, query)` → number or -1. Lowercase both; empty query → 0; if every query char appears in
    order in text return a score where consecutive matches and a match at index 0 score higher; else -1.
    `fuzzyFilter(items, query)` → items (objects with `label` and optional `keywords` string) with score ≥ 0
    on `label + ' ' + keywords`, sorted by score descending, stable for ties.
12. `presenceLine(members)` → string. `members` items may have `status: { drift_ms, has_track, output }`.
    Parts joined by ' · ': `"N listening"` always (N = members.length); `"K on Bluetooth"` if K>0 (output
    'bluetooth'); `"K missing the file"` if K>0 (status present and has_track === false); `"K out of sync"`
    if K>0 (|drift_ms| > 40); `"K anonymous"` if K>0 (member.anonymous). Zero members → 'Nobody here yet'.
13. `fadeGain(remainingMs, fadeMs = 5000)` → 1 when remaining ≥ fadeMs, otherwise
    `Math.max(0, remainingMs / fadeMs)`; non-finite → 1.
14. `measuredOutputMs({ baseLatency, outputLatency } = {})` (seconds) → sum of the finite ones × 1000,
    rounded, clamped to [0, 300]; `null` when neither is finite and > 0... precisely: if neither is a finite
    number return null; treat non-finite as 0 in the sum.
15. `THEMES = ['auto', 'light', 'dark']`; `nextTheme(t)` cycles in that order; unknown → 'auto'.

## Tests
One `test()` per export group covering normal, edge and invalid input (at least 30 `expect`s total),
including: jitter bounds with random 0 and 1, cap at 30000; parseImport rejects each listed error and
round-trips `buildExport`; restoreQueue drops bad ids and dedupes; loop cycle; peaks of [0,0.5,-1,0.25]
with 2 buckets = [0.5, 1]; fuzzy ordering; presenceLine full example
`'3 listening · 1 on Bluetooth · 1 missing the file · 1 out of sync · 1 anonymous'`.
