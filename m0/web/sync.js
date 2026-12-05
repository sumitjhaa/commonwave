// Clock sync, timeline position, and drift policy.
// Pure functions only, so the browser and `bun test` run exactly the same code.

/** Below this, drift is inaudible for music. */
export const IGNORE_MS = 20;
/** Above this, rate correction would take too long; re-seek instead. */
export const SEEK_MS = 600;
/** ±2% is inaudible on most material and converges in seconds. */
export const RATE_STEP = 0.02;

/**
 * NTP-style offset estimator. Keeps the lowest-RTT sample and rejects samples whose RTT is
 * more than 25% (plus 1 ms) worse than the best seen.
 */
export class ClockSync {
  constructor() {
    this.offsetMs = 0;
    this.bestRttMs = Infinity;
    this.samples = 0;
    this.lastRttMs = NaN;
  }

  /** @returns {boolean} whether the sample was accepted. */
  observe(t0, t1, t2, t3) {
    const rtt = (t3 - t0) - (t2 - t1);
    if (!Number.isFinite(rtt) || rtt < 0) return false;
    if (this.samples > 0 && rtt > this.bestRttMs * 1.25 + 1) return false;

    const offset = ((t1 - t0) + (t2 - t3)) / 2;
    const alpha = this.samples === 0 ? 1 : 0.2;
    this.offsetMs = this.offsetMs * (1 - alpha) + offset * alpha;
    this.bestRttMs = Math.min(this.bestRttMs, rtt);
    this.lastRttMs = rtt;
    this.samples += 1;
    return true;
  }

  /** Local Date.now() plus offset (+ optional simulated skew, used by the demo). */
  serverNow(extraMs = 0) {
    return Date.now() + this.offsetMs + extraMs;
  }
}

/** Position on the room timeline at a server timestamp. */
export function positionAt(state, serverNowMs) {
  const playback = state?.playback;
  if (!playback) return 0;
  if (playback.status === 'playing') {
    return playback.position_ms + Math.max(0, serverNowMs - playback.started_at_ms);
  }
  if (playback.status === 'paused') return playback.position_ms;
  return 0;
}

/**
 * Output delay is the gap between "we handed the browser a sample" and "it left the speaker".
 * Wired is a few milliseconds; Bluetooth A2DP adds 150–250 ms and the browser cannot route
 * audio to a device or read that number, so it has to be chosen or calibrated.
 */
export const OUTPUT_PRESETS = [
  { id: 'wired', label: 'Wired / built-in', ms: 0 },
  { id: 'bluetooth', label: 'Bluetooth (A2DP)', ms: 200 },
  { id: 'speaker', label: 'Smart speaker', ms: 150 },
  { id: 'custom', label: 'Custom', ms: null },
  { id: 'auto', label: 'Auto (measured)', ms: null },
];

/** Preset id + custom value → milliseconds, clamped to something physically sane. */
export function resolveLatency(presetId, customMs = 0) {
  const preset = OUTPUT_PRESETS.find((entry) => entry.id === presetId);
  if (!preset) return 0;
  // custom: the user's value; auto: the live measurement, passed in by the caller
  const raw = preset.ms === null ? Number(customMs) : preset.ms;
  if (!Number.isFinite(raw)) return 0;
  return Math.min(1_000, Math.max(0, raw));
}

/**
 * Where to start the buffer so the sound leaves the speaker on the room timeline.
 *
 * With `L` output latency and a `lead` before the start: if the lead is long enough we start
 * `L` early at the anchor position (the first `L` ms is heard before the downbeat, which is
 * inaudible for a looped bed); if we are joining mid-track we cannot start early, so we skip
 * `L - lead` ms into the material instead.
 */
export function schedulingTarget({ startedAtMs, serverNowMs, positionMs, latencyMs = 0 }) {
  const latency = Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0;
  const leadMs = Math.max(0, startedAtMs - serverNowMs);
  const startInMs = Math.max(0, leadMs - latency);
  const positionAtStartMs = positionMs + Math.max(0, latency - leadMs);
  return { leadMs, startInMs, positionAtStartMs };
}

/** What to do about a measured drift (positive = ahead of the timeline). */
export function driftCorrection(driftMs) {
  const magnitude = Math.abs(driftMs);
  if (!Number.isFinite(magnitude) || magnitude <= IGNORE_MS) return { kind: 'none', rate: 1 };
  if (magnitude >= SEEK_MS) return { kind: 'seek', rate: 1 };
  return { kind: 'rate', rate: driftMs > 0 ? 1 - RATE_STEP : 1 + RATE_STEP };
}
