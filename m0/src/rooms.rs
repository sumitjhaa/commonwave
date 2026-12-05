//! Room registry: shareable codes, membership, and one broadcast channel per room.
//!
//! A room code is the whole capability: whoever holds it can join. Codes are short enough to
//! say out loud (`ABCD23`), so the alphabet drops characters that are easy to confuse (I, O,
//! 0, 1). Anything that holds live state lives behind `RoomHandle`.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::broadcast;

use crate::protocol::{MemberStatus, MemberView, QueueItem, RoomPolicy, ServerMsg};
use crate::room::{Room, RoomSnapshot, Track};

/// Upper bound on simultaneously live rooms in one process. Empty rooms are kept so a
/// timeline survives a short disconnect, so this is also the memory bound.
pub const MAX_ROOMS: usize = 500;
/// An empty room, its timeline and its history are deleted after this long. This is the
/// server's whole retention policy: closing a room deletes its history.
pub const EMPTY_ROOM_TTL: Duration = Duration::from_secs(10 * 60);
/// The product target is 100 listeners per room; M0 enforces the same ceiling.
pub const MAX_MEMBERS: usize = 100;
/// Length of a room code.
pub const CODE_LEN: usize = 6;
/// Nicknames are display-only and capped so a roster line always fits.
pub const MAX_NICKNAME: usize = 32;
/// Server-side activity history is bounded; M0 is deliberately in-memory.
pub const MAX_HISTORY: usize = 200;
/// The one public name an anonymous member ever gets.
pub const ANONYMOUS_NAME: &str = "Anonymous";
const MAX_DEVICE_ID: usize = 64;
const MIN_DEVICE_ID: usize = 8;
const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// Why a join was refused. Each variant maps to one client-facing sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinError {
    /// Not a well-formed room code.
    InvalidCode,
    /// This room already has `MAX_MEMBERS` listeners.
    RoomFull,
    /// The process is already tracking `MAX_ROOMS` rooms.
    ServerFull,
    /// The host locked the room.
    Locked,
}

impl JoinError {
    #[must_use]
    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidCode => "that room code is not valid",
            Self::RoomFull => "this room is full (100 listeners)",
            Self::ServerFull => "the server is at capacity, try again shortly",
            Self::Locked => "this room is locked by its host",
        }
    }
}

/// Accepts `abcd23`, ` ABCD23 `, `ABCD-23`; rejects anything that is not exactly six
/// characters of the room alphabet. Normalising here means links and QR codes can be typed
/// by hand without the server keeping several spellings of one room.
#[must_use]
pub fn normalise_code(raw: &str) -> Option<String> {
    let code: String = raw
        .trim()
        .chars()
        .filter(|c| *c != '-' && *c != ' ')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if code.len() != CODE_LEN {
        return None;
    }
    if code.bytes().all(|b| ALPHABET.contains(&b)) {
        Some(code)
    } else {
        None
    }
}

/// A fresh room code from OS entropy.
#[must_use]
pub fn random_code() -> String {
    (0..CODE_LEN)
        .map(|_| {
            let index = fastrand::usize(0..ALPHABET.len());
            char::from(ALPHABET[index])
        })
        .collect()
}

/// Display name: whitespace collapsed, capped, never empty.
fn sanitize_nickname(raw: &str, key: u64) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let capped: String = collapsed.chars().take(MAX_NICKNAME).collect();
    if capped.is_empty() {
        format!("Listener {key}")
    } else {
        capped
    }
}

/// Device id: kept if it looks like an id, otherwise derived from the member key. A client
/// that lies here only fails to match its own friends list.
fn sanitize_device(raw: Option<&str>, key: u64) -> String {
    raw.map(str::trim)
        .filter(|id| {
            id.len() >= MIN_DEVICE_ID
                && id.len() <= MAX_DEVICE_ID
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .map_or_else(|| format!("dev-{key:04}"), str::to_owned)
}

/// The identity used to join. Kept separate from `MemberView` so the server can decide what
/// anonymous means in one place instead of trusting the client's roster fields.
#[derive(Debug, Clone, Copy)]
pub struct JoinIdentity<'a> {
    pub nickname: &'a str,
    pub device_id: Option<&'a str>,
    pub anonymous: bool,
}

/// The identified part of a history entry. This is never serialised for anonymous members.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryActor {
    pub member_id: String,
    pub nickname: String,
    pub device_id: String,
}

