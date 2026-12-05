import { describe, expect, test } from 'bun:test';

import {
  MAX_HISTORY,
  MAX_ROOMS,
  MAX_SESSIONS,
  STORAGE_KEY,
  addFriend,
  clearSessions,
  clearShares,
  defaultNickname,
  emptyState,
  finishLatestSession,
  friendStatus,
  friendsWithPresence,
  load,
  localBytes,
  newDeviceId,
  recordSession,
  recordShare,
  rememberDevice,
  rememberRoom,
  removeFriend,
  save,
  setCalibration,
  setEqualizer,
  setOutput,
  setPrefs,
  setSettings,
  shareStats,
} from './store.js';

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

const bytes = (n) => new Uint8Array(n).fill(7);

describe('load', () => {
  test('junk, missing and future versions all fall back to empty', () => {
    expect(load(undefined)).toEqual(emptyState());
    expect(load(memoryStorage({ [STORAGE_KEY]: '{not json' }))).toEqual(emptyState());
    expect(load(memoryStorage({ [STORAGE_KEY]: '{"version":9}' }))).toEqual(emptyState());
  });

  test('repairs malformed entries instead of throwing', () => {
    const stored = JSON.stringify({
      version: 1,
      device: { id: 'short', nickname: '  Ada  Lovelace  ', createdAt: 5 },
      friends: [
        { id: 'f1', nickname: 'Sam', deviceId: 'dev-1234abcd' },
        { id: 'f2', nickname: '   ' },
        { nickname: 'no id' },
      ],
      shares: [{ room: 'ABCD23', method: 'qr', at: 10 }, { method: 'link' }],
      rooms: [{ code: 'ABCD23', at: 1 }, {}],
    });
    const state = load(memoryStorage({ [STORAGE_KEY]: stored }));

    expect(state.device).toBeNull(); // id too short to be trusted
    expect(state.friends).toHaveLength(1);
    expect(state.friends[0]).toMatchObject({ id: 'f1', deviceId: 'dev-1234abcd' });
    expect(state.shares).toHaveLength(1);
    expect(state.rooms).toHaveLength(1);
  });
});

describe('device identity', () => {
  test('ids look like dev- plus hex and are stable across saves', () => {
    const id = newDeviceId(bytes);
    expect(id).toBe('dev-07070707070707070707');
    expect(load(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ version: 1, device: { id, nickname: 'Sam' } }) })).device.id).toBe(id);
  });

  test('rememberDevice creates once, then renames without changing the id', () => {
    const first = rememberDevice(emptyState(), { nickname: '  Sam  ', bytes, at: 100 });
    expect(first.device.nickname).toBe('Sam');
    expect(first.device.createdAt).toBe(100);

    const renamed = rememberDevice(first, { nickname: 'Sam J', at: 200 });
    expect(renamed.device.id).toBe(first.device.id);
    expect(renamed.device.nickname).toBe('Sam J');
    expect(renamed.device.createdAt).toBe(100);

    const blank = rememberDevice(emptyState(), { nickname: '   ', at: 300 });
    expect(blank.device.nickname).toMatch(/^Listener \d{4}$/);
  });

  test('default nicknames are friendly and bounded', () => {
    expect(defaultNickname(() => 0)).toBe('Listener 1000');
    expect(defaultNickname(() => 0.999)).toBe('Listener 9991');
  });
});

describe('friends', () => {
  test('adds by device id and refuses duplicates', () => {
    const first = addFriend(emptyState(), { nickname: 'Sam', deviceId: 'dev-1234abcd', at: 1, id: 'f1' });
    expect(first.added).toBe(true);
    expect(first.state.friends[0]).toMatchObject({ nickname: 'Sam', deviceId: 'dev-1234abcd' });

    const again = addFriend(first.state, { nickname: 'Sammy', deviceId: 'dev-1234abcd', at: 2 });
    expect(again.added).toBe(false);
    expect(again.state.friends).toHaveLength(1);
  });

  test('adds by nickname, case-insensitively', () => {
    const first = addFriend(emptyState(), { nickname: 'Alex', at: 1 });
    expect(first.added).toBe(true);
    expect(addFriend(first.state, { nickname: 'alex', at: 2 }).added).toBe(false);
    expect(addFriend(first.state, { nickname: 'Kim', at: 3 }).added).toBe(true);
  });

  test('rejects empty input and malformed device ids', () => {
    expect(addFriend(emptyState(), {}).added).toBe(false);
    expect(addFriend(emptyState(), { nickname: 'Sam', deviceId: 'abc' }).added).toBe(false);
    expect(addFriend(emptyState(), { nickname: 'Sam', deviceId: 'has space!' }).added).toBe(false);
  });

  test('removes only the named friend', () => {
    let state = addFriend(emptyState(), { nickname: 'Sam', at: 1, id: 'f1' }).state;
    state = addFriend(state, { nickname: 'Alex', at: 2, id: 'f2' }).state;
    state = removeFriend(state, 'f1');
    expect(state.friends.map((f) => f.nickname)).toEqual(['Alex']);
  });

  test('presence prefers the device id and falls back to a nickname', () => {
    const byDevice = { id: 'f1', nickname: 'Sam', deviceId: 'dev-1234abcd' };
    const byName = { id: 'f2', nickname: 'Kim', deviceId: null };
    const members = [{ device_id: 'dev-1234abcd', nickname: 'Someone else' }, { nickname: 'kim' }];

    expect(friendStatus(byDevice, members)).toBe('here');
    expect(friendStatus(byName, members)).toBe('here');
    expect(friendStatus({ id: 'f3', nickname: 'Nobody', deviceId: null }, members)).toBe('away');
    expect(friendStatus(byName, [])).toBe('away');

    const decorated = friendsWithPresence({ friends: [byDevice, byName] }, members);
    expect(decorated.map((f) => f.status)).toEqual(['here', 'here']);
  });
});

