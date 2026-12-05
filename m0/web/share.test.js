import { describe, expect, test } from 'bun:test';

import {
  ALPHABET,
  CODE_LENGTH,
  canNativeShare,
  inviteMessage,
  sharedRoom,
  methodLabel,
  normaliseCode,
  randomCode,
  roomFromLocation,
  shareUrl,
} from './share.js';

describe('randomCode', () => {
  test('honours the injected source', () => {
    expect(randomCode(() => 0)).toBe('A'.repeat(CODE_LENGTH));
    expect(randomCode(() => 0.999_999)).toBe(ALPHABET.at(-1).repeat(CODE_LENGTH));
  });

  test('never emits ambiguous characters', () => {
    for (let i = 0; i < 300; i += 1) {
      const code = randomCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
      expect(normaliseCode(code)).toBe(code);
    }
  });
});

describe('normaliseCode', () => {
  test('mirrors the server rules', () => {
    expect(normaliseCode(' abcd23 ')).toBe('ABCD23');
    expect(normaliseCode('ABCD-23')).toBe('ABCD23');
    expect(normaliseCode('abcd')).toBeNull();
    expect(normaliseCode('ABCD2O')).toBeNull();
    expect(normaliseCode('ABCD23X')).toBeNull();
    expect(normaliseCode('')).toBeNull();
    expect(normaliseCode(null)).toBeNull();
    expect(normaliseCode(42)).toBeNull();
  });
});

describe('roomFromLocation', () => {
  test('prefers /r/CODE', () => {
    expect(roomFromLocation('/r/ABCD23', '')).toBe('ABCD23');
    expect(roomFromLocation('/r/abcd23/', '?room=ZZZZ99')).toBe('ABCD23');
    expect(roomFromLocation('/r/not-a-code', '')).toBeNull();
  });

  test('falls back to ?room=', () => {
    expect(roomFromLocation('/', '?room=ABCD23')).toBe('ABCD23');
    expect(roomFromLocation('/anything', '?room=nope')).toBeNull();
    expect(roomFromLocation('/', '')).toBeNull();
    expect(roomFromLocation(undefined, undefined)).toBeNull();
  });
});

describe('shareUrl', () => {
  test('drops a trailing slash and normalises the code', () => {
    expect(shareUrl('https://wave.example/', 'abcd23')).toBe('https://wave.example/r/ABCD23');
    expect(shareUrl('http://127.0.0.1:3000', 'ABCD23')).toBe('http://127.0.0.1:3000/r/ABCD23');
    expect(shareUrl('https://wave.example', 'ABCD23')).toBe('https://wave.example/r/ABCD23');
  });
});

describe('invites', () => {
  test('include who, the link and the code', () => {
    const text = inviteMessage('Sam', 'https://wave.example/r/ABCD23', 'ABCD23');
    expect(text).toContain('Sam');
    expect(text).toContain('https://wave.example/r/ABCD23');
    expect(text).toContain('ABCD23');
    expect(inviteMessage('  ', 'u', 'c')).toContain('Someone');
  });

  test('native share is detected, not assumed', () => {
    expect(canNativeShare({ share: () => {} })).toBe(true);
    expect(canNativeShare({})).toBe(false);
    expect(canNativeShare(undefined)).toBe(false);
  });

  test('history labels are human', () => {
    expect(methodLabel('qr')).toBe('QR code');
    expect(methodLabel('native')).toBe('Share sheet');
    expect(methodLabel('unknown')).toBe('Link');
  });
});

test('invite adds the LAN address only when it differs', () => {
  expect(inviteMessage('Sam', 'http://a/r/X', 'X', 'http://10.0.0.2:3000/r/X')).toContain('same Wi-Fi or hotspot: http://10.0.0.2:3000/r/X');
  expect(inviteMessage('Sam', 'http://a/r/X', 'X', 'http://a/r/X')).not.toContain('Wi-Fi');
});

test('a shared link opens its room', () => {
  expect(sharedRoom('?text=Join%20https%3A%2F%2Fx.app%2Fr%2Fab2cd3%20now')).toBe('AB2CD3');
  expect(sharedRoom('?url=https://x.app/r/QWERTY')).toBe('QWERTY');
  expect(sharedRoom('?text=hello')).toBe(null);
  expect(sharedRoom('')).toBe(null);
});