/// One server-side activity record. Anonymous events carry `anonymous: true`, `actor: null`
/// and no free-form detail, so neither the admin endpoint nor an in-memory dump can recover
/// who did it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryEntry {
    pub at_ms: i64,
    pub kind: String,
    pub anonymous: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor: Option<HistoryActor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl HistoryEntry {
    /// Builds an entry for an identified member, or a redacted one for an anonymous member.
    #[must_use]
    pub fn for_member(at_ms: i64, kind: &str, member: &MemberView, detail: Option<String>) -> Self {
        if member.anonymous {
            return Self {
                at_ms,
                kind: kind.to_owned(),
                anonymous: true,
                actor: None,
                // Identity protection is stronger than audit detail: drop it all.
                detail: None,
            };
        }
        Self {
            at_ms,
            kind: kind.to_owned(),
            anonymous: false,
            actor: Some(HistoryActor {
                member_id: member.member_id.clone(),
                nickname: member.nickname.clone(),
                device_id: member.device_id.clone(),
            }),
            detail,
        }
    }

    /// A server event with no member attached (for example a room-level rotation).
    #[must_use]
    pub fn server(at_ms: i64, kind: &str, detail: Option<String>) -> Self {
        Self {
            at_ms,
            kind: kind.to_owned(),
            anonymous: false,
            actor: None,
            detail,
        }
    }
}

/// One room's live state: the timeline, its members, and its fan-out channel.
pub struct RoomHandle {
    code: String,
    room: Mutex<Room>,
    members: Mutex<BTreeMap<u64, MemberView>>,
    history: Mutex<VecDeque<HistoryEntry>>,
    policy: Mutex<RoomPolicy>,
    /// Set when the last member leaves; cleared on the next join.
    empty_since: Mutex<Option<Instant>>,
    queue: Mutex<Vec<QueueItem>>,
    tx: broadcast::Sender<String>,
}

/// Shared-queue cap: enough for a party, bounded per room.
pub const MAX_QUEUE: usize = 50;

/// Counts votes and orders most-voted first; ties keep suggestion order (stable sort).
fn settle(queue: &mut [QueueItem]) {
    for item in queue.iter_mut() {
        item.votes = item.voters.len();
    }
    queue.sort_by_key(|item| std::cmp::Reverse(item.votes));
}

impl RoomHandle {
    fn new(code: String) -> Self {
        let (tx, _keepalive) = broadcast::channel(128);
        Self {
            code,
            room: Mutex::new(Room::new()),
            members: Mutex::new(BTreeMap::new()),
            history: Mutex::new(VecDeque::with_capacity(MAX_HISTORY)),
            policy: Mutex::new(RoomPolicy::default()),
            empty_since: Mutex::new(None),
            queue: Mutex::new(Vec::new()),
            tx,
        }
    }

    #[must_use]
    pub fn code(&self) -> &str {
        &self.code
    }

    #[must_use]
    pub fn snapshot(&self) -> RoomSnapshot {
        self.room
            .lock()
            .expect("room mutex not poisoned")
            .snapshot()
    }

    /// Applies a command to the timeline and returns the new snapshot.
    pub fn apply(&self, command: impl FnOnce(&mut Room) -> RoomSnapshot) -> RoomSnapshot {
        let mut room = self.room.lock().expect("room mutex not poisoned");
        command(&mut room)
    }

    /// Current roster in join order; the first member is the host.
    #[must_use]
    pub fn members(&self) -> Vec<MemberView> {
        self.members
            .lock()
            .expect("members mutex not poisoned")
            .values()
            .enumerate()
            .map(|(index, member)| MemberView {
                host: index == 0,
                ..member.clone()
            })
            .collect()
    }

