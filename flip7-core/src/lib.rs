//! Flip 7 engine: rules, bots and simulator.
//!
//! [`Table`] enforces a [`Rules`] implementation as a state machine that stops
//! at every decision. [`InteractiveGame`] wraps it with a seed, an action log
//! and views for play, and [`Simulator`] plays bots against each other through
//! the same code. See `docs/design.md` for the rules as implemented.

pub mod card;
pub mod error;
pub mod explore;
pub mod history;
pub mod interactive;
pub mod line;
pub mod odds;
pub mod pace;
pub mod race;
pub mod review;
pub mod rng;
pub mod rules;
pub mod simulator;
pub mod skill;
pub mod strategies;
pub mod strategy;
pub mod table;

pub use card::{Card, CardCounts, standard_deck};
pub use error::{Flip7Error, Result};
pub use explore::{Exploration, explore};
pub use history::{GameHistory, RULES_REV, RoundHistory, SavedGame, ScriptedStart};
pub use interactive::{GameView, InteractiveGame, PlayerView, ViewOptions, play_game};
pub use line::{Line, LineStatus};
pub use odds::{DrawOdds, draw_odds, flip_three_bust_chance, flip_three_value};
pub use pace::playback_ms;
pub use race::RaceModel;
pub use rng::Seed;
pub use rules::{ReshuffleRules, Rules, ScoreBreakdown, StandardRules, rules_by_name};
pub use simulator::{AggregateStats, GameStats, Simulator, wilson_interval};
pub use strategies::{all_strategies, strategy_by_name};
pub use strategy::{Complexity, Strategy, StrategyDescription, StrategyView};
pub use table::{
    ActionNeeded, DrawReason, Event, Frame, PlayerAction, PublicTable, RoundResult, Table, WhatIf,
    WhatIfStep,
};
