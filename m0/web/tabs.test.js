import { describe, expect, test } from 'bun:test';

import { TABS, normaliseTab, stepTab, subOf, tabIndex } from './tabs.js';

describe('tabs', () => {
  test('hash, case and whitespace are normalised', () => {
    expect(normaliseTab('#Room')).toBe('room');
    expect(normaliseTab(' SOCIAL ')).toBe('social');
    expect(normaliseTab('social')).toBe('social');
  });

  test('unknown or empty values fall back to the player', () => {
    expect(normaliseTab('')).toBe('player');
    expect(normaliseTab('#nope')).toBe('player');
    expect(normaliseTab(undefined)).toBe('player');
  });

  test('index is always valid', () => {
    expect(tabIndex('player')).toBe(0);
    expect(tabIndex('library')).toBe(1);
    expect(tabIndex('settings')).toBe(6);
    expect(tabIndex('bogus')).toBe(0);
  });

  test('arrow movement wraps in both directions', () => {
    expect(stepTab('player', 1)).toBe('library');
    expect(stepTab('settings', 1)).toBe('player');
    expect(stepTab('player', -1)).toBe('settings');
    expect(stepTab('devices', 1)).toBe('social');
    expect(stepTab('room', 0)).toBe('room');
    expect(TABS).toHaveLength(7);
    expect(new Set(TABS).size).toBe(TABS.length);
  });

  test('every section has a unique hash-addressable name', () => {
    for (const tab of TABS) {
      expect(normaliseTab(`#${tab.toUpperCase()}`)).toBe(tab);
    }
  });
});

test('hash may carry a sub-tab', () => {
  expect(normaliseTab('#Devices/tone')).toBe('devices');
  expect(subOf('#devices/Tone')).toBe('tone');
  expect(subOf('#devices')).toBe(null);
});

test('old #sound links land on Network › Sync', () => {
  expect(normaliseTab('#sound')).toBe('network');
  expect(subOf('#sound')).toBe('sync');
  expect(TABS).not.toContain('sound');
});