    /// True when `key` is the longest-present member.
    #[must_use]
    pub fn is_host(&self, key: u64) -> bool {
        self.members
            .lock()
            .expect("members mutex not poisoned")
            .keys()
            .next()
            == Some(&key)
    }

    #[must_use]
    pub fn policy(&self) -> RoomPolicy {
        *self.policy.lock().expect("policy mutex not poisoned")
    }

    pub fn queue(&self) -> Vec<QueueItem> {
        self.queue.lock().expect("queue mutex not poisoned").clone()
    }

    /// Adds a track (or votes for it if already queued). False when the queue is full.
    pub fn queue_add(&self, track: Track, key: u64) -> bool {
        let mut queue = self.queue.lock().expect("queue mutex not poisoned");
        if let Some(item) = queue.iter_mut().find(|item| item.track.id == track.id) {
            if !item.voters.contains(&key) {
                item.voters.push(key);
            }
        } else if queue.len() < MAX_QUEUE {
            queue.push(QueueItem {
                track,
                votes: 0,
                voters: vec![key],
            });
        } else {
            return false;
        }
        settle(&mut queue);
        true
    }

    /// Toggles `key`'s vote; false when the id is not queued.
    pub fn queue_vote(&self, id: &str, key: u64) -> bool {
        let mut queue = self.queue.lock().expect("queue mutex not poisoned");
        let Some(item) = queue.iter_mut().find(|item| item.track.id == id) else {
            return false;
        };
        if let Some(at) = item.voters.iter().position(|voter| *voter == key) {
            item.voters.remove(at);
        } else {
            item.voters.push(key);
        }
        settle(&mut queue);
        true
    }

    fn queue_vote_drop(&self, key: u64) {
        let mut queue = self.queue.lock().expect("queue mutex not poisoned");
        for item in queue.iter_mut() {
            item.voters.retain(|voter| *voter != key);
        }
        settle(&mut queue);
    }

    /// Drops a row (host removal, or the track started playing).
    pub fn queue_remove(&self, id: &str) -> bool {
        let mut queue = self.queue.lock().expect("queue mutex not poisoned");
        let before = queue.len();
        queue.retain(|item| item.track.id != id);
        before != queue.len()
    }

    /// Host-only; the caller checks `is_host`.
    pub fn set_policy(&self, policy: RoomPolicy) {
        *self.policy.lock().expect("policy mutex not poisoned") = policy;
    }

    /// Registry key for a public member id, so a host can name someone to remove.
    #[must_use]
    pub fn key_of(&self, member_id: &str) -> Option<u64> {
        self.members
            .lock()
            .expect("members mutex not poisoned")
            .iter()
            .find(|(_, member)| member.member_id == member_id)
            .map(|(key, _)| *key)
    }

    /// Stores a member's self-report. Returns true when it changed, so the roster is only
    /// re-broadcast when there is something new to show.
    pub fn set_status(&self, key: u64, status: MemberStatus) -> bool {
        let mut members = self.members.lock().expect("members mutex not poisoned");
        match members.get_mut(&key) {
            Some(member) if member.status.as_ref() != Some(&status) => {
                member.status = Some(status);
                true
            }
            _ => false,
        }
    }

    /// Drops this room's history now (admin request).
    pub fn clear_history(&self) -> usize {
        let mut history = self.history.lock().expect("history mutex not poisoned");
        let count = history.len();
        history.clear();
        count
    }

    fn expired(&self, now: Instant) -> bool {
        self.empty_since
            .lock()
            .expect("empty mutex not poisoned")
            .is_some_and(|since| now.saturating_duration_since(since) >= EMPTY_ROOM_TTL)
    }

    /// One member by registry key, used to attribute an action without trusting the client.
    #[must_use]
    pub fn member(&self, key: u64) -> Option<MemberView> {
        self.members
            .lock()
            .expect("members mutex not poisoned")
            .get(&key)
            .cloned()
    }

