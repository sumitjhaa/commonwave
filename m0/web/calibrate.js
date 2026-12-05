// Output-delay calibration maths.
//
// Bluetooth and smart speakers add latency the browser cannot report. We play a short burst of
// clicks at known times and measure when the listener taps. The median tap offset is a robust
// estimate of the device's output delay: one late tap does not move the result.
//
// Pure functions only, so the UI and `bun test` share one implementation.

export const CALIBRATION_CLICKS = 4;
export const CALIBRATION_INTERVAL_MS = 600;
export const MAX_OFFSET_MS = 1_000;

/** Sorted middle value; even-length inputs average the two middle samples. */
export function median(values) {
  const numbers = (values || [])
    .map(Number)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (numbers.length === 0) return 0;
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2 === 0
    ? (numbers[middle - 1] + numbers[middle]) / 2
    : numbers[middle];
}

/** Expected arrival times for the click train, relative to its first click. */
export function expectedTaps({
  count = CALIBRATION_CLICKS,
  intervalMs = CALIBRATION_INTERVAL_MS,
  startMs = 0,
} = {}) {
  const total = Math.max(2, Math.min(8, Math.round(count) || CALIBRATION_CLICKS));
  const gap = Math.max(250, Math.min(2_000, Number(intervalMs) || CALIBRATION_INTERVAL_MS));
  return Array.from({ length: total }, (_, index) => startMs + index * gap);
}

/**
 * Tap times minus expected times. Returns `null` until there are at least two taps.
 * The median is clamped to a physically plausible output delay.
 */
export function tapOffset(tapTimes = [], expectedTimes = []) {
  const taps = tapTimes.map(Number).filter((value) => Number.isFinite(value));
  const expected = expectedTimes.map(Number).filter((value) => Number.isFinite(value));
  if (taps.length < 2 || taps.length !== expected.length) return null;

  const offsets = taps.map((tap, index) => tap - expected[index]);
  const middle = median(offsets);
  const offsetMs = Math.round(
    Math.min(MAX_OFFSET_MS, Math.max(0, middle)),
  );
  return { offsetMs, samples: taps.length, offsets };
}

/** A readable one-line result for the calibration panel. */
export function calibrationLabel(result) {
  if (!result) return 'Not calibrated';
  return `${result.offsetMs} ms · ${result.samples} taps`;
}
