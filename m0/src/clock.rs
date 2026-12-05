//! NTP-style clock offset estimation.
//!
//! The client sends `t0`, the server answers with its receive/send timestamps `t1` and `t2`, and
//! the client records `t3` on arrival. Offset error is bounded by `rtt / 2`, so we keep the
//! sample with the lowest round trip and only accept later samples close to that best RTT.

/// One four-timestamp exchange.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Sample {
    pub t0: f64,
    pub t1: f64,
    pub t2: f64,
    pub t3: f64,
}

impl Sample {
    /// Round-trip time, excluding the server's (near-zero) processing time.
    #[must_use]
    pub fn rtt_ms(self) -> f64 {
        (self.t3 - self.t0) - (self.t2 - self.t1)
    }

    /// Offset to add to local time to obtain server time.
    #[must_use]
    pub fn offset_ms(self) -> f64 {
        ((self.t1 - self.t0) + (self.t2 - self.t3)) / 2.0
    }
}

/// Rolling offset estimate with weak outlier rejection.
#[derive(Debug, Clone, Default)]
pub struct ClockEstimator {
    offset_ms: f64,
    best_rtt_ms: Option<f64>,
    samples: u32,
}

impl ClockEstimator {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Feeds one exchange. Returns `false` if the sample was rejected.
    ///
    /// A sample is rejected when its RTT is more than 25% (plus 1 ms) worse than the best seen,
    /// which is where asymmetric queuing delay hides.
    pub fn observe(&mut self, sample: Sample) -> bool {
        let rtt = sample.rtt_ms();
        if !rtt.is_finite() || rtt < 0.0 {
            return false;
        }
        if let Some(best) = self.best_rtt_ms {
            if rtt > best * 1.25 + 1.0 {
                return false;
            }
        }

        let alpha = if self.samples == 0 { 1.0 } else { 0.2 };
        self.offset_ms = self
            .offset_ms
            .mul_add(1.0 - alpha, sample.offset_ms() * alpha);
        self.best_rtt_ms = Some(self.best_rtt_ms.map_or(rtt, |best| best.min(rtt)));
        self.samples += 1;
        true
    }

    #[must_use]
    pub fn offset_ms(&self) -> f64 {
        self.offset_ms
    }

    #[must_use]
    pub fn best_rtt_ms(&self) -> Option<f64> {
        self.best_rtt_ms
    }

    #[must_use]
    pub fn samples(&self) -> u32 {
        self.samples
    }

    /// Converts a local timestamp into the server's timeline.
    #[must_use]
    pub fn server_time(&self, local_ms: f64) -> f64 {
        local_ms + self.offset_ms
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(t0: f64, one_way: f64, server_skew: f64) -> Sample {
        // Server clock = client clock + server_skew.
        Sample {
            t0,
            t1: t0 + one_way + server_skew,
            t2: t0 + one_way + server_skew,
            t3: t0 + one_way * 2.0,
        }
    }

    #[test]
    fn symmetric_delay_gives_exact_offset() {
        let mut clock = ClockEstimator::new();
        assert!(clock.observe(sample(1_000.0, 25.0, 40.0)));
        assert!((clock.offset_ms() - 40.0).abs() < 0.01);
        assert!((clock.best_rtt_ms().unwrap() - 50.0).abs() < 0.01);
        assert_eq!(clock.samples(), 1);
    }

    #[test]
    fn asymmetric_delay_error_is_bounded_by_half_rtt() {
        // Outbound 60 ms, inbound 20 ms: RTT 80, offset error +20 (half the asymmetry).
        let mut clock = ClockEstimator::new();
        clock.observe(Sample {
            t0: 0.0,
            t1: 60.0,
            t2: 60.0,
            t3: 80.0,
        });
        let error = (clock.offset_ms() - 0.0).abs();
        assert!(error <= 40.0, "error {error} exceeded half of RTT");
    }

    #[test]
    fn outlier_with_worse_rtt_is_rejected() {
        let mut clock = ClockEstimator::new();
        assert!(clock.observe(sample(0.0, 10.0, 0.0)));
        assert!(
            !clock.observe(sample(1_000.0, 400.0, 300.0)),
            "slow sample must be rejected"
        );
        assert_eq!(clock.samples(), 1);
        assert!(clock.offset_ms().abs() < 0.01);
    }

    #[test]
    fn negative_or_non_finite_rtt_is_rejected() {
        let mut clock = ClockEstimator::new();
        // t3 before t0: bogus.
        assert!(!clock.observe(Sample {
            t0: 100.0,
            t1: 100.0,
            t2: 100.0,
            t3: 50.0
        }));
        assert!(!clock.observe(Sample {
            t0: f64::NAN,
            t1: 1.0,
            t2: 1.0,
            t3: 2.0
        }));
    }

    #[test]
    fn server_time_applies_offset() {
        let mut clock = ClockEstimator::new();
        clock.observe(sample(0.0, 5.0, 500.0));
        assert!((clock.server_time(1_000.0) - 1_500.0).abs() < 0.5);
    }
}
