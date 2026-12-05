// Local identity, friends, sharing history and recent rooms.
//
// Everything here is per-device and offline-first: no account, no server round trip. The
// server only ever learns the device id and nickname you send on the socket. Every update is
// a pure function returning new state, so the browser and `bun test` share one implementation.

export const STORAGE_KEY = 'commonwave.v1';
export const MAX_FRIENDS = 100;
export const MAX_HISTORY = 50;
export const MAX_ROOMS = 12;
export const MAX_SESSIONS = 30;
export const SLEEP_CHOICES = [0, 15, 30, 45, 60, 90];
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const NICKNAME_MAX = 32;
import { THEMES, clampBands, cleanQueue } from './extras.js';

/** A blank state. `version` lets a future release migrate instead of guessing. */
export function emptyState() {
  return {
    version: 1,
    device: null,
    friends: [],
    shares: [],
    rooms: [],
    // Output delay is a property of the headphones/speaker, so it is remembered per device.
    output: { preset: 'wired', customMs: 0 },
    // Player preferences are local: volume, repeat and shuffle are not room state.
    settings: { volume: 100, repeat: 'all', shuffle: false },
    // The last tap-alignment result, kept separately from the preset so the UI can explain it.
    calibration: { offsetMs: 0, at: 0 },
    // Local-only ten-band tone controls (dB); never sent to the room.
    equalizer: { bands: clampBands() },
    // Device-level conveniences. Sleep is a timer in minutes; the rest are toggles.
    prefs: {
      sleepMinutes: 0,
      mono: false,
      reduceMotion: false,
      mediaSession: true,
      wakeLock: false,
      fade: true,
      crossfade: 0,
      theme: 'auto',
      large: false,
      contrast: false,
      onboarded: false,
    },
    // Volume and tone remembered per output class, so headphones and a speaker each keep theirs.
    profiles: {},
    // Queue metadata (never audio), so a reload can name what to reopen; favourite and recent ids.
    queue: [],
    favs: [],
    recent: [],
    // Local session log. Anonymous sessions are deliberately never recorded here.
    sessions: [],
  };
}

/** Clamps and merges the device preferences. */
export function setPrefs(state, patch = {}) {
  const current = state.prefs || emptyState().prefs;
  const sleep = SLEEP_CHOICES.includes(Number(patch.sleepMinutes))
    ? Number(patch.sleepMinutes)
    : current.sleepMinutes;
  const bool = (key) => (typeof patch[key] === 'boolean' ? patch[key] : current[key]);
  return {
    ...state,
    prefs: {
      sleepMinutes: sleep,
      mono: bool('mono'),
      reduceMotion: bool('reduceMotion'),
      mediaSession: bool('mediaSession'),
      wakeLock: bool('wakeLock'),
      fade: bool('fade') ?? true,
      crossfade: [0, 3, 6, 12].includes(Number(patch.crossfade)) ? Number(patch.crossfade) : current.crossfade ?? 0,
      theme: THEMES.includes(patch.theme) ? patch.theme : current.theme || 'auto',
      large: bool('large') ?? false,
      contrast: bool('contrast') ?? false,
      onboarded: bool('onboarded') ?? false,
    },
  };
}

/** Ten-band local equalizer, in decibels. */
export function setEqualizer(state, { bands } = {}) {
  return { ...state, equalizer: { bands: clampBands(bands ?? state.equalizer?.bands) } };
}

/** Stores the measured output offset and when it was taken. */
export function setCalibration(state, { offsetMs, at = Date.now() } = {}) {
  const current = state.calibration || emptyState().calibration;
  const value = Number(offsetMs);
  const offset = Number.isFinite(value)
    ? Math.min(1_000, Math.max(0, Math.round(value)))
    : current.offsetMs;
  return { ...state, calibration: { offsetMs: offset, at: Number(at) || Date.now() } };
}

/**
 * Records a local session. Anonymous sessions return the state untouched: the point of
 * anonymous mode is that even your own history cannot say you were here.
 */
export function recordSession(state, { room, at = Date.now(), id, anonymous = false } = {}) {
  if (!room || anonymous) return state;
  const entry = {
    id: id || `sess-${at}-${Math.random().toString(36).slice(2, 8)}`,
    room,
    at,
    durationMs: 0,
  };
  return { ...state, sessions: [entry, ...state.sessions].slice(0, MAX_SESSIONS) };
}

/** Fills in how long the latest session lasted, without keeping a device identity. */
export function finishLatestSession(state, { at = Date.now() } = {}) {
  if (!state.sessions.length) return state;
  const [latest, ...rest] = state.sessions;
  const durationMs = Math.max(0, at - (Number(latest.at) || at));
  return { ...state, sessions: [{ ...latest, durationMs }, ...rest] };
}

