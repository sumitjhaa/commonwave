//! The authoritative timeline. Pure functions over injected `now`, so tests are deterministic.

use serde::Serialize;

/// What the room is doing. Serialised with an internal `status` tag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Playback {
    #[default]
    Idle,
    Playing {
        /// Server epoch ms at which `position_ms` is the current position.
        started_at_ms: i64,
        /// Position at `started_at_ms`.
        position_ms: i64,
    },
    Paused {
        position_ms: i64,
    },
}

impl Playback {
    /// Position on the room timeline at a given server time. Clamped before the start.
    #[must_use]
    pub fn position_at(&self, now_ms: i64) -> i64 {
        match *self {
            Self::Playing {
                started_at_ms,
                position_ms,
            } => position_ms + (now_ms - started_at_ms).max(0),
            Self::Paused { position_ms } => position_ms,
            Self::Idle => 0,
        }
    }
}

/// The track the room is listening to. The audio itself never leaves a device; the id is a
/// content fingerprint, so a device that does not have the file can say so instead of guessing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub duration_ms: i64,
}

impl Track {
    /// Accepts a client-supplied track, or `None` when the id is not usable.
    #[must_use]
    pub fn sanitized(id: &str, title: &str, duration_ms: i64) -> Option<Self> {
        let id = id.trim();
        let shaped = id.len() >= 8
            && id.len() <= 160
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !shaped {
            return None;
        }
        let collapsed = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let capped: String = collapsed.chars().take(120).collect();
        Some(Self {
            id: id.to_owned(),
            title: if capped.is_empty() {
                "Untitled".to_owned()
            } else {
                capped
            },
            duration_ms: duration_ms.clamp(0, 86_400_000),
        })
    }
}

/// What clients receive: enough to compute the current position with their synced clock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct RoomSnapshot {
    pub revision: u64,
    pub playback: Playback,
    pub track: Option<Track>,
}

/// Single room, single writer. In M0 every command is allowed from any member.
#[derive(Debug, Default)]
pub struct Room {
    revision: u64,
    playback: Playback,
    track: Option<Track>,
}

impl Room {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn snapshot(&self) -> RoomSnapshot {
        RoomSnapshot {
            revision: self.revision,
            playback: self.playback.clone(),
            track: self.track.clone(),
        }
    }

    /// Announces the room's current track. Any member may set it; the timeline is untouched.
    pub fn set_track(&mut self, track: Track) -> RoomSnapshot {
        self.revision += 1;
        self.track = Some(track);
        self.snapshot()
    }

    /// Gapless hand-over: the next track starts at an exact server time (the end of the last).
    pub fn play_track_at(&mut self, track: Track, started_at_ms: i64) -> RoomSnapshot {
        self.revision += 1;
        self.track = Some(track);
        self.playback = Playback::Playing {
            started_at_ms,
            position_ms: 0,
        };
        self.snapshot()
    }

    /// Starts (or resumes) playback `lead_ms` in the future so clients can pre-buffer.
    pub fn play(&mut self, now_ms: i64, lead_ms: i64) -> RoomSnapshot {
        let position_ms = self.playback.position_at(now_ms);
        self.revision += 1;
        self.playback = Playback::Playing {
            started_at_ms: now_ms + lead_ms,
            position_ms,
        };
        self.snapshot()
    }

    pub fn pause(&mut self, now_ms: i64) -> RoomSnapshot {
        let position_ms = self.playback.position_at(now_ms);
        self.revision += 1;
        self.playback = Playback::Paused { position_ms };
        self.snapshot()
    }

