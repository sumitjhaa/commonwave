// Runs under `bun test`. Same module the browser uses, so this is not a second implementation.
import { describe, expect, test } from 'bun:test';
import { ClockSync, driftCorrection, positionAt, IGNORE_MS } from './sync.js';

describe('ClockSync', () => {
  test('symmetric delay gives an exact offset', () => {
    const clock = new ClockSync();
    // Client clock = 1000, server clock = client + 40, 25 ms each way.
    expect(clock.observe(1000, 1065, 1065, 1050)).toBe(true);
    expect(Math.abs(clock.offsetMs - 40)).toBeLessThan(0.001);
    expect(Math.abs(clock.bestRttMs - 50)).toBeLessThan(0.001);
  });

  test('asymmetric delay error is bounded by half the RTT', () => {
    const clock = new ClockSync();
    // 60 ms out, 20 ms back: RTT 80, offset error at most 40.
    clock.observe(0, 60, 60, 80);
    expect(Math.abs(clock.offsetMs)).toBeLessThanOrEqual(40);
  });

  test('rejects a sample with a much worse RTT', () => {
    const clock = new ClockSync();
    expect(clock.observe(0, 10, 10, 20)).toBe(true);
    expect(clock.observe(1000, 1400, 1400, 1800)).toBe(false);
    expect(clock.samples).toBe(1);
  });

  test('rejects bogus timestamps', () => {
    const clock = new ClockSync();
    expect(clock.observe(100, 100, 100, 50)).toBe(false); // negative RTT
    expect(clock.observe(NaN, 1, 1, 2)).toBe(false);
  });
});

describe('positionAt', () => {
  const state = { playback: { status: 'playing', started_at_ms: 10_000, position_ms: 500 } };

  test('holds the anchor before the start', () => {
    expect(positionAt(state, 9_000)).toBe(500);
  });

  test('advances after the start', () => {
    expect(positionAt(state, 10_250)).toBe(750);
  });

  test('paused and idle do not advance', () => {
    expect(positionAt({ playback: { status: 'paused', position_ms: 1234 } }, 999_999)).toBe(1234);
    expect(positionAt({ playback: { status: 'idle' } }, 999_999)).toBe(0);
  });
});

describe('driftCorrection', () => {
  test('ignores inaudible drift', () => {
    expect(driftCorrection(0)).toEqual({ kind: 'none', rate: 1 });
    expect(driftCorrection(IGNORE_MS)).toEqual({ kind: 'none', rate: 1 });
  });

  test('slows down when ahead and speeds up when behind', () => {
    expect(driftCorrection(120)).toEqual({ kind: 'rate', rate: 0.98 });
    expect(driftCorrection(-120)).toEqual({ kind: 'rate', rate: 1.02 });
  });

  test('seeks when far off', () => {
    expect(driftCorrection(600)).toEqual({ kind: 'seek', rate: 1 });
  });
});

describe('correction simulation', () => {
  test('converges from a 120 ms injected skew within 30 s at 60 fps', () => {
    const clock = new ClockSync();
    clock.offsetMs = 0;
    clock.samples = 1;
    clock.bestRttMs = 10;

    const state = { playback: { status: 'playing', started_at_ms: 1_000_000, position_ms: 0 } };
    const skew = 120; // this tab schedules 120 ms late on purpose
    const scheduledStart = state.playback.started_at_ms + skew;

    let now = state.playback.started_at_ms - 300;
    let actual = 0;
    let rate = 1;

    for (let frame = 0; frame < 60 * 30; frame += 1) {
      now += 1000 / 60;
      if (now >= scheduledStart) actual += (1000 / 60) * rate;

      const drift = actual - positionAt(state, now);
      const correction = driftCorrection(drift);
      if (correction.kind === 'rate') rate = correction.rate;
    }

    const finalDrift = actual - positionAt(state, now);
    expect(Math.abs(finalDrift)).toBeLessThan(25);
  });
});
