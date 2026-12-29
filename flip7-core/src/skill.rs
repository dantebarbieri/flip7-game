//! How strong the bots are, as measured by `flip7-calibrate`. See
//! docs/calibration.md.

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

/// Games against the Banker, two at the table, taking turns to act first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeadsUp {
    pub games: u32,
    pub wins: u32,
}

/// What the calibration writes to `skill.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillRecord {
    pub name: String,
    /// `None` for a bot that wins too seldom to be rated.
    pub rating: Option<i32>,
    /// `None` for the Banker itself.
    pub heads_up: Option<HeadsUp>,
}

/// How hard a bot is to beat, in a word. The limits are in rating points, with
/// the Banker, a sensible player, at 1500. No bot has earned a word above
/// "Hard": the best ones win about 59% of games for two against the Banker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub enum Difficulty {
    Beginner,
    Easy,
    Medium,
    Hard,
    Expert,
}

impl Difficulty {
    /// The least rating for every label above the first.
    pub const LIMITS: [(i32, Self); 4] = [
        (1200, Self::Easy),
        (1450, Self::Medium),
        (1520, Self::Hard),
        (1650, Self::Expert),
    ];

    /// A bot too weak to be rated is for beginners.
    pub fn of(rating: Option<i32>) -> Self {
        Self::LIMITS
            .into_iter()
            .rev()
            .find(|(least, _)| rating.is_some_and(|r| r >= *least))
            .map_or(Self::Beginner, |(_, label)| label)
    }
}

/// A bot's strength as the app shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Skill {
    pub label: Difficulty,
    pub rating: Option<i32>,
    /// Share of games for two won against the Banker, in percent. `None` for
    /// the Banker itself.
    pub beats_banker: Option<u32>,
}

/// `None` for a bot that was never measured.
pub fn skill_of(name: &str) -> Option<Skill> {
    let record = SKILL.iter().find(|r| r.name == name)?;
    Some(Skill {
        label: Difficulty::of(record.rating),
        rating: record.rating,
        beats_banker: record
            .heads_up
            .as_ref()
            .map(|h| (100.0 * f64::from(h.wins) / f64::from(h.games)).round() as u32),
    })
}

static SKILL: LazyLock<Vec<SkillRecord>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("skill.json")).expect("skill.json is valid")
});

pub fn skill_records() -> &'static [SkillRecord] {
    &SKILL
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::all_strategies;

    #[test]
    fn labels_follow_the_limits() {
        for (rating, label) in [
            (None, Difficulty::Beginner),
            (Some(1199), Difficulty::Beginner),
            (Some(1200), Difficulty::Easy),
            (Some(1450), Difficulty::Medium),
            (Some(1519), Difficulty::Medium),
            (Some(1520), Difficulty::Hard),
            (Some(1650), Difficulty::Expert),
        ] {
            assert_eq!(Difficulty::of(rating), label, "{rating:?}");
        }
    }

    #[test]
    fn every_bot_was_measured() {
        for bot in all_strategies() {
            let skill = skill_of(bot.name()).unwrap_or_else(|| panic!("{}", bot.name()));
            assert_eq!(skill.beats_banker.is_none(), bot.name() == "Banker");
        }
        assert_eq!(skill_records().len(), all_strategies().len());
        assert_eq!(skill_of("Banker").unwrap().rating, Some(1500));
        assert!(skill_of("Nobody").is_none());
    }
}