    /// Seeks. If playing, restarts the timeline with a fresh lead so everyone re-schedules together.
    pub fn seek(&mut self, now_ms: i64, lead_ms: i64, position_ms: i64) -> RoomSnapshot {
        let position_ms = position_ms.max(0);
        self.revision += 1;
        self.playback = if matches!(self.playback, Playback::Playing { .. }) {
            Playback::Playing {
                started_at_ms: now_ms + lead_ms,
                position_ms,
            }
        } else {
            Playback::Paused { position_ms }
        };
        self.snapshot()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn play_starts_in_the_future_and_advances() {
        let mut room = Room::new();
        let snap = room.play(1_000, 1_200);
        assert_eq!(snap.revision, 1);
        let Playback::Playing {
            started_at_ms,
            position_ms,
        } = snap.playback
        else {
            panic!("expected playing");
        };
        assert_eq!(started_at_ms, 2_200);
        assert_eq!(position_ms, 0);

        // Before the start, position stays at the anchor.
        assert_eq!(room.snapshot().playback.position_at(2_000), 0);
        // After 400 ms of playback.
        assert_eq!(room.snapshot().playback.position_at(2_600), 400);
    }

    #[test]
    fn pause_freezes_the_position() {
        let mut room = Room::new();
        room.play(0, 0);
        let paused = room.pause(1_500);
        assert_eq!(paused.revision, 2);
        assert_eq!(paused.playback.position_at(10_000), 1_500);
    }

    #[test]
    fn play_after_pause_resumes_from_paused_position() {
        let mut room = Room::new();
        room.play(0, 0);
        room.pause(2_000);
        let resumed = room.play(5_000, 500);
        let Playback::Playing {
            started_at_ms,
            position_ms,
        } = resumed.playback
        else {
            panic!("expected playing");
        };
        assert_eq!(started_at_ms, 5_500);
        assert_eq!(position_ms, 2_000);
    }

    #[test]
    fn seek_while_playing_restarts_the_timeline() {
        let mut room = Room::new();
        room.play(0, 0);
        let snap = room.seek(3_000, 800, 45_000);
        assert_eq!(snap.revision, 2);
        assert_eq!(snap.playback.position_at(3_800), 45_000);
    }

    #[test]
    fn seek_while_paused_stays_paused() {
        let mut room = Room::new();
        let snap = room.seek(0, 0, 12_000);
        assert!(matches!(
            snap.playback,
            Playback::Paused {
                position_ms: 12_000
            }
        ));
    }

    #[test]
    fn negative_seek_is_clamped() {
        let mut room = Room::new();
        let snap = room.seek(0, 0, -5);
        assert!(matches!(snap.playback, Playback::Paused { position_ms: 0 }));
    }

    #[test]
    fn track_is_announced_without_moving_the_timeline() {
        let mut room = Room::new();
        room.play(0, 0);
        let before = room.snapshot().playback;
        let snap = room.set_track(Track::sanitized("tabc12345", "Nightfall", 214_000).unwrap());
        assert_eq!(snap.revision, 2);
        assert_eq!(
            snap.playback, before,
            "setting a track does not touch playback"
        );
        assert_eq!(snap.track.unwrap().title, "Nightfall");
    }

    #[test]
    fn track_fields_are_sanitised() {
        let long = "x".repeat(400);
        let track = Track::sanitized("tabc12345", &format!("  {long}  "), -50).unwrap();
        assert_eq!(track.title.chars().count(), 120);
        assert_eq!(track.duration_ms, 0);
        assert_eq!(
            Track::sanitized("tabc12345", "   ", 5).unwrap().title,
            "Untitled"
        );
        assert_eq!(
            Track::sanitized("tabc12345", "ok", 999_999_999)
                .unwrap()
                .duration_ms,
            86_400_000
        );
    }

    #[test]
    fn invalid_track_ids_are_refused() {
        assert!(Track::sanitized("", "Song", 1).is_none());
        assert!(Track::sanitized("short", "Song", 1).is_none());
        assert!(Track::sanitized("has space!!", "Song", 1).is_none());
        assert!(Track::sanitized(&"a".repeat(161), "Song", 1).is_none());
        assert!(Track::sanitized("tabc12345", "Song", 1).is_some());
    }

    #[test]
    fn revisions_are_monotonic() {
        let mut room = Room::new();
        assert_eq!(room.play(0, 0).revision, 1);
        assert_eq!(room.pause(1).revision, 2);
        assert_eq!(room.seek(2, 0, 0).revision, 3);
        assert_eq!(
            room.set_track(Track::sanitized("tabc12345", "Song", 1).unwrap())
                .revision,
            4
        );
    }
}
