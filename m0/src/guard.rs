//! Trust-boundary checks for the public edge: WebSocket origin, join rate limits, admin token.
//!
//! Pure and in-memory, like the rest of M0. Each check answers one yes/no question so the
//! handlers stay readable and the rules are unit-tested here.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Instant;

/// A browser always sends `Origin` on a WebSocket upgrade. Accept it when its host matches the
/// `Host` the page was served from, or when it is in the configured allowlist (reverse proxies,
/// LAN hostnames). A missing `Origin` is a non-browser client (tests, CLI tools) and is allowed:
/// the attack this stops is a foreign web page driving a visitor's browser into a room.
#[must_use]
pub fn origin_allowed(origin: Option<&str>, host: Option<&str>, allow: &[String]) -> bool {
    let Some(origin) = origin.map(str::trim) else {
        return true;
    };
    if allow
        .iter()
        .any(|allowed| allowed == "*" || allowed.eq_ignore_ascii_case(origin))
    {
        return true;
    }
    let origin_host = origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))
        .unwrap_or("");
    host.is_some_and(|host| {
        !origin_host.is_empty() && origin_host.eq_ignore_ascii_case(host.trim())
    })
}

/// Parses `COMMONWAVE_ALLOWED_ORIGINS` (comma-separated, trailing slashes ignored).
#[must_use]
pub fn parse_origins(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|item| item.trim().trim_end_matches('/').to_owned())
        .filter(|item| !item.is_empty())
        .collect()
}

/// Compares secrets without stopping at the first different byte.
#[must_use]
pub fn same_secret(supplied: &str, expected: &str) -> bool {
    let (a, b) = (supplied.as_bytes(), expected.as_bytes());
    let mut diff = a.len() ^ b.len();
    for (index, byte) in b.iter().enumerate() {
        diff |= usize::from(a.get(index).copied().unwrap_or(0) ^ byte);
    }
    diff == 0
}

/// A token bucket. Joins use it per IP; each socket uses one for all its messages.
#[derive(Clone, Copy)]
pub struct Bucket {
    tokens: f64,
    at: Instant,
}

impl Bucket {
    #[must_use]
    pub fn full(burst: f64) -> Self {
        Self {
            tokens: burst,
            at: Instant::now(),
        }
    }

    /// `Ok` spends one token; `Err(seconds)` until the next one.
    pub fn take(&mut self, now: Instant, burst: f64, per_sec: f64) -> Result<(), u64> {
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.tokens = (self.tokens + elapsed * per_sec).min(burst);
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            Ok(())
        } else {
            Err(((1.0 - self.tokens) / per_sec).ceil().max(1.0) as u64)
        }
    }
}

/// Token buckets for joins: one per IP and one global, kept separate so a school or a shared
/// NAT exhausting its own budget never locks out everyone else, and a flood from many IPs is
/// still capped. A room code is never locked.
pub struct JoinLimiter {
    per_ip: Mutex<HashMap<IpAddr, Bucket>>,
    global: Mutex<Bucket>,
    ip_burst: f64,
    ip_rate: f64,
    global_burst: f64,
    global_rate: f64,
}

/// Past this many tracked IPs, full (idle) buckets are dropped; bounds memory under a spray.
const MAX_TRACKED_IPS: usize = 10_000;

impl JoinLimiter {
    /// `burst` joins at once, refilled at `per_sec`.
    #[must_use]
    pub fn new(ip_burst: u32, ip_per_sec: f64, global_burst: u32, global_per_sec: f64) -> Self {
        Self {
            per_ip: Mutex::new(HashMap::new()),
            global: Mutex::new(Bucket {
                tokens: f64::from(global_burst),
                at: Instant::now(),
            }),
            ip_burst: f64::from(ip_burst),
            ip_rate: ip_per_sec,
            global_burst: f64::from(global_burst),
            global_rate: global_per_sec,
        }
    }

    /// `Ok` admits one join; `Err(seconds)` is the `Retry-After` value.
    pub fn check(&self, ip: IpAddr, now: Instant) -> Result<(), u64> {
        {
            let mut map = self.per_ip.lock().expect("limiter mutex not poisoned");
            if map.len() >= MAX_TRACKED_IPS {
                let (burst, rate) = (self.ip_burst, self.ip_rate);
                map.retain(|_, b| {
                    b.tokens + now.saturating_duration_since(b.at).as_secs_f64() * rate < burst
                });
            }
            let bucket = map.entry(ip).or_insert(Bucket {
                tokens: self.ip_burst,
                at: now,
            });
            bucket.take(now, self.ip_burst, self.ip_rate)?;
        }
        self.global
            .lock()
            .expect("limiter mutex not poisoned")
            .take(now, self.global_burst, self.global_rate)
    }
}

impl Default for JoinLimiter {
    /// 20 joins at once then one every 2 s per IP; 300 at once then 50/s for the process.
    fn default() -> Self {
        Self::new(20, 0.5, 300, 50.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn origin_must_match_host_or_allowlist() {
        let none: Vec<String> = Vec::new();
        assert!(origin_allowed(None, Some("a:3000"), &none));
        assert!(origin_allowed(Some("http://a:3000"), Some("a:3000"), &none));
        assert!(origin_allowed(
            Some("https://A:3000"),
            Some("a:3000"),
            &none
        ));
        assert!(!origin_allowed(
            Some("https://evil.example"),
            Some("a:3000"),
            &none
        ));
        assert!(!origin_allowed(Some("null"), Some("a:3000"), &none));
        assert!(!origin_allowed(Some("https://a:3000"), None, &none));
        let allow = parse_origins(" https://party.lan/ , ,http://10.0.0.2:3000");
        assert_eq!(allow, vec!["https://party.lan", "http://10.0.0.2:3000"]);
        assert!(origin_allowed(
            Some("https://party.lan"),
            Some("proxy"),
            &allow
        ));
        assert!(origin_allowed(Some("https://x"), None, &["*".to_owned()]));
    }

    #[test]
    fn secrets_compare_exactly() {
        assert!(same_secret("token-1", "token-1"));
        assert!(!same_secret("token-2", "token-1"));
        assert!(!same_secret("token-1x", "token-1"));
        assert!(!same_secret("", "token-1"));
        assert!(!same_secret("token", "token-1"));
    }

    #[test]
    fn per_ip_budget_refills_and_is_separate_from_others() {
        let limiter = JoinLimiter::new(2, 1.0, 100, 100.0);
        let a: IpAddr = "10.0.0.1".parse().unwrap();
        let b: IpAddr = "10.0.0.2".parse().unwrap();
        let t = Instant::now();
        assert!(limiter.check(a, t).is_ok());
        assert!(limiter.check(a, t).is_ok());
        assert_eq!(limiter.check(a, t), Err(1));
        assert!(limiter.check(b, t).is_ok(), "another IP is unaffected");
        assert!(limiter.check(a, t + Duration::from_millis(1_100)).is_ok());
    }

    #[test]
    fn global_ceiling_caps_many_ips() {
        let limiter = JoinLimiter::new(5, 1.0, 3, 0.5);
        let t = Instant::now();
        for i in 0..3u8 {
            assert!(limiter.check(IpAddr::from([10, 0, 0, i]), t).is_ok());
        }
        assert_eq!(limiter.check(IpAddr::from([10, 0, 0, 9]), t), Err(2));
    }
}
