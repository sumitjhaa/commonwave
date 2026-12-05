// Pure helpers for reconnect, export/import, queue memory, EQ presets, A–B loop, waveform and
// the room presence line. No DOM; shared with `bun test`.

/** Full-jitter backoff: 0.25–30 s, so 100 clients never reconnect in step. */
export const reconnectDelay = (attempt, random = Math.random) =>
  Math.max(250, Math.round(random() * Math.min(30_000, 700 * 2 ** Math.max(0, Number(attempt) || 0))));

/** No pong for `limit` ms on a socket that had one: treat it as dead. */
export const isStale = (lastPongAt, now, limit = 5_000) => lastPongAt > 0 && now - lastPongAt > limit;

const ID = /^[A-Za-z0-9_-]{4,160}$/;
/** Queue metadata only (never audio); bad rows dropped, ids deduped, capped at 300. */
export function cleanQueue(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    const title = typeof t?.title === 'string' ? t.title.trim().slice(0, 200) : '';
    if (!ID.test(t?.id) || !title || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ id: t.id, title, durationMs: Math.max(0, Math.round(Number(t.durationMs) || 0)) });
    if (out.length === 300) break;
  }
  return out;
}

export const EXPORT_SCHEMA = 1;
export const buildExport = ({ store, library = [], room = null, at = Date.now() }) => ({
  schema: EXPORT_SCHEMA, app: 'commonwave', exportedAt: new Date(at).toISOString(), room, store, library: cleanQueue(library),
});

/** Validates before anything is written: a half-restored store is worse than none. */
export function parseImport(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'not a JSON file' }; }
  if (data?.app !== 'commonwave') return { ok: false, error: 'not a ListenTogether export' };
  if (data.schema !== EXPORT_SCHEMA) return { ok: false, error: 'unsupported export version' };
  const s = data.store;
  if (!s || typeof s !== 'object' || s.version !== 1) return { ok: false, error: 'store section is missing or unsupported' };
  if (['friends', 'shares', 'rooms', 'sessions'].some((k) => k in s && !Array.isArray(s[k]))) {
    return { ok: false, error: 'store section is malformed' };
  }
  return { ok: true, store: s, library: cleanQueue(data.library) };
}

/** Adds `id` to the front, or removes it if present. */
export const toggleId = (ids, id, max = 100) => (ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids].slice(0, max));
/** Most-recent-first, deduped. */
export const pushId = (ids, id, max = 20) => [id, ...ids.filter((x) => x !== id)].slice(0, max);

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  voice: [-4, -3, -1, 1, 3, 4, 4, 2, 0, -2],
  night: [-6, -4, -2, 0, 1, 1, 0, -2, -4, -6],
  treble: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
};
export const clampBands = (v) =>
  EQ_FREQUENCIES.map((_, i) => Math.max(-12, Math.min(12, Math.round(Number(v?.[i]) || 0))));
export const presetFor = (v) => {
  const bands = clampBands(v).join();
  return Object.keys(EQ_PRESETS).find((name) => EQ_PRESETS[name].join() === bands) || 'custom';
};

/** A–B loop: off → A set → A and B set → off. B must be over half a second after A. */
export function nextLoop(loop, pos) {
  if (!loop) return { a: pos };
  if (loop.b == null) return pos > loop.a + 500 ? { a: loop.a, b: pos } : loop;
  return null;
}
export const loopSeek = (loop, pos) => (loop?.b != null && pos >= loop.b ? loop.a : null);

/** Max |sample| per bucket, 0–1, three decimals. */
export function peaks(samples, buckets) {
  const n = samples?.length || 0;
  if (!n || buckets < 1) return [];
  const out = new Array(buckets).fill(0);
  const size = n / buckets;
  for (let i = 0; i < n; i++) {
    const b = Math.min(buckets - 1, Math.floor(i / size));
    const v = Math.abs(samples[i]);
    if (v > out[b]) out[b] = v;
  }
  return out.map((v) => Math.round(Math.min(1, v) * 1000) / 1000);
}

/** "3 listening · 1 on Bluetooth · 1 missing the file · 1 out of sync · 1 anonymous". */
export function presenceLine(members = []) {
  if (!members.length) return 'Nobody here yet';
  const count = (f) => members.filter(f).length;
  return [
    [members.length, 'listening'],
    [count((m) => m.status?.output === 'bluetooth'), 'on Bluetooth'],
    [count((m) => m.status && m.status.has_track === false), 'missing the file'],
    [count((m) => Math.abs(m.status?.drift_ms ?? 0) > 40), 'out of sync'],
    [count((m) => m.anonymous), 'anonymous'],
  ].filter(([n], i) => i === 0 || n > 0).map(([n, label]) => `${n} ${label}`).join(' · ');
}

/** Gain for the last `fade` ms before the sleep timer pauses. */
export const fadeGain = (remaining, fade = 5_000) =>
  (Number.isFinite(remaining) && remaining < fade ? Math.max(0, remaining / fade) : 1);

/** `baseLatency + outputLatency` in ms, clamped 0–300; null when the browser reports neither. */
export function measuredOutputMs({ baseLatency, outputLatency } = {}) {
  const parts = [baseLatency, outputLatency].filter(Number.isFinite);
  return parts.length ? Math.min(300, Math.max(0, Math.round(parts.reduce((a, b) => a + b, 0) * 1000))) : null;
}

/**
 * Pipeline delay from `AudioContext.getOutputTimestamp()`: how far the sample leaving the
 * speaker now lags the context clock. Clamped 0–300 ms; null when the browser has no reading.
 */
export function pipelineMs(currentTime, ts, perfNow) {
  if (!(ts?.contextTime > 0) || !Number.isFinite(ts.performanceTime)) return null;
  const ms = (currentTime - ts.contextTime) * 1000 - (perfNow - ts.performanceTime);
  return Number.isFinite(ms) ? Math.min(300, Math.max(0, Math.round(ms))) : null;
}

export const THEMES = ['auto', 'light', 'dark'];
export const nextTheme = (t) => THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];

/** How many reporting members have the room's current file; null until anyone reports. */
export function coverage(members = []) {
  const reporting = members.filter((m) => m.status);
  return reporting.length ? { have: reporting.filter((m) => m.status.has_track).length, total: reporting.length } : null;
}

/**
 * Room QR as SVG: round dots in a red-to-plum gradient, rounded red eyes, white card.
 * Dark-on-white contrast stays above 4:1 so phone cameras read it; ECC level Q covers the rounding.
 */
export function qrSvg(n, dark) {
  const eye = (r, c) => (r < 7 || r >= n - 7) && (c < 7 || c >= n - 7) && !(r >= n - 7 && c >= n - 7);
  let dots = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (dark(r, c) && !eye(r, c)) dots += `<rect x="${c + 0.1}" y="${r + 0.1}" width=".8" height=".8" rx=".34"/>`;
  }
  const finder = (x, y) => `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.8" fill="none" stroke="url(#qg)"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="1" fill="#d81e05"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-3 -3 ${n + 6} ${n + 6}" role="img" aria-label="QR code for this room"><defs><linearGradient id="qg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${n}" y2="${n}"><stop offset="0" stop-color="#d81e05"/><stop offset="1" stop-color="#4a1036"/></linearGradient></defs><rect x="-3" y="-3" width="${n + 6}" height="${n + 6}" rx="4" fill="#fff"/><g fill="url(#qg)">${dots}</g>${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}</svg>`;
}