export function clearSessions(state) {
  return { ...state, sessions: [] };
}

/** Bytes used by the local JSON document, for the cache panel. */
export function localBytes(state) {
  try {
    return new Blob([JSON.stringify(state)]).size;
  } catch {
    return JSON.stringify(state).length;
  }
}

/** Clamps and merges the local player settings. */
export function setSettings(state, patch = {}) {
  const current = state.settings || { volume: 100, repeat: 'all', shuffle: false };
  const volume = Number.isFinite(Number(patch.volume))
    ? Math.min(100, Math.max(0, Math.round(Number(patch.volume))))
    : current.volume;
  const repeat = ['off', 'all', 'one'].includes(patch.repeat) ? patch.repeat : current.repeat;
  const shuffle = typeof patch.shuffle === 'boolean' ? patch.shuffle : current.shuffle;
  return { ...state, settings: { volume, repeat, shuffle } };
}

/** Chooses the output preset (and custom value) used for scheduling. */
export function setOutput(state, { preset, customMs } = {}) {
  const known = ['wired', 'bluetooth', 'speaker', 'custom', 'auto'];
  const next = known.includes(preset) ? preset : state.output?.preset || 'wired';
  const custom = Number.isFinite(Number(customMs))
    ? Math.min(1_000, Math.max(0, Math.round(Number(customMs))))
    : state.output?.customMs || 0;
  return { ...state, output: { preset: next, customMs: custom } };
}

function clampNickname(raw) {
  const collapsed = String(raw ?? '').split(/\s+/).filter(Boolean).join(' ');
  return collapsed.slice(0, NICKNAME_MAX);
}