    /// Appends an activity record, keeping the newest `MAX_HISTORY` entries.
    pub fn record(&self, entry: HistoryEntry) {
        let mut history = self.history.lock().expect("history mutex not poisoned");
        history.push_back(entry);
        while history.len() > MAX_HISTORY {
            history.pop_front();
        }
    }

    /// Oldest-first copy of the room's activity history.
    #[must_use]
    pub fn history(&self) -> Vec<HistoryEntry> {
        self.history
            .lock()
            .expect("history mutex not poisoned")
            .iter()
            .cloned()
            .collect()
    }

    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.tx.subscribe()
    }

    /// Fan-out to every socket in this room. A send error only means nobody is listening.
    pub fn publish(&self, message: &ServerMsg) {
        if let Ok(json) = serde_json::to_string(message) {
            let _ = self.tx.send(json);
        }
    }

    /// Adds a member unless the room is at its ceiling. The check and the insert share one
    /// lock so two simultaneous joins cannot push a room past the limit.
    fn add_member(&self, key: u64, member: MemberView, max: usize) -> Result<usize, JoinError> {
        let mut members = self.members.lock().expect("members mutex not poisoned");
        if members.len() >= max {
            return Err(JoinError::RoomFull);
        }
        // A locked room still admits its first member: an empty room has no host to lock it.
        if !members.is_empty() && self.policy().locked {
            return Err(JoinError::Locked);
        }
        if members.is_empty() {
            *self.policy.lock().expect("policy mutex not poisoned") = RoomPolicy::default();
            self.queue.lock().expect("queue mutex not poisoned").clear();
        }
        members.insert(key, member);
        *self.empty_since.lock().expect("empty mutex not poisoned") = None;
        Ok(members.len())
    }

    fn rename(&self, key: u64, nickname: &str) -> Option<MemberView> {
        let mut members = self.members.lock().expect("members mutex not poisoned");
        let member = members.get_mut(&key)?;
        // An anonymous member has no name to change: keeping one public label is what makes the
        // guarantee meaningful.
        if !member.anonymous {
            member.nickname = sanitize_nickname(nickname, key);
        }
        Some(member.clone())
    }
}

/// A successful join: everything the socket needs to send its first frames.
pub struct Join {
    pub handle: Arc<RoomHandle>,
    /// Registry key, needed to leave and to rename.
    pub key: u64,
    pub member: MemberView,
    pub members: Vec<MemberView>,
    pub state: RoomSnapshot,
}

/// All rooms in the process. One mutex for the map; each room has its own lock and channel.
pub struct Registry {
    rooms: Mutex<HashMap<String, Arc<RoomHandle>>>,
    next_key: AtomicU64,
    max_rooms: usize,
    max_members: usize,
}

