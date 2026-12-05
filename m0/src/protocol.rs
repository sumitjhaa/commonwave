//! Wire messages. JSON, one object per frame, server-authoritative.

use serde::{Deserialize, Serialize};

use crate::room::RoomSnapshot;

/// A participant as other members see them. `device_id` is the stable id the client keeps
/// locally, so a friend list can recognise someone across rooms and sessions.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct MemberView {
    pub member_id: String,
    pub nickname: String,
    /// Empty for anonymous members: the server never learns or echoes a device identity.
    pub device_id: String,
    /// True when the member joined with `anon=1`. Anonymous members are never written to
    /// server-side history with an actor.
    pub anonymous: bool,
    /// The longest-present member hosts the room. Computed on read, never stored, so it moves
    /// to the next member automatically when the host leaves.
    pub host: bool,
    /// Self-reported listening state, for the room's sync line. Not identifying, never persisted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<MemberStatus>,
}

/// What a member's device reports about itself every few seconds.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct MemberStatus {
    /// Last measured drift from the room timeline, clamped to ±10 s.
    pub drift_ms: i32,
    /// False when this device lacks the room's current file.
    pub has_track: bool,
    /// Output class: `wired`, `bluetooth`, `speaker` or `custom`.
    pub output: String,
}

/// Room-wide switches only the host can change. Both default off.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct RoomPolicy {
    /// No new members; people already inside stay.
    pub locked: bool,
    /// Only the host may load, play, pause or seek.
    pub listen_only: bool,
}

/// The only reactions the server relays. No free text, so nothing to moderate or retain.
pub const REACTIONS: [&str; 6] = ["applause", "fire", "love", "laugh", "party", "yes"];

/// Client → server. Unknown fields are ignored so the protocol can grow.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMsg {
    /// Announces or changes the display name. Identity itself travels in the socket query.
    Hello {
        nickname: String,
    },
    Ping {
        t0: f64,
    },
    /// Announce the track the room should listen to (a content id, never the audio).
    LoadTrack {
        id: String,
        title: String,
        duration_ms: i64,
    },
    Play,
    Pause,
    Seek {
        position_ms: i64,
    },
    /// One of `REACTIONS`, relayed to the room and never recorded.
    React {
        emoji: String,
    },
    /// Periodic self-report; see `MemberStatus`.
    Status {
        drift_ms: f64,
        has_track: bool,
        output: String,
    },
    /// Host only.
    Policy {
        locked: bool,
        listen_only: bool,
    },
    /// Host only: removes a member from the room.
    Kick {
        member_id: String,
    },
    /// Suggest a track for the shared room queue (counts as the suggester's vote).
    QueueAdd {
        id: String,
        title: String,
        duration_ms: i64,
    },
    /// Toggles this member's vote.
    QueueVote {
        id: String,
    },
    /// Host only.
    QueueRemove {
        id: String,
    },
    /// WebRTC offer/answer/candidate for a direct file transfer, relayed to one member only.
    Signal {
        to: String,
        data: serde_json::Value,
    },
    /// Switch track at server time `at_ms` (gapless / crossfade); clamped by the server.
    PlayNext {
        id: String,
        title: String,
        duration_ms: i64,
        at_ms: i64,
    },
}

/// One shared-queue row. Voters are member keys, never sent: the room sees counts only.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct QueueItem {
    #[serde(flatten)]
    pub track: crate::room::Track,
    pub votes: usize,
    #[serde(skip)]
    pub voters: Vec<u64>,
}

/// Server → client. Every message that carries a `state` also carries the server clock.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    Welcome {
        member_id: String,
        room: String,
        server_time_ms: i64,
        state: RoomSnapshot,
        members: Vec<MemberView>,
        policy: RoomPolicy,
    },
    State {
        server_time_ms: i64,
        state: RoomSnapshot,
    },
    /// Membership changed: someone joined, left, or renamed themselves.
    Roster {
        server_time_ms: i64,
        members: Vec<MemberView>,
        policy: RoomPolicy,
    },
    /// Relayed WebRTC signal. `to` comes first so sockets can skip others' frames cheaply.
    Signal {
        to: String,
        from: String,
        data: serde_json::Value,
    },
    /// The shared queue, most votes first.
    Queue {
        items: Vec<QueueItem>,
    },
    /// Ephemeral: shown for a moment, absent from history.
    Reaction {
        member_id: String,
        emoji: String,
    },
    /// `t3` is filled in by the client; the server echoes `t0` untouched.
    Pong {
        t0: f64,
        t1: f64,
        t2: f64,
    },
    Error {
        message: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::room::Playback;

    #[test]
    fn parses_each_client_message() {
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"hello","nickname":"sam"}"#).unwrap(),
            ClientMsg::Hello { .. }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"play"}"#).unwrap(),
            ClientMsg::Play
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(
                r#"{"type":"load_track","id":"tabc12345","title":"Song","duration_ms":180000}"#
            )
            .unwrap(),
            ClientMsg::LoadTrack {
                duration_ms: 180_000,
                ..
            }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"seek","position_ms":4200}"#).unwrap(),
            ClientMsg::Seek { position_ms: 4200 }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"ping","t0":12.5}"#).unwrap(),
            ClientMsg::Ping { t0 } if (t0 - 12.5).abs() < f64::EPSILON
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"react","emoji":"fire"}"#).unwrap(),
            ClientMsg::React { .. }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(
                r#"{"type":"policy","locked":true,"listen_only":false}"#
            )
            .unwrap(),
            ClientMsg::Policy { locked: true, .. }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(r#"{"type":"kick","member_id":"m2"}"#).unwrap(),
            ClientMsg::Kick { .. }
        ));
        assert!(matches!(
            serde_json::from_str::<ClientMsg>(
                r#"{"type":"status","drift_ms":12.4,"has_track":true,"output":"bluetooth"}"#
            )
            .unwrap(),
            ClientMsg::Status {
                has_track: true,
                ..
            }
        ));
    }

    #[test]
    fn rejects_unknown_message_types() {
        let err = serde_json::from_str::<ClientMsg>(r#"{"type":"drop_tables"}"#);
        assert!(err.is_err());
    }

    #[test]
    fn serialises_playback_with_a_status_tag() {
        let msg = ServerMsg::State {
            server_time_ms: 1_000,
            state: RoomSnapshot {
                revision: 7,
                playback: Playback::Playing {
                    started_at_ms: 1_500,
                    position_ms: 250,
                },
                track: None,
            },
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains(r#""type":"state""#));
        assert!(json.contains(r#""status":"playing""#));
        assert!(json.contains(r#""started_at_ms":1500"#));
    }

    #[test]
    fn welcome_carries_room_and_roster() {
        let msg = ServerMsg::Welcome {
            member_id: "m1".to_owned(),
            room: "ABCD23".to_owned(),
            server_time_ms: 5,
            state: RoomSnapshot::default(),
            members: vec![MemberView {
                member_id: "m1".to_owned(),
                nickname: "Sam".to_owned(),
                device_id: "dev-abc".to_owned(),
                ..MemberView::default()
            }],
            policy: RoomPolicy::default(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains(r#""type":"welcome""#));
        assert!(json.contains(r#""room":"ABCD23""#));
        assert!(json.contains(r#""device_id":"dev-abc""#));
    }

    #[test]
    fn pong_echoes_t0() {
        let msg = ServerMsg::Pong {
            t0: 42.0,
            t1: 100.0,
            t2: 100.0,
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains(r#""t0":42.0"#));
    }
}