/** A stable, unguessable id for this browser profile. */
export function newDeviceId(randomBytes = defaultBytes) {
  const bytes = randomBytes(10);
  return `dev-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function defaultBytes(length) {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** A friendly default so nobody has to invent a name before listening. */
export function defaultNickname(random = Math.random) {
  return `Listener ${1000 + Math.floor(random() * 9000)}`;
}

/** Reads state, repairing anything missing or malformed rather than throwing. */
export function load(storage) {
  if (!storage) return emptyState();
  let parsed;
  try {
    parsed = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
  } catch {
    return emptyState();
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return emptyState();

  const state = emptyState();
  if (parsed.device && typeof parsed.device.id === 'string' && ID_PATTERN.test(parsed.device.id)) {
    state.device = {
      id: parsed.device.id,
      nickname: clampNickname(parsed.device.nickname) || defaultNickname(),
      createdAt: Number(parsed.device.createdAt) || Date.now(),
    };
  }
  state.friends = Array.isArray(parsed.friends)
    ? parsed.friends
        .filter((f) => f && typeof f.id === 'string' && clampNickname(f.nickname))
        .slice(0, MAX_FRIENDS)
        .map((f) => ({
          id: f.id,
          nickname: clampNickname(f.nickname),
          deviceId: ID_PATTERN.test(f.deviceId || '') ? f.deviceId : null,
          addedAt: Number(f.addedAt) || 0,
        }))
    : [];
  state.shares = Array.isArray(parsed.shares)
    ? parsed.shares
        .filter((s) => s && typeof s.room === 'string')
        .slice(0, MAX_HISTORY)
        .map((s) => ({
          id: String(s.id || `${s.at}-${Math.random().toString(36).slice(2, 8)}`),
          room: s.room,
          method: String(s.method || 'link'),
          at: Number(s.at) || 0,
        }))
    : [];
  if (parsed.output && typeof parsed.output === 'object') {
    state.output = setOutput(state, parsed.output).output;
  }
  if (parsed.settings && typeof parsed.settings === 'object') {
    state.settings = setSettings(state, parsed.settings).settings;
  }
  if (parsed.calibration && typeof parsed.calibration === 'object') {
    state.calibration = setCalibration(state, parsed.calibration).calibration;
  }
  state.equalizer = setEqualizer(state, { bands: parsed.equalizer?.bands }).equalizer;
  state.queue = cleanQueue(parsed.queue);
  for (const key of ['wired', 'bluetooth', 'speaker', 'custom', 'auto']) {
    const profile = parsed.profiles?.[key];
    if (profile && typeof profile === 'object') {
      state.profiles[key] = { volume: setSettings(state, { volume: profile.volume }).settings.volume, bands: clampBands(profile.bands) };
    }
  }
  const ids = (list, max) => (Array.isArray(list) ? list.filter((id) => ID_PATTERN.test(id)).slice(0, max) : []);
  state.favs = ids(parsed.favs, 100);
  state.recent = ids(parsed.recent, 20);
  if (parsed.prefs && typeof parsed.prefs === 'object') {
    state.prefs = setPrefs(state, parsed.prefs).prefs;
  }
  state.sessions = Array.isArray(parsed.sessions)
    ? parsed.sessions
        .filter((s) => s && typeof s.room === 'string')
        .slice(0, MAX_SESSIONS)
        .map((s) => ({
          id: String(s.id || `sess-${s.at}-restored`),
          room: s.room,
          at: Number(s.at) || 0,
          durationMs: Math.max(0, Number(s.durationMs) || 0),
        }))
    : [];
  state.rooms = Array.isArray(parsed.rooms)
    ? parsed.rooms
        .filter((r) => r && typeof r.code === 'string')
        .slice(0, MAX_ROOMS)
        .map((r) => ({ code: r.code, at: Number(r.at) || 0 }))
    : [];
  return state;
}

export function save(storage, state) {
  if (!storage) return state;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the session still works, it just will not be remembered.
  }
  return state;
}

/** Creates the device identity once, or renames the existing one. */
export function rememberDevice(state, { nickname, at = Date.now(), bytes } = {}) {
  const existing = state.device;
  const name = clampNickname(nickname) || existing?.nickname || defaultNickname();
  return {
    ...state,
    device: {
      id: existing?.id || newDeviceId(bytes),
      nickname: name,
      createdAt: existing?.createdAt || at,
    },
  };
}

/**
 * Adds a friend by device id, nickname, or both. Returns `{ state, added }`; duplicates are
 * matched on device id when there is one, otherwise on the exact nickname.
 */
export function addFriend(state, { nickname, deviceId, at = Date.now(), id } = {}) {
  const name = clampNickname(nickname);
  const device = String(deviceId ?? '').trim();
  if (!name && !device) return { state, added: false };
  if (device && !ID_PATTERN.test(device)) return { state, added: false };

  const duplicate = state.friends.some((friend) =>
    device ? friend.deviceId === device : friend.nickname.toLowerCase() === name.toLowerCase(),
  );
  if (duplicate) return { state, added: false };
  if (state.friends.length >= MAX_FRIENDS) return { state, added: false };

  const friend = {
    id: id || `f-${at}-${Math.random().toString(36).slice(2, 8)}`,
    nickname: name || 'Friend',
    deviceId: device || null,
    addedAt: at,
  };
  return { state: { ...state, friends: [friend, ...state.friends] }, added: true };
}

export function removeFriend(state, id) {
  return { ...state, friends: state.friends.filter((friend) => friend.id !== id) };
}

/** Logs one share action. Newest first, capped; repeats are kept because they are events. */
export function recordShare(state, { room, method = 'link', at = Date.now(), id } = {}) {
  if (!room) return state;
  const entry = {
    id: id || `s-${at}-${Math.random().toString(36).slice(2, 8)}`,
    room,
    method,
    at,
  };
  return { ...state, shares: [entry, ...state.shares].slice(0, MAX_HISTORY) };
}

export function clearShares(state) {
  return { ...state, shares: [] };
}

/** Remembers a room for one-click rejoin; the newest visit wins. */
export function rememberRoom(state, { code, at = Date.now() } = {}) {
  if (!code) return state;
  const others = state.rooms.filter((room) => room.code !== code);
  return { ...state, rooms: [{ code, at }, ...others].slice(0, MAX_ROOMS) };
}

/**
 * Whether a friend is in the room right now. Device id is authoritative; a nickname match
 * keeps friends added by name useful, at the cost of possible same-name collisions.
 */
export function friendStatus(friend, members = []) {
  const deviceMatch = friend.deviceId
    ? members.some((member) => member.device_id === friend.deviceId)
    : false;
  if (deviceMatch) return 'here';
  const name = friend.nickname.toLowerCase();
  return members.some((member) => String(member.nickname).toLowerCase() === name)
    ? 'here'
    : 'away';
}

/** Friends decorated with presence for the current room. */
export function friendsWithPresence(state, members = []) {
  return state.friends.map((friend) => ({
    ...friend,
    status: friendStatus(friend, members),
  }));
}

export function shareStats(state) {
  const byMethod = {};
  for (const share of state.shares) {
    byMethod[share.method] = (byMethod[share.method] || 0) + 1;
  }
  return { total: state.shares.length, byMethod, friends: state.friends.length };
}
