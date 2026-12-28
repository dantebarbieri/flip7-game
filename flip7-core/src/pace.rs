//! How long it takes to show what happened, so that a server can start a
//! player's clock when they have seen their turn come rather than before.

use crate::table::{DrawReason, Event};

/* The app's normal speed, from `choreography.ts`. A test there checks that it
never takes longer than this. */
const HOLD_DEAL: u64 = 90;
const HOLD_MOST: u64 = 620;
const REVEAL: u64 = 430;
const IMPACT: u64 = 650;
const LAND: u64 = 260;

/// Longest the app takes to play `events` back at normal speed, in
/// milliseconds.
pub fn playback_ms(events: &[Event]) -> u64 {
    events
        .iter()
        .map(|event| match event {
            Event::Drew {
                reason: DrawReason::Deal,
                ..
            } => HOLD_DEAL + REVEAL + IMPACT + LAND,
            Event::Drew { .. } => HOLD_MOST + REVEAL + IMPACT + LAND,
            Event::Busted { .. } | Event::Played { .. } | Event::FlippedSeven { .. } => IMPACT,
            _ => LAND,
        })
        .sum()
}
