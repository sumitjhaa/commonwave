//! ListenTogether M0: the smallest thing that proves the room's timing model.
//!
//! One in-memory room, one authoritative server clock, N browsers. The server publishes a
//! timeline (`started_at_ms` + `position_ms`); clients estimate their offset from it with an
//! NTP-style exchange, schedule audio against the timeline, and correct drift by nudging rate.
//!
//! What is deliberately absent: uploads, transcoding, WebRTC, persistence, auth. Those are M1+.
//!
//! ```
//! use commonwave_m0::room::Room;
//!
//! let mut room = Room::new();
//! let snap = room.play(1_000, 500); // start at server ms 1_500, from position 0
//! assert_eq!(snap.revision, 1);
//! assert_eq!(snap.playback.position_at(1_400), 0);  // before the start
//! assert_eq!(snap.playback.position_at(1_900), 400); // 400 ms in
//! ```

pub mod clock;
pub mod drift;
pub mod guard;
pub mod protocol;
pub mod room;
pub mod rooms;
pub mod server;

pub use clock::{ClockEstimator, Sample};
pub use drift::{Correction, DriftController};
pub use room::{Playback, Room, RoomSnapshot};
pub use rooms::{
    HistoryActor, HistoryEntry, JoinError, JoinIdentity, Registry, RoomHandle, ANONYMOUS_NAME,
};