impl Registry {
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits(MAX_ROOMS, MAX_MEMBERS)
    }

    /// Limits are injectable so tests can exercise the ceilings without 100 sockets.
    #[must_use]
    pub fn with_limits(max_rooms: usize, max_members: usize) -> Self {
        Self {
            rooms: Mutex::new(HashMap::new()),
            next_key: AtomicU64::new(1),
            max_rooms,
            max_members,
        }
    }

    /// Joins as an identified member. Convenience wrapper for tests and callers that do not
    /// need anonymous mode.
    pub fn join(
        &self,
        raw_code: &str,
        nickname: &str,
        device_id: Option<&str>,
    ) -> Result<Join, JoinError> {
        self.join_with(
            raw_code,
            JoinIdentity {
                nickname,
                device_id,
                anonymous: false,
            },
        )
    }

    /// Joins an existing room or creates it. Never returns a handle for an invalid code.
    ///
    /// Anonymous members get a neutral display name and an empty device id. The registry key
    /// still exists in memory so the socket can leave, but it is never written to history.
    pub fn join_with(&self, raw_code: &str, identity: JoinIdentity<'_>) -> Result<Join, JoinError> {
        let code = normalise_code(raw_code).ok_or(JoinError::InvalidCode)?;
        let handle = self.handle_for(&code)?;

        let key = self.next_key.fetch_add(1, Ordering::Relaxed);
        let member = if identity.anonymous {
            MemberView {
                member_id: format!("m{key}"),
                nickname: ANONYMOUS_NAME.to_owned(),
                device_id: String::new(),
                anonymous: true,
                ..MemberView::default()
            }
        } else {
            MemberView {
                member_id: format!("m{key}"),
                nickname: sanitize_nickname(identity.nickname, key),
                device_id: sanitize_device(identity.device_id, key),
                anonymous: false,
                ..MemberView::default()
            }
        };

        handle.add_member(key, member.clone(), self.max_members)?;

        let members = handle.members();
        let member = members
            .iter()
            .find(|m| m.member_id == member.member_id)
            .cloned()
            .unwrap_or(member);
        Ok(Join {
            state: handle.snapshot(),
            members,
            member,
            key,
            handle,
        })
    }

    /// Looks up a live room without creating one. Used by the admin history endpoint.
    #[must_use]
    pub fn find(&self, raw_code: &str) -> Option<Arc<RoomHandle>> {
        let code = normalise_code(raw_code)?;
        self.rooms
            .lock()
            .expect("registry mutex not poisoned")
            .get(&code)
            .cloned()
    }

    fn handle_for(&self, code: &str) -> Result<Arc<RoomHandle>, JoinError> {
        let mut rooms = self.rooms.lock().expect("registry mutex not poisoned");
        if let Some(existing) = rooms.get(code) {
            return Ok(Arc::clone(existing));
        }
        // Retention: rooms empty for `EMPTY_ROOM_TTL` are deleted with their history. At the
        // ceiling every empty room goes, so idle codes can never lock out new rooms.
        let now = Instant::now();
        rooms.retain(|_, room| !room.expired(now));
        if rooms.len() >= self.max_rooms {
            rooms.retain(|_, room| room.member_count() > 0);
        }
        if rooms.len() >= self.max_rooms {
            return Err(JoinError::ServerFull);
        }
        let handle = Arc::new(RoomHandle::new(code.to_owned()));
        rooms.insert(code.to_owned(), Arc::clone(&handle));
        Ok(handle)
    }

    /// Drops a member and returns their last view, so the server can log who left without
    /// keeping the member alive.
    pub fn take(&self, handle: &RoomHandle, key: u64) -> Option<MemberView> {
        let mut members = handle.members.lock().expect("members mutex not poisoned");
        let member = members.remove(&key);
        // A voter who left no longer counts.
        handle.queue_vote_drop(key);
        if member.is_some() && members.is_empty() {
            *handle.empty_since.lock().expect("empty mutex not poisoned") = Some(Instant::now());
        }
        member
    }

    /// Drops a member and returns whether they were there.
    pub fn leave(&self, handle: &RoomHandle, key: u64) -> bool {
        self.take(handle, key).is_some()
    }

    /// Replaces a member's display name. Returns the updated view when the member exists.
    #[must_use]
    pub fn rename(&self, handle: &RoomHandle, key: u64, nickname: &str) -> Option<MemberView> {
        handle.rename(key, nickname)
    }

    #[must_use]
    pub fn room_count(&self) -> usize {
        self.rooms
            .lock()
            .expect("registry mutex not poisoned")
            .len()
    }
}

impl Default for Registry {
    fn default() -> Self {
        Self::new()
    }
}

