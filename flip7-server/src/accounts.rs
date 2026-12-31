//! Optional integration with the shared accounts service.
//!
//! Enabled only when `ACCOUNTS_INTERNAL_URL` is set. Otherwise everyone just
//! types a name and nothing is reported anywhere.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use game_accounts::auth::{AuthError, Player};
use game_accounts::client::AccountsClient;
use game_accounts::protocol::{
    MatchResult, MatchSource, OpenMatch, Placement, Seat, Terminal, TimeControl,
};
use uuid::Uuid;

use crate::store::LedgerMode;

pub const RATED_POOL: &str = "flip7:ffa";
pub const CASUAL_POOL: &str = "flip7:casual";
/// The rules of rated games and of matchmaking.
pub const VARIANT: &str = "standard";
/// What accounts calls a rule set.
pub fn variant(rules_name: &str) -> String {
    rules_name.to_lowercase()
}

/// How long a player in a rated game may be gone on their own turn before they
/// forfeit.
pub const FORFEIT_GRACE: Duration = Duration::from_secs(120);
/// Bot that takes over a forfeited seat.
pub const TAKEOVER_BOT: &str = "Accountant";

pub struct Accounts {
    pub client: AccountsClient,
    /// Public address of accounts, which issues the tokens. Reported in
    /// `/api/meta`, but browsers find accounts on their own host.
    pub public_url: String,
    /// strategy name → bot account id.
    bots: RwLock<HashMap<String, Uuid>>,
    /// Test hook: 0 = follow health, 1 = force off, 2 = force on.
    penalties_override: AtomicU8,
}

impl Accounts {
    pub fn new(client: AccountsClient, public_url: impl Into<String>) -> Self {
        Self {
            client,
            public_url: public_url.into().trim_end_matches('/').to_string(),
            bots: RwLock::new(HashMap::new()),
            penalties_override: AtomicU8::new(0),
        }
    }

    /// Connect from the environment, or `Ok(None)` when
    /// `ACCOUNTS_INTERNAL_URL` is unset.
    pub async fn from_env() -> Result<Option<Arc<Self>>, String> {
        match std::env::var("ACCOUNTS_INTERNAL_URL") {
            Ok(url) if !url.trim().is_empty() => {}
            _ => return Ok(None),
        }
        if std::env::var("STATE_DIR").is_ok_and(|d| d.trim().is_empty())
            || std::env::var("STATE_DIR").is_err()
        {
            return Err("ACCOUNTS_INTERNAL_URL requires STATE_DIR".to_string());
        }
        let public_url = std::env::var("ACCOUNTS_PUBLIC_URL")
            .map_err(|_| "ACCOUNTS_PUBLIC_URL must be set".to_string())?;
        let client = AccountsClient::from_env()
            .await
            .map_err(|e| e.to_string())?;
        let accounts = Arc::new(Self::new(client, public_url));
        accounts.reload_bots().await;
        Ok(Some(accounts))
    }

    /// Reload the bot-account map from the client's cache (which the
    /// client's background task refreshes).
    pub async fn reload_bots(&self) {
        match self.client.bots().await {
            Ok(bots) => {
                let map = bots
                    .into_iter()
                    .map(|b| (b.strategy, b.account_id))
                    .collect();
                *self.bots.write().unwrap_or_else(|p| p.into_inner()) = map;
            }
            Err(e) => tracing::warn!("could not load bot accounts: {e}"),
        }
    }

    pub fn bot_account(&self, strategy: &str) -> Option<Uuid> {
        self.bots
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .get(strategy)
            .copied()
    }

    /// Strategy played by a bot account (reverse of [`Self::bot_account`]).
    pub fn bot_strategy(&self, account_id: Uuid) -> Option<String> {
        self.bots
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .find(|(_, id)| **id == account_id)
            .map(|(s, _)| s.clone())
    }

    pub fn verify(&self, token: &str) -> Result<Player, AuthError> {
        self.client.verify(token)
    }

    /// Penalties (forfeits) only while the accounts service is healthy
    ///, so its outage never costs a player.
    pub fn penalties_allowed(&self) -> bool {
        match self.penalties_override.load(Ordering::Relaxed) {
            1 => false,
            2 => true,
            _ => self.client.penalties_allowed(),
        }
    }

    /// Test hook: pin [`Self::penalties_allowed`] (`None` follows health).
    #[doc(hidden)]
    pub fn override_penalties_allowed(&self, allowed: Option<bool>) {
        let v = match allowed {
            None => 0,
            Some(false) => 1,
            Some(true) => 2,
        };
        self.penalties_override.store(v, Ordering::Relaxed);
    }
}

/// Whether a token could not be checked because this server lost touch with
/// accounts, or does not have a new key yet. That says nothing about the player.
pub fn unchecked(error: &AuthError) -> bool {
    matches!(
        error,
        AuthError::NeedsSnapshot | AuthError::UnknownKey | AuthError::InvalidJwks
    )
}

