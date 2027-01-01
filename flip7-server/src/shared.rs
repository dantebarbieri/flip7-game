//! The public copy of a finished game, for anyone who has a link to it.
//!
//! Every struct is taken apart field by field, so a field added to a replay
//! later does not compile here until someone decides whether to publish it.
//!
//! Some games come from a browser, so no text in a replay is trusted: what is not
//! a word of the game's own does not get out.

use flip7_core::{GameHistory, rules_by_name, strategy_by_name};
use game_accounts::share::{SharedSeat, shared_names};
use serde::Serialize;
use uuid::Uuid;

use crate::history::is_human;
use crate::replay::{REPLAY_FORMAT, ReplayBundle, ReplaySeat};
use crate::room::FRIENDLY_NAMES;
use crate::store::{GameConfig, SeatRecord};

#[derive(Debug, Serialize)]
pub struct PublicSeat {
    pub name: String,
    /// Also the bot that took over from someone who left.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub forfeited: bool,
}

#[derive(Debug, Serialize)]
pub struct PublicReplay {
    pub replay_format: u32,
    pub game: &'static str,
    /// "online" or "local".
    pub mode: &'static str,
    pub turn_timer_secs: Option<u64>,
    pub odds: bool,
    /// The seat of whoever made the link.
    pub shared_by: usize,
    pub seats: Vec<PublicSeat>,
    pub state_hash: String,
    pub history: GameHistory,
}

/// Whether a bot is called what the game calls one: a name from its list, or its
/// strategy, which older games numbered ("Racer 2").
fn is_bot_name(name: &str) -> bool {
    let base = match name.rsplit_once(' ') {
        Some((base, n)) if n.parse::<u8>().is_ok_and(|parsed| parsed.to_string() == n) => base,
        _ => name,
    };
    FRIENDLY_NAMES.contains(&name) || strategy_by_name(base).is_some()
}

/// What everyone is called in public. Only the sharer's own name can be anything.
fn public_names(records: &[SeatRecord], config: &GameConfig, shared_by: usize) -> Vec<String> {
    let sharer = records[shared_by].name.trim().to_lowercase();
    let names: Vec<String> = records
        .iter()
        .enumerate()
        .map(|(i, record)| {
            if i == shared_by || is_human(record, config, i) || is_bot_name(&record.name) {
                return record.name.clone();
            }
            let name = format!("Computer {}", i + 1);
            match name.to_lowercase() == sharer {
                true => format!("{name} (1)"),
                false => name,
            }
        })
        .collect();
    let seats: Vec<SharedSeat> = names
        .iter()
        .enumerate()
        .map(|(i, name)| SharedSeat {
            name,
            public: i == shared_by || !is_human(&records[i], config, i),
        })
        .collect();
    shared_names(&seats)
}

