//! How long it takes to show what happened, so that a server can start a
//! player's clock when they have seen their turn come rather than before.

use crate::table::{DrawReason, Event};

/* The slowest of the app's speeds for each part, from `choreography.ts`. A test there checks that it
never takes longer than this. */
const HOLD_DEAL: u64 = 90;
const HOLD_MOST: u64 = 620;
const REVEAL: u64 = 510;
const IMPACT: u64 = 680;
const LAND: u64 = 280;

/// Longest the app takes to play `events` back at any speed, in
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