/// Parse `Authorization: Bearer <token>`.
pub fn bearer(header: Option<&str>) -> Option<&str> {
    header?
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

/// What the ledger needs to know about one seat when a game starts.
#[derive(Debug, Clone)]
pub struct SeatAccount {
    pub account_id: Uuid,
    pub bot: bool,
    pub guest: bool,
}

/// How a game that a host started is reported, if at all: only when everyone in
/// it has an account. Such games are always casual, since players could agree on
/// the outcome. Rated ones come from matchmaking.
pub fn ledger_mode(seats: &[Option<SeatAccount>]) -> Option<LedgerMode> {
    seats
        .iter()
        .all(Option::is_some)
        .then_some(LedgerMode::Casual)
}

/// Announce a game to accounts. Accounts may show this to anyone, so it must
/// not say anything about the seed.
pub fn open_match(
    local_ref: Uuid,
    mode: LedgerMode,
    room_code: &str,
    seats: &[SeatAccount],
    turn_timer_secs: Option<u64>,
    rules_name: &str,
) -> OpenMatch {
    let rated = mode == LedgerMode::Rated;
    OpenMatch {
        local_ref,
        pool: if rated { RATED_POOL } else { CASUAL_POOL }.to_string(),
        rules_version: flip7_core::RULES_REV.to_string(),
        source: MatchSource::Room,
        request_id: None,
        room_code: room_code.to_string(),
        seats: seats
            .iter()
            .enumerate()
            .map(|(i, s)| Seat {
                seat: i as u16,
                account_id: s.account_id,
                bot: s.bot,
            })
            .collect(),
        time_control: TimeControl::Realtime {
            turn_secs: turn_timer_secs.unwrap_or(0).min(u32::MAX as u64) as u32,
        },
        rated,
        variant: variant(rules_name),
        config: serde_json::json!({
            "num_players": seats.len(),
            "turn_timer_secs": turn_timer_secs,
        }),
    }
}

/// Places by final total, highest first. Equal totals share a place and the
/// next one is skipped (1, 2, 2, 4). Players who forfeited come last whatever
/// their bot went on to score, whoever left first at the very end. `forfeits` is
/// `(seat, unix time)`.
pub fn places(totals: &[i32], forfeits: &[(usize, i64)]) -> Vec<u16> {
    let rank = |seat: usize| {
        let left = forfeits.iter().find(|(s, _)| *s == seat);
        match left {
            None => (1, i64::from(totals[seat])),
            Some((_, at)) => (0, *at),
        }
    };
    (0..totals.len())
        .map(|seat| {
            let better = (0..totals.len()).filter(|&other| rank(other) > rank(seat));
            better.count() as u16 + 1
        })
        .collect()
}

pub fn placements(totals: &[i32], forfeits: &[(usize, i64)]) -> Vec<Placement> {
    places(totals, forfeits)
        .into_iter()
        .enumerate()
        .map(|(seat, place)| Placement {
            seat: seat as u16,
            place,
        })
        .collect()
}

pub fn result_terminal(
    placements: Vec<Placement>,
    started_at: i64,
    ended_at: i64,
    moves: u64,
) -> Terminal {
    Terminal::Result(MatchResult {
        placements,
        ended_at,
        duration_secs: ended_at.saturating_sub(started_at).max(0) as u64,
        moves,
        extra: serde_json::json!({}),
    })
}

/// Check a rated result with the rules the accounts service will apply to it, so
/// that a mistake is caught here rather than in a rejected delivery.
pub fn validate_rated_result(
    seats: &[SeatAccount],
    forfeits: &[(usize, i64)],
    placements: &[Placement],
) -> Result<(), String> {
    use game_ratings::results as r;
    let frozen: Vec<r::FrozenSeat> = seats
        .iter()
        .enumerate()
        .map(|(i, s)| r::FrozenSeat {
            seat: i as u16,
            account_id: s.account_id.to_string(),
            kind: match (s.bot, s.guest) {
                (true, _) => r::AccountKind::Bot,
                (false, true) => r::AccountKind::Guest,
                (false, false) => r::AccountKind::Full,
            },
        })
        .collect();
    let outcomes: Vec<r::SeatOutcome> = forfeits
        .iter()
        .map(|(seat, at)| r::SeatOutcome {
            seat: *seat as u16,
            outcome: r::SeatOutcomeKind::Disconnect,
            at: *at,
        })
        .collect();
    let placements: Vec<r::Placement> = placements
        .iter()
        .map(|p| r::Placement {
            seat: p.seat,
            place: p.place as usize,
        })
        .collect();
    r::validate_placements(r::Pool::Flip7, &frozen, &outcomes, &placements, false)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seat(bot: bool) -> SeatAccount {
        SeatAccount {
            account_id: Uuid::new_v4(),
            bot,
            guest: false,
        }
    }

    #[test]
    fn equal_totals_share_a_place() {
        assert_eq!(places(&[180, 212, 180, 90], &[]), [2, 1, 2, 4]);
    }

    #[test]
    fn whoever_left_comes_last_and_the_first_to_leave_at_the_end() {
        // Both bots outscore the people who stayed.
        assert_eq!(
            places(&[150, 205, 230, 160], &[(3, 10), (2, 20)]),
            [2, 1, 3, 4]
        );
        assert_eq!(places(&[150, 205, 230], &[(2, 20), (1, 20)]), [1, 2, 2]);
    }

    #[test]
    fn rated_results_pass_the_shared_validator() {
        for forfeits in [&[][..], &[(3, 10), (2, 20)], &[(0, 5), (1, 5)]] {
            for totals in [[180, 212, 180, 90], [0, 0, 0, 0], [150, 205, 230, 160]] {
                let seats: Vec<_> = (0..4).map(|_| seat(false)).collect();
                validate_rated_result(&seats, forfeits, &placements(&totals, forfeits)).unwrap();
            }
        }
        let seats: Vec<_> = (0..4).map(|_| seat(false)).collect();
        let wrong = placements(&[4, 3, 2, 1], &[]);
        assert!(validate_rated_result(&seats, &[(0, 5)], &wrong).is_err());
    }

    #[test]
    fn a_hosted_game_is_casual_and_only_reported_when_everyone_has_an_account() {
        let everyone = [Some(seat(false)), Some(seat(true))];
        assert_eq!(ledger_mode(&everyone), Some(LedgerMode::Casual));
        assert_eq!(ledger_mode(&[Some(seat(false)), None]), None);
    }
}
