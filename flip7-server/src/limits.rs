//! Limits on what one address can ask for.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::http::HeaderMap;

/// Largest WebSocket message from a client. Real ones are under 5 KB, the
/// longest being an account token.
pub const MAX_WS_MESSAGE: usize = 16 * 1024;
/// Largest ordinary request body.
pub const MAX_BODY: usize = 16 * 1024;
pub const MAX_SPECTATORS: usize = 20;
/// Rooms one address may have open at once.
pub const MAX_ROOMS_PER_IP: usize = 10;
pub const MAX_SOCKETS_PER_IP: usize = 60;
/// What one connection may send in the long run.
pub const MESSAGES_PER_SECOND: f64 = 10.0;
/// Replay links one address may turn on or off in ten minutes, and shared
/// replays it may open.
pub const MAX_SHARES: usize = 120;
pub const MAX_SHARED_VIEWS: usize = 300;

const MINUTE: Duration = Duration::from_secs(60);

/// An address, or the /64 network of an IPv6 one, since a household has a whole
/// network of those.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct IpKey(IpAddr);

impl From<IpAddr> for IpKey {
    fn from(ip: IpAddr) -> Self {
        Self(match ip.to_canonical() {
            IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from(u128::from(v6) & !u128::from(u64::MAX))),
            v4 => v4,
        })
    }
}

/// Who is asking. Behind a proxy every connection comes from the proxy, which
/// names the client in `X-Real-IP`; only then may the header be believed.
pub fn client(headers: &HeaderMap, peer: IpAddr, behind_proxy: bool) -> IpKey {
    let named = headers
        .get("x-real-ip")
        .filter(|_| behind_proxy)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok());
    IpKey::from(named.unwrap_or(peer))
}

/// At most `most` in any `window`, for each key.
pub struct RateLimiter<K> {
    most: usize,
    window: Duration,
    hits: Mutex<HashMap<K, VecDeque<Instant>>>,
}

impl<K: Eq + Hash> RateLimiter<K> {
    pub fn new(most: usize, window: Duration) -> Self {
        Self {
            most,
            window,
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Count one more, or say no.
    pub fn allow(&self, key: K, now: Instant) -> bool {
        let mut hits = self.hits.lock().unwrap_or_else(|p| p.into_inner());
        let recent = |t: &Instant| now.saturating_duration_since(*t) < self.window;
        hits.retain(|_, times| times.back().is_some_and(recent));
        let times = hits.entry(key).or_default();
        while times.front().is_some_and(|t| !recent(t)) {
            times.pop_front();
        }
        let allowed = times.len() < self.most;
        if allowed {
            times.push_back(now);
        }
        allowed
    }
}

/// Everything counted per address.
pub struct IpLimits {
    pub create: RateLimiter<IpKey>,
    /// Looking up a room, joining and watching, which also keeps anyone from
    /// guessing room codes.
    pub join: RateLimiter<IpKey>,
    /// Turning a replay link on or off.
    pub share: RateLimiter<IpKey>,
    /// Opening a shared replay.
    pub shared_view: RateLimiter<IpKey>,
}

impl Default for IpLimits {
    fn default() -> Self {
        Self {
            create: RateLimiter::new(20, 10 * MINUTE),
            join: RateLimiter::new(60, MINUTE),
            share: RateLimiter::new(MAX_SHARES, 10 * MINUTE),
            shared_view: RateLimiter::new(MAX_SHARED_VIEWS, 10 * MINUTE),
        }
    }
}

/// How fast one connection may send: a burst, then a steady rate.
pub struct Allowance {
    per_second: f64,
    left: f64,
    at: Instant,
}

impl Allowance {
    const BURST: f64 = 30.0;

    pub fn new(per_second: f64, now: Instant) -> Self {
        Self {
            per_second,
            left: Self::BURST,
            at: now,
        }
    }

    pub fn spend(&mut self, now: Instant) -> bool {
        let earned = now.saturating_duration_since(self.at).as_secs_f64() * self.per_second;
        self.left = (self.left + earned).min(Self::BURST) - 1.0;
        self.at = now;
        self.left >= 0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_each_key_in_a_sliding_window() {
        let limiter = RateLimiter::new(3, MINUTE);
        let start = Instant::now();
        for _ in 0..3 {
            assert!(limiter.allow('a', start));
        }
        assert!(!limiter.allow('a', start));
        assert!(limiter.allow('b', start));
        assert!(limiter.allow('a', start + MINUTE));
    }

    #[test]
    fn believes_a_header_only_behind_a_proxy() {
        let peer: IpAddr = "172.18.0.2".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", "203.0.113.9".parse().unwrap());
        assert_eq!(client(&headers, peer, false), IpKey::from(peer));
        assert_ne!(client(&headers, peer, true), IpKey::from(peer));
        headers.insert("x-real-ip", "nonsense".parse().unwrap());
        assert_eq!(client(&headers, peer, true), IpKey::from(peer));
    }

    #[test]
    fn a_household_shares_one_ipv6_network() {
        let key = |ip: &str| IpKey::from(ip.parse::<IpAddr>().unwrap());
        assert_eq!(key("2001:db8:1:2::1"), key("2001:db8:1:2:ffff::9"));
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
        assert_eq!(key("::ffff:203.0.113.9"), key("203.0.113.9"));
    }

    #[test]
    fn allowance_runs_out_and_comes_back() {
        let start = Instant::now();
        let mut allowance = Allowance::new(MESSAGES_PER_SECOND, start);
        assert_eq!((0..40).filter(|_| allowance.spend(start)).count(), 30);
        assert!(allowance.spend(start + Duration::from_secs(3)));
    }
}