impl RoomHandle {
    /// Number of current members.
    #[must_use]
    pub fn member_count(&self) -> usize {
        self.members
            .lock()
            .expect("members mutex not poisoned")
            .len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_six_unambiguous_characters() {
        for _ in 0..200 {
            let code = random_code();
            assert_eq!(code.len(), CODE_LEN);
            assert!(code.bytes().all(|b| ALPHABET.contains(&b)));
            assert!(!code.chars().any(|c| "IO01".contains(c)));
            assert_eq!(normalise_code(&code).as_deref(), Some(code.as_str()));
        }
    }

    #[test]
    fn normalising_forgives_case_spacing_and_dashes() {
        assert_eq!(normalise_code(" abcd23 "), Some("ABCD23".to_owned()));
        assert_eq!(normalise_code("ABCD-23"), Some("ABCD23".to_owned()));
        assert_eq!(normalise_code("abcd"), None);
        assert_eq!(normalise_code("ABCD2O"), None, "O is not in the alphabet");
        assert_eq!(normalise_code(""), None);
        assert_eq!(normalise_code("ABCD23X"), None);
    }

    #[test]
    fn joining_creates_a_room_then_reuses_it() {
        let registry = Registry::new();
        let a = registry.join("abcd23", "Sam", Some("dev-aaaa")).unwrap();
        let b = registry.join("ABCD23", "Alex", Some("dev-bbbb")).unwrap();
        assert_eq!(a.handle.code(), "ABCD23");
        assert!(Arc::ptr_eq(&a.handle, &b.handle));
        assert_eq!(registry.room_count(), 1);
        assert_eq!(b.members.len(), 2);
    }

    #[test]
    fn roster_is_in_join_order_and_empties_on_leave() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        let b = registry.join("WAVE23", "Alex", None).unwrap();
        assert_eq!(a.members.len(), 1);
        assert_eq!(
            b.members
                .iter()
                .map(|m| m.nickname.as_str())
                .collect::<Vec<_>>(),
            ["Sam", "Alex"]
        );

        let key = 1;
        assert!(registry.leave(&a.handle, key));
        assert_eq!(a.handle.members().len(), 1);
        assert!(!registry.leave(&a.handle, key), "leaving twice is a no-op");
    }