describe('history', () => {
  test('records shares newest-first and keeps repeats (they are events)', () => {
    let state = recordShare(emptyState(), { room: 'ABCD23', method: 'link', at: 1, id: 's1' });
    state = recordShare(state, { room: 'ABCD23', method: 'qr', at: 2, id: 's2' });
    expect(state.shares.map((s) => s.method)).toEqual(['qr', 'link']);
    expect(shareStats(state)).toMatchObject({ total: 2, byMethod: { qr: 1, link: 1 } });
  });

  test('caps history and can be cleared', () => {
    let state = emptyState();
    for (let i = 0; i < MAX_HISTORY + 10; i += 1) {
      state = recordShare(state, { room: 'ABCD23', method: 'link', at: i });
    }
    expect(state.shares).toHaveLength(MAX_HISTORY);
    expect(state.shares[0].at).toBe(MAX_HISTORY + 9);
    expect(clearShares(state).shares).toEqual([]);
  });

  test('recent rooms dedupe, reorder and cap', () => {
    let state = emptyState();
    state = rememberRoom(state, { code: 'AAAA22', at: 1 });
    state = rememberRoom(state, { code: 'BBBB33', at: 2 });
    state = rememberRoom(state, { code: 'AAAA22', at: 3 });
    expect(state.rooms.map((r) => r.code)).toEqual(['AAAA22', 'BBBB33']);

    for (let i = 0; i < MAX_ROOMS + 5; i += 1) {
      state = rememberRoom(state, { code: `ROOM${i}`, at: i });
    }
    expect(state.rooms).toHaveLength(MAX_ROOMS);
  });
});

describe('output', () => {
  test('presets persist, custom values round and clamp', () => {
    let state = setOutput(emptyState(), { preset: 'bluetooth' });
    expect(state.output).toEqual({ preset: 'bluetooth', customMs: 0 });

    state = setOutput(state, { preset: 'custom', customMs: 240.6 });
    expect(state.output).toEqual({ preset: 'custom', customMs: 241 });

    expect(setOutput(state, { preset: 'nope' }).output.preset).toBe('custom');
    expect(setOutput(state, { preset: 'custom', customMs: -20 }).output.customMs).toBe(0);
    expect(setOutput(state, { preset: 'custom', customMs: 9_000 }).output.customMs).toBe(1_000);
  });

  test('the choice survives a save/load cycle', () => {
    const storage = memoryStorage();
    save(storage, setOutput(emptyState(), { preset: 'custom', customMs: 180 }));
    expect(load(storage).output).toEqual({ preset: 'custom', customMs: 180 });
  });
});

describe('persistence', () => {
  test('save then load round-trips identity, friends and history', () => {
    const storage = memoryStorage();
    let state = rememberDevice(emptyState(), { nickname: 'Sam', bytes, at: 1 });
    state = addFriend(state, { nickname: 'Alex', deviceId: 'dev-abcdef12', at: 2, id: 'f1' }).state;
    state = recordShare(state, { room: 'ABCD23', method: 'qr', at: 3, id: 's1' });
    state = rememberRoom(state, { code: 'ABCD23', at: 3 });
    save(storage, state);

    const restored = load(storage);
    expect(restored.device.nickname).toBe('Sam');
    expect(restored.friends[0]).toMatchObject({ nickname: 'Alex', deviceId: 'dev-abcdef12' });
    expect(restored.shares[0]).toMatchObject({ room: 'ABCD23', method: 'qr' });
    expect(restored.rooms[0].code).toBe('ABCD23');
  });

  test('a storage that throws does not break the session', () => {
    const hostile = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    expect(load(hostile)).toEqual(emptyState());
    expect(() => save(hostile, emptyState())).not.toThrow();
  });
});

