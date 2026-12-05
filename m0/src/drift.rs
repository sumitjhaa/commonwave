//! Drift policy: what to do when a client's playback position diverges from the room timeline.
//!
//! Thresholds are deliberately coarse. Seeking is audible, and rate changes are not, so we
//! spend most of the correction budget on a ±2% rate nudge.

/// What the player should do about a measured drift.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Correction {
    /// Leave playback alone.
    None,
    /// Nudge `playbackRate` to converge without an audible gap.
    Rate(f64),
    /// Re-seek to the timeline position; the drift is too large to hide.
    Seek,
}

/// Below this, drift is inaudible for music (one 20 ms frame).
pub const IGNORE_MS: f64 = 20.0;
/// Above this, rate correction would take too long to converge.
pub const SEEK_MS: f64 = 600.0;
/// Rate deviation used for correction (±2% is inaudible on most material).
pub const RATE_STEP: f64 = 0.02;

/// Stateless policy, kept as a type so the thresholds can later become per-room settings.
#[derive(Debug, Clone, Default)]
pub struct DriftController;

impl DriftController {
    #[must_use]
    pub fn new() -> Self {
        Self
    }

    /// Positive drift means the client is ahead of the timeline.
    #[must_use]
    pub fn evaluate(&self, drift_ms: f64) -> Correction {
        let magnitude = drift_ms.abs();
        if !magnitude.is_finite() || magnitude <= IGNORE_MS {
            return Correction::None;
        }
        if magnitude >= SEEK_MS {
            return Correction::Seek;
        }
        if drift_ms > 0.0 {
            Correction::Rate(1.0 - RATE_STEP) // ahead: slow down
        } else {
            Correction::Rate(1.0 + RATE_STEP) // behind: speed up
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_inaudible_drift() {
        let c = DriftController::new();
        assert_eq!(c.evaluate(0.0), Correction::None);
        assert_eq!(c.evaluate(20.0), Correction::None);
        assert_eq!(c.evaluate(-20.0), Correction::None);
    }

    #[test]
    fn slows_down_when_ahead_and_speeds_up_when_behind() {
        let c = DriftController::new();
        assert_eq!(c.evaluate(120.0), Correction::Rate(0.98));
        assert_eq!(c.evaluate(-120.0), Correction::Rate(1.02));
    }

    #[test]
    fn seeks_when_far_off() {
        let c = DriftController::new();
        assert_eq!(c.evaluate(600.0), Correction::Seek);
        assert_eq!(c.evaluate(-2_000.0), Correction::Seek);
    }

    #[test]
    fn rate_correction_converges_within_ten_seconds() {
        let c = DriftController::new();
        let mut drift: f64 = 200.0;
        let mut elapsed: f64 = 0.0;
        while drift.abs() > IGNORE_MS && elapsed < 10_000.0 {
            if let Correction::Rate(rate) = c.evaluate(drift) {
                // Playback advances `rate` ms per wall-clock ms, so an ahead-of-schedule
                // client (positive drift) closes the gap by (1 - rate) per ms.
                drift += (rate - 1.0) * 10.0;
                elapsed += 10.0;
            } else {
                break;
            }
        }
        assert!(drift.abs() <= IGNORE_MS, "drift {drift} after {elapsed} ms");
    }

    #[test]
    fn nan_is_ignored() {
        assert_eq!(DriftController::new().evaluate(f64::NAN), Correction::None);
    }
}
