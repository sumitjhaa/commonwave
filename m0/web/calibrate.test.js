import { describe, expect, test } from 'bun:test';

import {
  CALIBRATION_CLICKS,
  calibrationLabel,
  expectedTaps,
  median,
  tapOffset,
} from './calibrate.js';

describe('median', () => {
  test('handles odd, even and empty input', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
    expect(median([Number.NaN, 5])).toBe(5);
  });
});

describe('expectedTaps', () => {
  test('the click train is bounded and evenly spaced', () => {
    const taps = expectedTaps({ count: 4, intervalMs: 600, startMs: 1_000 });
    expect(taps).toEqual([1_000, 1_600, 2_200, 2_800]);
    expect(expectedTaps({ count: 1, intervalMs: 10 }).length).toBe(2);
    expect(expectedTaps({ count: 99, intervalMs: 9_000 }).length).toBe(8);
    expect(expectedTaps().length).toBe(CALIBRATION_CLICKS);
  });
});

describe('tapOffset', () => {
  const expected = [1_000, 1_600, 2_200, 2_800];

  test('a consistent late tap becomes the output delay', () => {
    const result = tapOffset([1_180, 1_790, 2_390, 3_010], expected);
    expect(result.offsetMs).toBe(190);
    expect(result.samples).toBe(4);
  });

  test('one wild tap does not move the median', () => {
    const result = tapOffset([1_200, 1_800, 8_000, 3_000], expected);
    expect(result.offsetMs).toBe(200);
  });

  test('early taps clamp to zero and absurd values clamp to 1000', () => {
    expect(tapOffset([900, 1_500], [1_000, 1_600]).offsetMs).toBe(0);
    expect(tapOffset([9_000, 9_500], [1_000, 1_600]).offsetMs).toBe(1_000);
  });

  test('needs at least two paired taps', () => {
    expect(tapOffset([], expected)).toBeNull();
    expect(tapOffset([1_000], [1_000])).toBeNull();
    expect(tapOffset([1_000, 1_600], [1_000])).toBeNull();
  });
});

describe('calibrationLabel', () => {
  test('reads like a readout', () => {
    expect(calibrationLabel(null)).toBe('Not calibrated');
    expect(calibrationLabel({ offsetMs: 180, samples: 4 })).toBe('180 ms · 4 taps');
  });
});