describe('player settings', () => {
  test('defaults are sane', () => {
    expect(emptyState().settings).toEqual({ volume: 100, repeat: 'all', shuffle: false });
  });

  test('volume clamps and repeat rejects unknown values', () => {
    const loud = setSettings(emptyState(), { volume: 480 });
    expect(loud.settings.volume).toBe(100);
    const quiet = setSettings(emptyState(), { volume: -20 });
    expect(quiet.settings.volume).toBe(0);
    const odd = setSettings(emptyState(), { repeat: 'sideways' });
    expect(odd.settings.repeat).toBe('all');
    const one = setSettings(emptyState(), { repeat: 'one', shuffle: true });
    expect(one.settings).toEqual({ volume: 100, repeat: 'one', shuffle: true });
  });

  test('settings survive a save and load round trip', () => {
    const storage = memoryStorage();
    save(storage, setSettings(rememberDevice(emptyState()), { volume: 42, repeat: 'off', shuffle: true }));
    expect(load(storage).settings).toEqual({ volume: 42, repeat: 'off', shuffle: true });
  });
});

describe('device preferences', () => {
  test('prefs clamp the sleep timer and keep booleans', () => {
    const state = setPrefs(emptyState(), {
      sleepMinutes: 30,
      mono: true,
      mediaSession: false,
      wakeLock: 'yes',
      reduceMotion: true,
    });
    expect(state.prefs).toEqual({
      sleepMinutes: 30,
      mono: true,
      reduceMotion: true,
      mediaSession: false,
      wakeLock: false,
      fade: true,
      crossfade: 0,
      theme: 'auto',
      large: false,
      contrast: false,
      onboarded: false,
    });
    expect(setPrefs(state, { theme: 'dark', large: true }).prefs).toMatchObject({ theme: 'dark', large: true });
    expect(setPrefs(state, { theme: 'neon' }).prefs.theme).toBe('auto');
    expect(setPrefs(state, { sleepMinutes: 17 }).prefs.sleepMinutes).toBe(30);
    expect(setPrefs(state, { sleepMinutes: 90 }).prefs.sleepMinutes).toBe(90);
  });

  test('equalizer bands clamp to ±12 dB and ignore nonsense', () => {
    const state = setEqualizer(emptyState(), { bands: [40, -4.6, 'nope'] });
    expect(state.equalizer.bands).toEqual([12, -5, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('calibration is clamped and timestamped', () => {
    const state = setCalibration(emptyState(), { offsetMs: 240.4, at: 99 });
    expect(state.calibration).toEqual({ offsetMs: 240, at: 99 });
    expect(setCalibration(state, { offsetMs: -10 }).calibration.offsetMs).toBe(0);
    expect(setCalibration(state, { offsetMs: 9_000 }).calibration.offsetMs).toBe(1_000);
  });

  test('new fields survive a save and load round trip', () => {
    const storage = memoryStorage();
    let state = rememberDevice(emptyState(), { nickname: 'Sam', bytes, at: 1 });
    state = setEqualizer(state, { bands: [3] });
    state = setCalibration(state, { offsetMs: 180, at: 5 });
    state = setPrefs(state, { mono: true, wakeLock: true });
    save(storage, state);
    const restored = load(storage);
    expect(restored.equalizer.bands[0]).toBe(3);
    expect(restored.calibration).toEqual({ offsetMs: 180, at: 5 });
    expect(restored.prefs.mono).toBe(true);
    expect(restored.prefs.wakeLock).toBe(true);
  });
});

describe('sessions and cache', () => {
  test('sessions are capped, newest first, and finish with a duration', () => {
    let state = emptyState();
    for (let i = 0; i < MAX_SESSIONS + 4; i += 1) {
      state = recordSession(state, { room: 'WAVE23', at: i, id: `s${i}` });
    }
    expect(state.sessions).toHaveLength(MAX_SESSIONS);
    expect(state.sessions[0].id).toBe(`s${MAX_SESSIONS + 3}`);
    const finished = finishLatestSession(state, { at: MAX_SESSIONS + 500 });
    expect(finished.sessions[0].durationMs).toBe(497);
    expect(clearSessions(finished).sessions).toEqual([]);
  });

  test('anonymous sessions are never recorded', () => {
    const state = recordSession(emptyState(), { room: 'WAVE23', at: 1, anonymous: true });
    expect(state.sessions).toEqual([]);
  });

  test('localBytes reports a positive estimate', () => {
    const size = localBytes(rememberDevice(emptyState(), { nickname: 'Sam', bytes, at: 1 }));
    expect(size).toBeGreaterThan(0);
  });
});

test('output profiles are sanitised on load', () => {
  const storage = new Map();
  const shim = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };
  save(shim, { ...emptyState(), profiles: { bluetooth: { volume: 400, bands: [99] }, evil: { volume: 1 } } });
  expect(load(shim).profiles).toEqual({ bluetooth: { volume: 100, bands: [12, 0, 0, 0, 0, 0, 0, 0, 0, 0] } });
});

test('crossfade accepts only the offered lengths', () => {
  expect(setPrefs(emptyState(), { crossfade: 6 }).prefs.crossfade).toBe(6);
  expect(setPrefs(emptyState(), { crossfade: 99 }).prefs.crossfade).toBe(0);
});
