import { describe, expect, test } from 'bun:test';

import { OUTPUT_PRESETS, resolveLatency, schedulingTarget } from './sync.js';

describe('resolveLatency', () => {
  test('known presets', () => {
    expect(resolveLatency('wired')).toBe(0);
    expect(resolveLatency('bluetooth')).toBe(200);
    expect(resolveLatency('speaker')).toBe(150);
  });

  test('custom values are clamped and sanitised', () => {
    expect(resolveLatency('custom', 240)).toBe(240);
    expect(resolveLatency('custom', '90')).toBe(90);
    expect(resolveLatency('custom', -50)).toBe(0);
    expect(resolveLatency('custom', 5_000)).toBe(1_000);
    expect(resolveLatency('custom', 'nope')).toBe(0);
    expect(resolveLatency('unknown', 200)).toBe(0);
  });

  test('every preset is well formed', () => {
    for (const preset of OUTPUT_PRESETS) {
      expect(typeof preset.id).toBe('string');
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });
});

describe('schedulingTarget', () => {
  const start = 10_000;

  test('without output delay the start is the server lead', () => {
    expect(schedulingTarget({ startedAtMs: start, serverNowMs: 8_800, positionMs: 0, latencyMs: 0 }))
      .toEqual({ leadMs: 1_200, startInMs: 1_200, positionAtStartMs: 0 });
  });

  test('bluetooth starts early by the output delay and keeps the same position', () => {
    expect(schedulingTarget({ startedAtMs: start, serverNowMs: 8_800, positionMs: 0, latencyMs: 200 }))
      .toEqual({ leadMs: 1_200, startInMs: 1_000, positionAtStartMs: 0 });
  });

  test('joining mid-track skips ahead by the part of the delay the lead cannot cover', () => {
    expect(schedulingTarget({ startedAtMs: start, serverNowMs: 10_000, positionMs: 30_000, latencyMs: 200 }))
      .toEqual({ leadMs: 0, startInMs: 0, positionAtStartMs: 30_200 });
  });

  test('a huge delay never produces a negative start or a negative position', () => {
    const target = schedulingTarget({ startedAtMs: start, serverNowMs: 9_900, positionMs: 500, latencyMs: 1_000 });
    expect(target.startInMs).toBeGreaterThanOrEqual(0);
    expect(target.positionAtStartMs).toBeGreaterThanOrEqual(500);
    // 100 ms of lead cannot cover a 1000 ms delay, so the start skips 900 ms ahead.
    expect(target.positionAtStartMs).toBe(1_400);
  });

  test('more latency never starts later', () => {
    const base = { startedAtMs: start, serverNowMs: 8_000, positionMs: 0 };
    const wire = schedulingTarget({ ...base, latencyMs: 0 });
    const bt = schedulingTarget({ ...base, latencyMs: 250 });
    expect(bt.startInMs).toBeLessThan(wire.startInMs);
  });

  test('nonsense latency degrades to zero instead of NaN', () => {
    const target = schedulingTarget({ startedAtMs: start, serverNowMs: 8_800, positionMs: 0, latencyMs: Number.NaN });
    expect(target.startInMs).toBe(1_200);
    expect(Number.isNaN(target.positionAtStartMs)).toBe(false);
  });
});
