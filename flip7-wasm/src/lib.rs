//! The engine for JavaScript. Every function takes and returns JSON strings;
//! failures come back as `{"error": "..."}`.
//!
//! This runs on the player's own device, so nothing here keeps secrets from
//! them: a saved game contains the seed. Online play goes through the server.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use flip7_core::skill::{Skill, skill_of};
use flip7_core::{
    Card, Event, GameView, InteractiveGame, Line, PlayerAction, RULES_REV, RoundResult, Rules,
    SavedGame, ScriptedStart, Seed, Simulator, StandardRules, Strategy, StrategyDescription,
    ViewOptions, explore, playback_ms, strategies::playable_strategies, strategy_by_name,
    wilson_interval,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

type Answer<T> = Result<T, String>;

fn respond<T: Serialize>(answer: Answer<T>) -> String {
    match answer.and_then(|value| serde_json::to_string(&value).map_err(text)) {
        Ok(json) => json,
        Err(error) => serde_json::json!({ "error": error }).to_string(),
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn parse<T: DeserializeOwned>(json: &str) -> Answer<T> {
    serde_json::from_str(json).map_err(text)
}

fn rules_by_name(name: &str) -> Answer<Arc<dyn Rules>> {
    flip7_core::rules_by_name(name).ok_or_else(|| format!("unknown rules: {name}"))
}

fn strategy(name: &str) -> Answer<Box<dyn Strategy>> {
    strategy_by_name(name).ok_or_else(|| format!("unknown bot: {name}"))
}

/// Things JavaScript refers to by number until it frees them.
struct Shelf<T> {
    items: HashMap<u32, T>,
    last_id: u32,
}

impl<T> Shelf<T> {
    fn new() -> Self {
        Self {
            items: HashMap::new(),
            last_id: 0,
        }
    }

    fn put(&mut self, item: T) -> u32 {
        self.last_id += 1;
        self.items.insert(self.last_id, item);
        self.last_id
    }
}

thread_local! {
    static GAMES: RefCell<Shelf<InteractiveGame>> = RefCell::new(Shelf::new());
    static REPLAYS: RefCell<Shelf<Vec<Step>>> = RefCell::new(Shelf::new());
}

fn with_game<T>(id: u32, act: impl FnOnce(&mut InteractiveGame) -> Answer<T>) -> Answer<T> {
    GAMES.with_borrow_mut(|games| act(games.items.get_mut(&id).ok_or("no such game")?))
}

// --- Playing ---

#[derive(Deserialize)]
struct NewGame {
    names: Vec<String>,
    seed: Seed,
    /// The standard ones if left out.
    #[serde(default)]
    rules: Option<String>,
    #[serde(default)]
    scripted: Option<ScriptedStart>,
    #[serde(default)]
    odds: bool,
}

/// A decision, what everyone saw happen, and the table afterward. The first
/// step of a game is the deal, which nobody decided.
#[derive(Debug, Serialize)]
struct Step {
    action: Option<PlayerAction>,
    events: Vec<Event>,
    view: GameView,
}

#[derive(Serialize)]
struct Opened {
    id: u32,
    #[serde(flatten)]
    first: Step,
}

fn deal(game: &InteractiveGame, odds: bool) -> Step {
    Step {
        action: None,
        events: game.history().rounds[0].events.clone(),
        view: game.view(ViewOptions { odds }),
    }
}

/// `{ names, seed, rules?, scripted?, odds? }` to `{ id, action: null, events, view }`.
#[wasm_bindgen]
pub fn create_game(config: &str) -> String {
    respond((|| {
        let config: NewGame = parse(config)?;
        let rules = rules_by_name(config.rules.as_deref().unwrap_or(StandardRules.name()))?;
        let game = match config.scripted {
            Some(start) => InteractiveGame::scripted(rules, config.names, config.seed, start),
            None => InteractiveGame::new(rules, config.names, config.seed),
        }
        .map_err(text)?;
        let first = deal(&game, config.odds);
        let id = GAMES.with_borrow_mut(|games| games.put(game));
        Ok(Opened { id, first })
    })())
}

/// Apply an action; returns a step.
#[wasm_bindgen]
pub fn apply_action(id: u32, action: &str, odds: bool) -> String {
    respond(with_game(id, |game| {
        let action = parse(action)?;
        let events = game.apply_action(action).map_err(text)?;
        Ok(Step {
            action: Some(action),
            events,
            view: game.view(ViewOptions { odds }),
        })
    }))
}

/// What a bot would do in the pending decision. Changes nothing.
#[wasm_bindgen]
pub fn bot_action(id: u32, name: &str) -> String {
    respond(with_game(id, |game| {
        game.bot_action(&*strategy(name)?).map_err(text)
    }))
}

#[wasm_bindgen]
pub fn get_view(id: u32, odds: bool) -> String {
    respond(with_game(id, |game| Ok(game.view(ViewOptions { odds }))))
}

#[wasm_bindgen]
pub fn save_game(id: u32) -> String {
    respond(with_game(id, |game| Ok(game.save())))
}

#[derive(Serialize)]
struct Loaded {
    id: u32,
    view: GameView,
    /// Saved by an engine with the same rules revision.
    same_rules: bool,
    /// Came out exactly as it was saved. `null` if the file does not say.
    same_state: Option<bool>,
}

fn restore(saved: &SavedGame) -> Answer<InteractiveGame> {
    InteractiveGame::restore(rules_by_name(&saved.rules_name)?, saved).map_err(text)
}

/// Continue a saved game.
#[wasm_bindgen]
pub fn load_game(saved: &str, odds: bool) -> String {
    respond((|| {
        let saved: SavedGame = parse(saved)?;
        let game = restore(&saved)?;
        let same_state = saved.state_hash.map(|hash| hash == game.state_hash());
        let view = game.view(ViewOptions { odds });
        let id = GAMES.with_borrow_mut(|games| games.put(game));
        Ok(Loaded {
            id,
            view,
            same_rules: saved.rules_rev == RULES_REV,
            same_state,
        })
    })())
}

#[wasm_bindgen]
pub fn free_game(id: u32) {
    GAMES.with_borrow_mut(|games| games.items.remove(&id));
}

// --- Replays ---

#[wasm_bindgen]
pub fn review_game(saved: &str) -> String {
    respond(parse::<SavedGame>(saved).and_then(|game| {
        flip7_core::review::review(&game).ok_or_else(|| "Review unavailable".to_string())
    }))
}

#[derive(Serialize)]
struct ReplayRound {
    /// Index of the step that deals the round.
    start: usize,
    result: Option<RoundResult>,
}

#[derive(Serialize)]
struct ReplayInfo {
    id: u32,
    steps: usize,
    names: Vec<String>,
    rounds: Vec<ReplayRound>,
    winners: Vec<usize>,
    same_rules: bool,
    same_state: Option<bool>,
}

/// Play a saved game back; fetch it step by step with [`replay_step`].
#[wasm_bindgen]
pub fn open_replay(saved: &str) -> String {
    respond((|| {
        let saved: SavedGame = parse(saved)?;
        let start = SavedGame {
            actions: Vec::new(),
            ..saved.clone()
        };
        let mut game = restore(&start)?;
        let mut steps = vec![deal(&game, true)];
        for &action in &saved.actions {
            let events = game.apply_action(action).map_err(text)?;
            steps.push(Step {
                action: Some(action),
                events,
                view: game.view(ViewOptions { odds: true }),
            });
        }
        let starts = steps.iter().enumerate().filter(|(_, step)| {
            step.events
                .iter()
                .any(|e| matches!(e, Event::RoundStarted { .. }))
        });
        let rounds = starts
            .zip(&game.history().rounds)
            .map(|((start, _), round)| ReplayRound {
                start,
                result: round.result.clone(),
            })
            .collect();
        Ok(ReplayInfo {
            names: saved.names,
            rounds,
            winners: game.history().winners.clone(),
            same_rules: saved.rules_rev == RULES_REV,
            same_state: saved.state_hash.map(|hash| hash == game.state_hash()),
            steps: steps.len(),
            id: REPLAYS.with_borrow_mut(|replays| replays.put(steps)),
        })
    })())
}

/// Step `index` of a replay. Step 0 is the first deal.
#[wasm_bindgen]
pub fn replay_step(id: u32, index: usize) -> String {
    REPLAYS.with_borrow(|replays| {
        let step = replays.items.get(&id).and_then(|steps| steps.get(index));
        respond(step.ok_or_else(|| "no such step".to_string()))
    })
}

#[wasm_bindgen]
pub fn free_replay(id: u32) {
    REPLAYS.with_borrow_mut(|replays| replays.items.remove(&id));
}

// --- Simulation ---

#[derive(Deserialize)]
struct Simulation {
    strategies: Vec<String>,
    seed: u64,
    /// First game to play.
    from: usize,
    #[serde(default)]
    count: usize,
}

impl Simulation {
    fn simulator(&self) -> Answer<Simulator> {
        let entrants = self
            .strategies
            .iter()
            .map(|name| strategy(name))
            .collect::<Answer<_>>()?;
        Ok(Simulator::new(Arc::new(StandardRules), entrants, self.seed))
    }
}

/// `{ strategies, seed, from, count }` to a list of results, one per game, with
/// winners and scores per entrant rather than per seat.
#[wasm_bindgen]
pub fn simulate(config: &str) -> String {
    respond((|| {
        let config: Simulation = parse(config)?;
        let simulator = config.simulator()?;
        (config.from..config.from + config.count)
            .map(|index| simulator.stats(index).map_err(text))
            .collect::<Answer<Vec<_>>>()
    })())
}

/// Game `from` of a simulation as a saved game, to watch it.
#[wasm_bindgen]
pub fn simulated_game(config: &str) -> String {
    respond((|| {
        let config: Simulation = parse(config)?;
        let history = config.simulator()?.history(config.from).map_err(text)?;
        Ok(SavedGame {
            rules_rev: history.rules_rev,
            rules_name: history.rules_name,
            seed: history.seed,
            scripted: history.scripted,
            names: history.names,
            actions: history.actions,
            state_hash: None,
        })
    })())
}

/// 95% Wilson intervals for each number of wins (a JSON list) out of `games`.
#[wasm_bindgen]
pub fn win_intervals(wins: &str, games: usize) -> String {
    respond(parse::<Vec<usize>>(wins).map(|wins| {
        wins.into_iter()
            .map(|won| wilson_interval(won, games))
            .collect::<Vec<_>>()
    }))
}

// --- Reference ---

#[wasm_bindgen]
pub fn get_strategies() -> String {
    respond(Ok(playable_strategies()
        .iter()
        .map(|s| BotInfo {
            description: s.describe(),
            skill: skill_of(s.name()),
        })
        .collect::<Vec<_>>()))
}

#[derive(Serialize)]
struct BotInfo {
    #[serde(flatten)]
    description: StrategyDescription,
    skill: Option<Skill>,
}

/// Time the server allows for showing a list of events.
#[wasm_bindgen]
pub fn events_ms(events: &str) -> String {
    respond(parse::<Vec<Event>>(events).map(|events| playback_ms(&events)))
}

#[wasm_bindgen]
pub fn rules_rev() -> u32 {
    RULES_REV
}

/// What a line `{ cards, status }` is worth, exactly as given.
#[wasm_bindgen]
pub fn score_line(line: &str) -> String {
    respond(parse::<Line>(line).map(|line| StandardRules.score(&line)))
}

/// Score and odds for a list of card codes drawn from a full deck.
#[wasm_bindgen]
pub fn explore_line(cards: &str) -> String {
    respond((|| {
        let cards: Vec<Card> = parse(cards)?;
        explore(&cards, &StandardRules).map_err(text)
    })())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn value(json: &str) -> Value {
        let value: Value = serde_json::from_str(json).unwrap();
        assert!(value.get("error").is_none(), "{value}");
        value
    }

    #[test]
    fn plays_saves_loads_and_replays_a_whole_game() {
        let created = value(&create_game(
            &json!({ "names": ["A", "B", "C"], "seed": 5 }).to_string(),
        ));
        assert_eq!(created["events"][0]["type"], "round_started");
        let id = created["id"].as_u64().unwrap() as u32;
        let mut last = created["view"].clone();
        let mut steps = 1;
        while last["action_needed"]["type"] != "GameOver" {
            let action = bot_action(id, "Accountant");
            last = value(&apply_action(id, &action, false))["view"].clone();
            steps += 1;
        }
        let saved = save_game(id);
        let loaded = value(&load_game(&saved, false));
        assert_eq!(loaded["view"], last);
        assert_eq!(
            (&loaded["same_rules"], &loaded["same_state"]),
            (&json!(true), &json!(true))
        );

        let replay = value(&open_replay(&saved));
        assert_eq!(replay["steps"], steps);
        assert_eq!(replay["winners"], last["action_needed"]["winners"]);
        let replay_id = replay["id"].as_u64().unwrap() as u32;
        let rounds = replay["rounds"].as_array().unwrap();
        for round in rounds {
            let start = round["start"].as_u64().unwrap() as usize;
            let step = value(&replay_step(replay_id, start));
            assert!(step["events"].to_string().contains("round_started"));
            assert!(round["result"].is_object());
        }
        free_replay(replay_id);
        assert!(replay_step(replay_id, 0).contains("error"));
        free_game(id);
        assert!(get_view(id, false).contains("no such game"));
    }

    #[test]
    fn says_when_a_save_does_not_match() {
        let created = value(&create_game(
            &json!({ "names": ["A", "B"], "seed": 1 }).to_string(),
        ));
        let id = created["id"].as_u64().unwrap() as u32;
        let mut saved = value(&save_game(id));
        saved["rules_rev"] = json!(99);
        saved["state_hash"] = json!("0");
        let loaded = value(&load_game(&saved.to_string(), false));
        assert_eq!(
            (&loaded["same_rules"], &loaded["same_state"]),
            (&json!(false), &json!(false))
        );
        saved["rules_name"] = json!("Other");
        assert!(load_game(&saved.to_string(), false).contains("unknown rules"));
        assert!(load_game("{}", false).contains("error"));
    }

    #[test]
    fn a_simulated_game_replays_to_its_listed_result() {
        let config =
            json!({ "strategies": ["Racer", "Banker", "Bully"], "seed": 9, "from": 4, "count": 3 });
        let results = value(&simulate(&config.to_string()));
        let replay = value(&open_replay(&simulated_game(&config.to_string())));
        let winner = results[0]["winners"][0].as_u64().unwrap() as usize;
        let names = ["Racer", "Banker", "Bully"];
        let seat = replay["winners"][0].as_u64().unwrap() as usize;
        assert_eq!(replay["names"][seat], names[winner]);
        assert_eq!(results.as_array().unwrap().len(), 3);
    }
}