/// `None` if `sharer` was not a person in this game, or if this version cannot
/// read the stored replay.
pub fn build(
    bundle: &[u8],
    records: &[SeatRecord],
    config: &GameConfig,
    sharer: Uuid,
) -> Option<PublicReplay> {
    let ReplayBundle {
        replay_format,
        game: _,
        engine_build: _,
        mode: _,
        turn_timer_secs,
        odds,
        seats,
        state_hash,
        history,
    } = serde_json::from_slice(bundle).ok()?;
    let GameHistory {
        rules_rev,
        rules_name,
        seed,
        scripted,
        num_players,
        names: stored_names,
        actions,
        rounds,
        rounds_played,
        final_scores,
        winners,
        truncated,
    } = history;
    if replay_format != REPLAY_FORMAT
        || [seats.len(), stored_names.len(), num_players] != [records.len(); 3]
    {
        return None;
    }
    let rules_name = rules_by_name(&rules_name)?.name().to_string();
    if state_hash.len() != 16 || !state_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let shared_by = (0..records.len())
        .find(|&i| is_human(&records[i], config, i) && records[i].account_id == Some(sharer))?;
    let names = public_names(records, config, shared_by);
    let seats = seats
        .into_iter()
        .zip(&names)
        .map(|(seat, name)| {
            let ReplaySeat {
                name: _,
                bot,
                forfeited,
            } = seat;
            PublicSeat {
                name: name.clone(),
                bot: bot.and_then(|bot| Some(strategy_by_name(&bot)?.name().to_string())),
                forfeited,
            }
        })
        .collect();
    Some(PublicReplay {
        replay_format,
        game: "flip7",
        mode: if config.local { "local" } else { "online" },
        turn_timer_secs,
        odds,
        shared_by,
        seats,
        state_hash,
        history: GameHistory {
            rules_rev,
            rules_name,
            seed,
            scripted,
            num_players,
            names,
            actions,
            rounds,
            rounds_played,
            final_scores,
            winners,
            truncated,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay;
    use flip7_core::strategies::RandomStrategy;
    use flip7_core::{InteractiveGame, StandardRules};
    use serde_json::{Value, json};
    use std::sync::Arc;

    /// Ben was away too long, so a bot has his seat and his name is on a "Bot".
    #[test]
    fn a_forfeited_seat_still_hides_its_person() {
        let (ann, ben, bot) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let seat = |name: &str, strategy: Option<&str>, account_id| SeatRecord {
            name: name.into(),
            kind: if strategy.is_some() { "Bot" } else { "Human" }.into(),
            bot_strategy: strategy.map(Into::into),
            session_token: Some("session-secret".into()),
            account_id,
            guest: false,
        };
        let records = [
            seat("Player 2", None, Some(ann)),
            seat("Benedict", Some("Accountant"), Some(ben)),
            seat("Mia", Some("Banker"), Some(bot)),
            seat("Zebulon", None, None),
        ];
        let names: Vec<String> = records.iter().map(|r| r.name.clone()).collect();
        let config = GameConfig {
            seed: 7.into(),
            rules: "Standard".into(),
            names: names.clone(),
            creator: 0,
            turn_timer_secs: Some(60),
            odds: true,
            local: false,
            ledger: None,
            started_at: None,
            forfeits: vec![(1, 100)],
            human_actions: 1,
            party: Some(Uuid::new_v4()),
        };
        let mut game = InteractiveGame::new(Arc::new(StandardRules), names, config.seed).unwrap();
        while !game.is_over() {
            let action = game.bot_action(&RandomStrategy);
            game.apply_action(action.unwrap_or(flip7_core::PlayerAction::ContinueToNextRound))
                .unwrap();
        }
        let stored = replay::build(&records, &config, &game).unwrap();
        // The first replays had accounts in them, and nothing says what a later one adds.
        let mut older: Value = serde_json::from_slice(&stored).unwrap();
        for (i, id) in [ann, ben, bot].into_iter().enumerate() {
            older["seats"][i]["account_id"] = json!(id);
        }
        older["room_code"] = json!("SECRET");
        older["history"]["chat"] = json!(["Hello Zebulon"]);
        for round in older["history"]["rounds"].as_array_mut().unwrap() {
            round["result"].as_object_mut().unwrap().remove("statuses");
        }

        for bundle in [stored.clone(), older.to_string().into_bytes()] {
            let copy = build(&bundle, &records, &config, ann).unwrap();
            let names = ["Player 2", "Player 2 (1)", "Mia", "Player 4"];
            assert_eq!(copy.history.names, names);
            assert!(copy.seats.iter().map(|s| &s.name).eq(&names));
            assert!(copy.seats[1].forfeited);
            assert_eq!(copy.shared_by, 0);
            assert_eq!(copy.history.actions, game.history().actions);
            assert_eq!(copy.state_hash, game.state_hash());
            let text = serde_json::to_string(&copy).unwrap();
            let ids = [ann, ben, bot, config.party.unwrap()].map(|id| id.to_string());
            let words = ["Benedict", "Zebulon", "account", "SECRET", "session"];
            for secret in ids.iter().map(String::as_str).chain(words) {
                assert!(!text.contains(secret), "{secret}");
            }
        }

        // Nothing that is not the game's own gets out of the other texts.
        let mut made_up: Value = serde_json::from_slice(&stored).unwrap();
        for field in ["game", "mode", "engine_build"] {
            made_up[field] = json!("Zebulon");
        }
        made_up["seats"][2]["bot"] = json!("Zebulon");
        made_up["seats"][2]["name"] = json!("Zebulon");
        made_up["history"]["names"][2] = json!("Zebulon");
        let copy = build(made_up.to_string().as_bytes(), &records, &config, ann).unwrap();
        assert_eq!((copy.game, copy.mode), ("flip7", "online"));
        assert!(!serde_json::to_string(&copy).unwrap().contains("Zebulon"));
        for path in ["/history/rules_name", "/state_hash"] {
            let mut made_up: Value = serde_json::from_slice(&stored).unwrap();
            *made_up.pointer_mut(path).unwrap() = json!("Zebulon");
            assert!(build(made_up.to_string().as_bytes(), &records, &config, ann).is_none());
        }

        assert!(build(&stored, &records, &config, bot).is_none());
        assert!(build(&stored, &records[1..], &config, ann).is_none());
        let newer = String::from_utf8(stored).unwrap();
        let newer = newer.replacen("\"replay_format\":1", "\"replay_format\":2", 1);
        assert!(build(newer.as_bytes(), &records, &config, ann).is_none());
    }

    #[test]
    fn a_bot_keeps_only_a_name_of_the_games_own() {
        for name in ["Mia", "Racer", "Racer 2", "Three Card", "Three Card 3"] {
            assert!(is_bot_name(name), "{name}");
        }
        for name in [
            "Grandma",
            "mia",
            "Mia 2",
            "Racer 02",
            "Racer 5551234",
            "Racer X",
            "",
            " 2",
        ] {
            assert!(!is_bot_name(name), "{name}");
        }
    }
}