    #[test]
    fn member_ids_and_fallback_device_ids_are_unique() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Same", None).unwrap();
        let b = registry.join("WAVE23", "Same", None).unwrap();
        assert_ne!(a.member.member_id, b.member.member_id);
        assert_ne!(a.member.device_id, b.member.device_id);
    }

    #[test]
    fn both_tabs_from_one_device_are_separate_members() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", Some("dev-same")).unwrap();
        let b = registry.join("WAVE23", "Sam", Some("dev-same")).unwrap();
        assert_ne!(a.member.member_id, b.member.member_id);
        assert_eq!(a.member.device_id, b.member.device_id);
    }

    #[test]
    fn nicknames_are_collapsed_capped_and_never_empty() {
        let registry = Registry::new();
        let a = registry
            .join("WAVE23", "  Sam   the   Listener ", None)
            .unwrap();
        assert_eq!(a.member.nickname, "Sam the Listener");

        let long = "x".repeat(100);
        let b = registry.join("WAVE23", &long, None).unwrap();
        assert_eq!(b.member.nickname.chars().count(), MAX_NICKNAME);

        let c = registry.join("WAVE23", "   ", None).unwrap();
        assert!(c.member.nickname.starts_with("Listener "));
    }

    #[test]
    fn a_short_or_odd_device_id_is_replaced_not_trusted() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", Some("abc")).unwrap();
        assert!(a.member.device_id.starts_with("dev-"));
        let b = registry.join("WAVE23", "Sam", Some("has space!")).unwrap();
        assert!(b.member.device_id.starts_with("dev-"));
    }

    #[test]
    fn limits_return_typed_errors() {
        let registry = Registry::with_limits(1, 1);
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        assert_eq!(
            registry.join("WAVE23", "Alex", None).err(),
            Some(JoinError::RoomFull)
        );
        assert_eq!(
            registry.join("ZTHER2", "Alex", None).err(),
            Some(JoinError::ServerFull)
        );
        assert_eq!(
            registry.join("nope", "Alex", None).err(),
            Some(JoinError::InvalidCode)
        );
        assert_eq!(
            JoinError::RoomFull.message(),
            "this room is full (100 listeners)"
        );
        drop(a);
    }

    #[test]
    fn renaming_updates_only_that_member() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        let b = registry.join("WAVE23", "Alex", None).unwrap();
        let renamed = registry.rename(&a.handle, 1, "  Sam  J ").unwrap();
        assert_eq!(renamed.nickname, "Sam J");
        assert_eq!(renamed.member_id, a.member.member_id);
        let roster = b.handle.members();
        assert_eq!(roster[0].nickname, "Sam J");
        assert_eq!(roster[1].nickname, "Alex");
        assert!(registry.rename(&a.handle, 99, "Ghost").is_none());
    }

    #[test]
    fn publish_reaches_every_subscriber_of_that_room_only() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        let b = registry.join("WAVE23", "Alex", None).unwrap();
        let c = registry.join("ELSE42", "Kim", None).unwrap();
        let mut rx_a = a.handle.subscribe();
        let mut rx_b = b.handle.subscribe();
        let mut rx_c = c.handle.subscribe();

        a.handle.publish(&ServerMsg::Roster {
            server_time_ms: 1,
            members: a.handle.members(),
            policy: a.handle.policy(),
        });

        assert!(rx_a.try_recv().unwrap().contains(r#""type":"roster""#));
        assert!(rx_b.try_recv().unwrap().contains(r#""type":"roster""#));
        assert_eq!(
            rx_c.try_recv().unwrap_err(),
            broadcast::error::TryRecvError::Empty
        );
    }

    fn anon<'a>(nickname: &'a str, device_id: Option<&'a str>) -> JoinIdentity<'a> {
        JoinIdentity {
            nickname,
            device_id,
            anonymous: true,
        }
    }

    #[test]
    fn anonymous_members_get_one_neutral_name_and_no_device_id() {
        let registry = Registry::new();
        let join = registry
            .join_with("WAVE23", anon("Sam", Some("dev-aaaa")))
            .unwrap();

        assert!(join.member.anonymous);
        assert_eq!(join.member.nickname, ANONYMOUS_NAME);
        assert_eq!(join.member.device_id, "");
        let roster = join.handle.members();
        assert_eq!(roster[0].nickname, ANONYMOUS_NAME);
        assert_eq!(roster[0].device_id, "");
        assert!(roster[0].anonymous);
    }

    #[test]
    fn anonymous_members_cannot_rename_themselves() {
        let registry = Registry::new();
        let join = registry.join_with("WAVE23", anon("Sam", None)).unwrap();
        let renamed = registry.rename(&join.handle, join.key, "Sam").unwrap();
        assert_eq!(renamed.nickname, ANONYMOUS_NAME);
        assert!(renamed.anonymous);
    }

    #[test]
    fn history_redacts_anonymous_actors_and_detail() {
        let registry = Registry::new();
        let normal = registry.join("WAVE23", "Sam", Some("dev-aaaa")).unwrap();
        let hidden = registry
            .join_with("WAVE23", anon("Sam", Some("dev-bbbb")))
            .unwrap();

        normal.handle.record(HistoryEntry::for_member(
            1,
            "play",
            &normal.member,
            Some("Nightfall".to_owned()),
        ));
        hidden.handle.record(HistoryEntry::for_member(
            2,
            "play",
            &hidden.member,
            Some("Nightfall".to_owned()),
        ));

        let history = normal.handle.history();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].actor.as_ref().unwrap().device_id, "dev-aaaa");
        assert_eq!(history[0].detail.as_deref(), Some("Nightfall"));
        assert!(history[1].anonymous);
        assert!(history[1].actor.is_none());
        assert!(history[1].detail.is_none());
    }

    #[test]
    fn history_is_bounded_and_can_be_read_by_room_code() {
        let registry = Registry::new();
        let join = registry.join("WAVE23", "Sam", None).unwrap();
        for at in 0..(MAX_HISTORY + 20) {
            join.handle.record(HistoryEntry::server(
                i64::try_from(at).unwrap(),
                "tick",
                None,
            ));
        }
        let history = join.handle.history();
        assert_eq!(history.len(), MAX_HISTORY);
        assert_eq!(history[0].at_ms, 20);
        assert!(Arc::ptr_eq(
            &registry.find(" w-ave 23 ").unwrap(),
            &join.handle
        ));
        assert!(registry.find("nope").is_none());
    }

    #[test]
    fn take_returns_the_member_once() {
        let registry = Registry::new();
        let join = registry.join("WAVE23", "Sam", None).unwrap();
        assert_eq!(
            registry.take(&join.handle, join.key).unwrap().nickname,
            "Sam"
        );
        assert!(registry.take(&join.handle, join.key).is_none());
        assert!(!registry.leave(&join.handle, join.key));
    }

    #[test]
    fn first_member_hosts_and_hosting_moves_on_leave() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        let b = registry.join("WAVE23", "Alex", None).unwrap();
        assert!(a.member.host);
        assert!(!b.member.host);
        assert!(a.handle.is_host(a.key));
        registry.take(&a.handle, a.key);
        assert!(b.handle.is_host(b.key));
        assert!(b.handle.members()[0].host);
    }

    #[test]
    fn locked_room_refuses_new_members_and_resets_when_empty() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        a.handle.set_policy(RoomPolicy {
            locked: true,
            listen_only: true,
        });
        assert!(matches!(
            registry.join("WAVE23", "Alex", None),
            Err(JoinError::Locked)
        ));
        registry.take(&a.handle, a.key);
        let c = registry.join("WAVE23", "Kim", None).unwrap();
        assert_eq!(c.handle.policy(), RoomPolicy::default());
    }

    #[test]
    fn full_registry_evicts_empty_rooms_instead_of_refusing() {
        let registry = Registry::with_limits(1, 10);
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        assert!(matches!(
            registry.join("ELSE42", "Kim", None),
            Err(JoinError::ServerFull)
        ));
        registry.take(&a.handle, a.key);
        assert!(registry.join("ELSE42", "Kim", None).is_ok());
        assert!(
            registry.find("WAVE23").is_none(),
            "history went with the room"
        );
    }

    #[test]
    fn status_changes_are_detected_and_kick_target_resolves() {
        let registry = Registry::new();
        let a = registry.join("WAVE23", "Sam", None).unwrap();
        let status = MemberStatus {
            drift_ms: 12,
            has_track: true,
            output: "wired".to_owned(),
        };
        assert!(a.handle.set_status(a.key, status.clone()));
        assert!(!a.handle.set_status(a.key, status));
        assert_eq!(a.handle.key_of(&a.member.member_id), Some(a.key));
        assert_eq!(a.handle.key_of("m999"), None);
        a.handle.record(HistoryEntry::server(1, "tick", None));
        assert_eq!(a.handle.clear_history(), 1);
        assert_eq!(a.handle.history().len(), 0);
    }

    #[test]
    fn shared_queue_orders_by_votes_and_caps() {
        let handle = RoomHandle::new("QUEUE2".to_owned());
        let track = |id: &str| Track::sanitized(id, id, 1_000).unwrap();
        assert!(handle.queue_add(track("aaaa1111"), 1));
        assert!(handle.queue_add(track("bbbb2222"), 1));
        assert!(handle.queue_add(track("bbbb2222"), 2), "re-adding votes");
        let order: Vec<_> = handle
            .queue()
            .into_iter()
            .map(|i| (i.track.id, i.votes))
            .collect();
        assert_eq!(
            order,
            [("bbbb2222".to_owned(), 2), ("aaaa1111".to_owned(), 1)]
        );
        assert!(handle.queue_vote("bbbb2222", 2) && handle.queue_vote("bbbb2222", 1));
        assert_eq!(handle.queue()[0].track.id, "aaaa1111", "unvoting reorders");
        assert!(!handle.queue_vote("nope0000", 1));
        assert!(handle.queue_remove("aaaa1111") && !handle.queue_remove("aaaa1111"));
        for n in 0..MAX_QUEUE {
            handle.queue_add(track(&format!("cccc{n:04}")), 1);
        }
        assert_eq!(handle.queue().len(), MAX_QUEUE);
        assert!(!handle.queue_add(track("dddd9999"), 1));
        let json = serde_json::to_string(&handle.queue()[0]).unwrap();
        assert!(!json.contains("voters") && json.contains("\"votes\""));
    }
}
