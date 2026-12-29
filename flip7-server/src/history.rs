//! Reports for the game history that the accounts service keeps.
//!
//! Built from the stored seats and config, so that a resumed or lost game is
//! reported the same way as any other. A sole first place is a win, a shared one
//! a draw and anything else a loss. A game that ended without a result (everyone
//! left, or it could not be resumed) is abandoned and nobody lost it.

use std::collections::BTreeMap;

use flip7_core::InteractiveGame;
use game_accounts::protocol::{
    HISTORY_SCHEMA, HistoryBot, HistoryEnd, HistoryReport, HistorySeat, HistorySeatKind, ReplayRef,
    ScoreOrder, SeatEnd, SeatResult,
};
use serde_json::{Map, json};

use crate::accounts::{self, VARIANT};
use crate::replay::REPLAY_FORMAT;
use crate::store::{self, GameConfig, LedgerMode, SeatRecord};

pub struct HistoryInput<'a> {
    pub seats: &'a [SeatRecord],
    pub config: &'a GameConfig,
    /// The game at its end, when it could be rebuilt.
    pub game: Option<&'a InteractiveGame>,
    pub moves: u64,
    pub abandoned: bool,
    pub replay: ReplayRef,
    pub ended_at: i64,
}

/// Whether a seat belongs to a person, including one a bot took over.
fn is_human(seat: &SeatRecord, config: &GameConfig, i: usize) -> bool {
    seat.kind == "Human" || config.forfeited(i)
}

fn seat_scores(game: &InteractiveGame, seat: usize) -> BTreeMap<String, f64> {
    let results = || {
        let rounds = &game.history().rounds;
        rounds.iter().filter_map(|round| round.result.as_ref())
    };
    let count = |n: usize| n as f64;
    let best = results().map(|r| r.round_scores[seat]).max().unwrap_or(0);
    BTreeMap::from([
        ("rounds".into(), count(results().count())),
        ("best_round".into(), f64::from(best)),
        (
            "busts".into(),
            count(results().filter(|r| r.busted.contains(&seat)).count()),
        ),
        (
            "flip_sevens".into(),
            count(results().filter(|r| r.flipped_seven == Some(seat)).count()),
        ),
    ])
}

/// The report for a game that ended, or `None` when there is nobody to report
/// it for: no person decided anything, or none of them has a full account.
pub fn build_report(input: HistoryInput<'_>) -> Option<HistoryReport> {
    let HistoryInput {
        seats,
        config,
        game,
        moves,
        replay,
        ended_at,
        ..
    } = input;
    let any_full = seats
        .iter()
        .enumerate()
        .any(|(i, s)| is_human(s, config, i) && s.account_id.is_some() && !s.guest);
    if config.human_actions == 0 || moves == 0 || !any_full {
        return None;
    }

    let abandoned = input.abandoned || game.is_none_or(|g| !g.is_over());
    let totals = game.map(|g| &g.table().totals);
    let places = totals
        .filter(|_| !abandoned)
        .map(|totals| accounts::places(totals, &config.forfeits));
    let shared_first = places
        .as_ref()
        .is_some_and(|p| p.iter().filter(|&&place| place == 1).count() > 1);

    let report_seats = seats
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let kind = match (is_human(s, config, i), s.account_id, s.guest) {
                (false, _, _) => HistorySeatKind::Bot,
                (true, Some(_), false) => HistorySeatKind::Full,
                (true, Some(_), true) => HistorySeatKind::Guest,
                (true, None, _) => HistorySeatKind::Anonymous,
            };
            let place = places.as_ref().map(|p| p[i]);
            HistorySeat {
                seat: i as u16,
                account_id: s.account_id,
                kind,
                display_name: (!s.name.is_empty()).then(|| s.name.clone()),
                bot: (kind == HistorySeatKind::Bot).then(|| HistoryBot {
                    strategy: s.bot_strategy.clone().unwrap_or_default(),
                    version: None,
                    difficulty: None,
                }),
                result: match place {
                    None => SeatResult::None,
                    Some(1) if shared_first => SeatResult::Draw,
                    Some(1) => SeatResult::Win,
                    Some(_) => SeatResult::Loss,
                },
                place,
                end: if abandoned {
                    SeatEnd::Abandoned
                } else if config.forfeited(i) {
                    SeatEnd::Forfeit
                } else if !config.forfeits.is_empty() {
                    SeatEnd::OpponentForfeit
                } else {
                    SeatEnd::Completed
                },
                score: totals.map(|totals| f64::from(totals[i])),
                scores: game.map(|g| seat_scores(g, i)).unwrap_or_default(),
                side: None,
                facets: Map::new(),
            }
        })
        .collect();

    let mode = if config.local { "local" } else { "online" };
    let mut facets = Map::new();
    facets.insert("num_players".into(), json!(seats.len()));
    facets.insert("mode".into(), json!(mode));
    let started_at = config.started_at;
    let rated = config.ledger == Some(LedgerMode::Rated);
    Some(HistoryReport {
        schema: HISTORY_SCHEMA,
        started_at,
        ended_at,
        duration_secs: started_at.map_or(0, |s| ended_at.saturating_sub(s).max(0) as u64),
        moves,
        end: if abandoned {
            HistoryEnd::Abandoned
        } else {
            HistoryEnd::Completed
        },
        rated,
        pool: if rated {
            accounts::RATED_POOL
        } else {
            accounts::CASUAL_POOL
        }
        .to_string(),
        variant: VARIANT.to_string(),
        rules_version: flip7_core::RULES_REV.to_string(),
        engine_build: store::engine_build(),
        score_order: Some(ScoreOrder::Desc),
        seats: report_seats,
        metadata: json!({
            "num_players": seats.len(),
            "turn_timer_secs": config.turn_timer_secs,
            "mode": mode,
        }),
        facets,
        replay,
    })
}

/// Fingerprint of a stored replay.
pub fn replay_ref(bundle_json: &[u8], finished_at: i64) -> ReplayRef {
    ReplayRef::for_bundle(&game_accounts::store::ReplayBundle {
        replay_format: REPLAY_FORMAT,
        rules_rev: flip7_core::RULES_REV,
        engine_build: store::engine_build(),
        bundle: String::from_utf8_lossy(bundle_json).into_owned(),
        finished_at,
    })
}

/// Accounts that may see a replay: those of the people who played.
pub fn replay_viewers(seats: &[SeatRecord], config: &GameConfig) -> Vec<uuid::Uuid> {
    seats
        .iter()
        .enumerate()
        .filter(|(i, s)| is_human(s, config, *i))
        .filter_map(|(_, s)| s.account_id)
        .collect()
}
