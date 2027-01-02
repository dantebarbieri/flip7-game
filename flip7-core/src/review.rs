//! Postgame analysis. Only the replay driver sees the actual deal.
use crate::strategies::strategist::play_out;
use crate::strategies::{AccountantStrategy, BankerStrategy, grandmaster_policy, supported};
use crate::{
    ActionNeeded, Card, Event, InteractiveGame, PlayerAction, RULES_REV, RaceModel, SavedGame,
    Strategy, StrategyView, Table, draw_odds, rules_by_name,
};
use rand::SeedableRng;
use serde::Serialize;

const SAMPLES: usize = 128;

#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
pub enum Grade {
    Brilliant,
    Great,
    Best,
    Close,
    Inaccuracy,
    Mistake,
    Blunder,
}

// A large margin alone can be an obvious move. For a surprise, both a
// fixed-score player and a card counter must have chosen differently.
fn disagreements(view: &StrategyView, played: PlayerAction) -> u8 {
    let needed = view.table.action_needed(&**view.rules);
    let differs = |bot: &dyn Strategy| {
        let mut rng = chacha20::ChaCha8Rng::seed_from_u64(0);
        match &needed {
            ActionNeeded::HitOrStay { .. } => {
                bot.wants_hit(view, &mut rng) != (played == PlayerAction::Hit)
            }
            ActionNeeded::ChooseTarget { card, options, .. } => {
                let target = bot.choose_target(view, *card, options, &mut rng);
                played != PlayerAction::ChooseTarget { target }
            }
            _ => false,
        }
    };
    u8::from(differs(&BankerStrategy::default())) + u8::from(differs(&AccountantStrategy))
}

fn grade(gap: f64, clear: bool, missed: impl FnOnce() -> u8) -> Grade {
    if !clear {
        Grade::Close
    } else if gap <= -0.02 {
        match missed() {
            2 if gap <= -0.05 => Grade::Brilliant,
            0 => Grade::Best,
            _ => Grade::Great,
        }
    } else if gap < 0. {
        Grade::Best
    } else if gap < 0.02 {
        Grade::Inaccuracy
    } else if gap < 0.05 {
        Grade::Mistake
    } else {
        Grade::Blunder
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Choice {
    pub grade: Grade,
    pub step: usize,
    pub round: usize,
    pub card: Option<Card>,
    pub points: i32,
    pub risk: f64,
    pub played: PlayerAction,
    pub grandmaster: Option<PlayerAction>,
    pub alternatives: Vec<(PlayerAction, f64)>,
    pub gap: f64,
    pub clear: bool,
}

#[derive(Default, Serialize, Debug, PartialEq)]
pub struct Review {
    pub choices: Vec<Choice>,
    pub hits: usize,
    pub expected_busts: f64,
    pub busts: usize,
    pub estimate: Option<[i32; 3]>,
}

impl Review {
    /// Separate styles with similar regret but very different risks.
    pub fn style(&self) -> usize {
        match self
            .choices
            .iter()
            .filter(|c| c.played == PlayerAction::Stay)
            .map(|c| c.points)
            .min()
        {
            None => 0,
            Some(0..=10) => 1,
            Some(_) => 2,
        }
    }

    /// Same statistic in calibration and play: mean win probability left on
    /// the table per decision. Log compresses the long tail of endgame swings.
    pub fn loss(&self) -> Option<f64> {
        let n = self.choices.len();
        let clear = self.choices.iter().filter(|c| c.clear).count();
        if n < 12 || clear < 5 || self.choices.first()?.round + 3 > self.choices.last()?.round {
            return None;
        }
        Some((0.0001 + self.choices.iter().map(|c| c.gap.max(0.0)).sum::<f64>() / n as f64).ln())
    }
}

fn evaluate(view: StrategyView, step: usize, played: PlayerAction) -> Option<Choice> {
    let (actions, card) = match view.table.action_needed(&**view.rules) {
        ActionNeeded::HitOrStay { can_stay: true, .. } => {
            (vec![PlayerAction::Hit, PlayerAction::Stay], None)
        }
        ActionNeeded::ChooseTarget { options, card, .. } if options.len() > 1 => (
            options
                .into_iter()
                .map(|target| PlayerAction::ChooseTarget { target })
                .collect(),
            Some(card),
        ),
        _ => return None,
    };
    let actual = actions.iter().position(|&a| a == played)?;
    let grandmaster = supported("Grandmaster", view.table.num_players(), view.rules.name())
        .then(|| grandmaster_policy(&view));
    let mut rng = chacha20::ChaCha8Rng::seed_from_u64(0xfeed_0000 + step as u64);
    let mut deal = Table::imagine(view.rules.clone(), view.table, &mut rng);
    let mut game = deal.clone();
    let mut samples = vec![[0.0; SAMPLES]; actions.len()];
    for i in 0..SAMPLES {
        deal.reimagine(view.table);
        for (&action, row) in actions.iter().zip(&mut samples) {
            game.reimagine_like(view.table, &deal);
            game.apply(action).ok()?;
            play_out(&mut game);
            row[i] = RaceModel::get().win_chance(
                &game.public().totals,
                view.me,
                view.rules.target_score(),
            );
        }
    }
    let n = SAMPLES as f64;
    let alternatives: Vec<_> = actions
        .into_iter()
        .zip(samples.iter().map(|row| row.iter().sum::<f64>() / n))
        .collect();
    let other = (0..alternatives.len())
        .filter(|&i| i != actual)
        .max_by(|&i, &j| alternatives[i].1.total_cmp(&alternatives[j].1))?;
    let gap = alternatives[other].1 - alternatives[actual].1;
    let variance = samples[other]
        .iter()
        .zip(samples[actual])
        .map(|(a, b)| (a - b - gap).powi(2))
        .sum::<f64>()
        / (n - 1.0);
    let clear = gap.abs() > 0.0025 + 2.5 * (variance / n).sqrt();
    Some(Choice {
        grade: grade(gap, clear, || disagreements(&view, played)),
        step,
        round: view.table.round_number,
        card,
        points: view.round_score(view.me),
        risk: draw_odds(view.my_line(), view.table.draw_pool(), &**view.rules).bust_chance(),
        played,
        grandmaster,
        alternatives,
        gap,
        clear,
    })
}

pub fn review(saved: &SavedGame) -> Option<Vec<Review>> {
    if saved.rules_rev != RULES_REV || saved.actions.len() > 4096 {
        return None;
    }
    let rules = rules_by_name(&saved.rules_name)?;
    let mut start = saved.clone();
    start.actions.clear();
    let mut game = InteractiveGame::restore(rules.clone(), &start).ok()?;
    let mut seats: Vec<_> = saved.names.iter().map(|_| Review::default()).collect();
    for (i, &action) in saved.actions.iter().enumerate() {
        let choice = game.action_needed().player().and_then(|me| {
            evaluate(
                StrategyView {
                    me,
                    table: game.table(),
                    rules: &rules,
                },
                i + 1,
                action,
            )
            .map(|c| (me, c))
        });
        let events = game.apply_action(action).ok()?;
        if let Some((me, c)) = choice {
            let seat = &mut seats[me];
            if action == PlayerAction::Hit {
                seat.hits += 1;
                seat.expected_busts += c.risk;
                seat.busts += usize::from(
                    events
                        .iter()
                        .any(|e| matches!(e,Event::Busted{player,..} if *player==me)),
                );
            }
            seat.choices.push(c);
        }
    }
    if !game.is_over()
        || saved
            .state_hash
            .as_ref()
            .is_some_and(|h| *h != game.state_hash())
    {
        return None;
    }
    if saved.scripted.is_none() {
        let group = match seats.len() {
            2 => 0,
            3..=5 => 1,
            6..=8 => 2,
            _ => return Some(seats),
        };
        for seat in &mut seats {
            seat.estimate = seat.loss().and_then(|x| estimate(x, group, seat.style()));
        }
    }
    Some(seats)
}

// Mean and standard deviation from examples/review_calibration.rs, grouped
// by the nearest measured table size (2, 4, 7). Equal prior weight per bot.
type Fit = (&'static str, [(f64, f64); 3], [[u16; 3]; 3]);
const FIT: [Fit; 9] = [
    (
        "Random",
        [(-3.658, 0.420), (-3.917, 0.534), (-4.523, 0.629)],
        [[0, 56, 1], [0, 48, 1], [0, 42, 0]],
    ),
    (
        "Daredevil",
        [(-4.629, 0.924), (-5.469, 1.267), (-6.243, 1.407)],
        [[60, 0, 0], [60, 0, 0], [59, 0, 0]],
    ),
    (
        "Worrier",
        [(-4.724, 0.651), (-4.478, 0.461), (-4.807, 0.636)],
        [[0, 11, 49], [0, 23, 36], [0, 21, 37]],
    ),
    (
        "Three Card",
        [(-5.221, 0.863), (-4.860, 0.753), (-5.113, 0.828)],
        [[0, 0, 60], [0, 2, 57], [0, 1, 58]],
    ),
    (
        "Bully",
        [(-5.894, 0.890), (-5.384, 1.013), (-5.416, 1.140)],
        [[0, 0, 60]; 3],
    ),
    (
        "Banker",
        [(-6.293, 0.825), (-6.138, 1.153), (-5.967, 1.386)],
        [[0, 0, 60], [0, 0, 60], [0, 0, 58]],
    ),
    (
        "Accountant",
        [(-6.544, 1.223), (-6.486, 1.197), (-6.047, 1.321)],
        [[0, 1, 59], [0, 0, 60], [0, 1, 59]],
    ),
    (
        "Racer",
        [(-7.403, 1.219), (-6.724, 1.347), (-6.970, 1.416)],
        [[0, 6, 54], [0, 16, 43], [0, 26, 34]],
    ),
    (
        "Strategist",
        [(-7.740, 0.944), (-7.921, 1.041), (-7.813, 0.950)],
        [[0, 5, 55], [1, 1, 58], [2, 1, 55]],
    ),
];

fn estimate(x: f64, group: usize, style: usize) -> Option<[i32; 3]> {
    let (mut mass, mut sum, mut squares) = (0., 0., 0.);
    for (name, parameters, counts) in FIT {
        let rating = f64::from(crate::skill::skill_of(name)?.rating?);
        let (mean, sd) = parameters[group];
        let frequency =
            f64::from(counts[group][style] + 1) / f64::from(counts[group].iter().sum::<u16>() + 3);
        let weight = frequency * (-0.5 * ((x - mean) / sd).powi(2)).exp() / sd;
        mass += weight;
        sum += rating * weight;
        squares += rating * rating * weight;
    }
    if mass < 0.05 {
        return None;
    }
    let center = sum / mass;
    let spread = (squares / mass - center * center).sqrt().max(100.);
    Some([center, center - spread, center + spread].map(|r| (r / 10.).round() as i32 * 10))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ScriptedStart, StandardRules, strategy_by_name};
    use std::sync::Arc;

    #[test]
    fn grades_gate_noise_and_require_a_surprise_for_brilliant() {
        for (gap, expected) in [
            (-0.10, Grade::Great),
            (-0.02, Grade::Great),
            (-0.01, Grade::Best),
            (0.01, Grade::Inaccuracy),
            (0.02, Grade::Mistake),
            (0.05, Grade::Blunder),
        ] {
            assert_eq!(grade(gap, true, || 1), expected);
            assert_eq!(grade(gap, false, || panic!()), Grade::Close);
        }
        assert_eq!(grade(-0.05, true, || 2), Grade::Brilliant);
        assert_eq!(grade(-0.049, true, || 2), Grade::Great);
        assert_eq!(grade(-0.5, true, || 0), Grade::Best);
    }

    #[test]
    fn unseen_cards_do_not_change_advice() {
        let evaluate_first = |seed, third| {
            let game = InteractiveGame::scripted(
                Arc::new(StandardRules),
                vec!["A".into(), "B".into()],
                seed,
                ScriptedStart {
                    top: vec![Card::Number(12), Card::Number(9), Card::Number(third)],
                    dealer: 0,
                },
            )
            .unwrap();
            let view = StrategyView {
                me: game.action_needed().player().unwrap(),
                rules: &game.shared_rules(),
                table: game.table(),
            };
            evaluate(view, 1, PlayerAction::Hit).unwrap()
        };
        let first = evaluate_first(3u64, 12);
        assert!(first.grandmaster.is_some());
        assert_eq!(first, evaluate_first(42u64, 5));
    }

    #[test]
    fn grandmaster_matches_live_bot_on_both_seats_and_skips_forced_moves() {
        let mut game =
            InteractiveGame::new(Arc::new(StandardRules), vec!["A".into(), "B".into()], 7u64)
                .unwrap();
        let bot = strategy_by_name("Grandmaster").unwrap();
        let mut expected = vec![vec![], vec![]];
        let mut step = 0;
        while !game.is_over() {
            step += 1;
            let needed = game.action_needed();
            let meaningful = match &needed {
                ActionNeeded::HitOrStay { can_stay, .. } => *can_stay,
                ActionNeeded::ChooseTarget { options, .. } => options.len() > 1,
                _ => false,
            };
            if meaningful {
                expected[needed.player().unwrap()].push((step, game.bot_action(&*bot).unwrap()));
            }
            game.apply_action(game.timeout_action().unwrap()).unwrap();
        }
        let reviews = review(&game.save()).unwrap();
        assert!(
            reviews
                .iter()
                .flat_map(|r| &r.choices)
                .any(|c| c.card.is_some())
        );
        for (r, actions) in reviews.iter().zip(expected) {
            assert!(r.choices.iter().any(|c| c.grandmaster != Some(c.played)));
            assert_eq!(
                r.choices
                    .iter()
                    .map(|c| (c.step, c.grandmaster.unwrap()))
                    .collect::<Vec<_>>(),
                actions
            );
        }
    }

    #[test]
    fn unsupported_tables_still_get_regular_reviews() {
        for (rules, seats) in [("Reshuffle", 2), ("Standard", 3)] {
            let mut game = InteractiveGame::new(
                rules_by_name(rules).unwrap(),
                vec!["Player".into(); seats],
                7u64,
            )
            .unwrap();
            let bot = strategy_by_name("Banker").unwrap();
            while !game.is_over() {
                game.apply_action(game.bot_action(&*bot).unwrap()).unwrap();
            }
            for seat in review(&game.save()).unwrap() {
                assert!(!seat.choices.is_empty());
                assert!(seat.choices.iter().all(|c| c.grandmaster.is_none()));
            }
        }
    }

    #[test]
    fn complete_only_and_calibrated() {
        assert_eq!(Review::default().loss(), None);
        assert!(estimate(-7.5, 0, 2).unwrap()[0] > estimate(-3.6, 0, 1).unwrap()[0]);
        assert!(estimate(-5.5, 1, 0).unwrap()[0] + 200 < estimate(-5.5, 1, 2).unwrap()[0]);
        let mut game =
            InteractiveGame::new(Arc::new(StandardRules), vec!["A".into(), "B".into()], 7u64)
                .unwrap();
        assert!(review(&game.save()).is_none());
        let bot = strategy_by_name("Banker").unwrap();
        while !game.is_over() {
            game.apply_action(game.bot_action(&*bot).unwrap()).unwrap();
        }
        let mut saved = game.save();
        let reviews = review(&saved).unwrap();
        for r in reviews {
            let [rating, lower, upper] = r.estimate.unwrap();
            assert!(lower < rating && rating < upper);
            assert!(r.hits > 0 && r.expected_busts > 0. && r.busts <= r.hits);
            for c in r.choices {
                assert_eq!(saved.actions[c.step - 1], c.played);
                assert!(
                    c.alternatives.len() >= 2 && c.alternatives.iter().any(|(a, _)| *a == c.played)
                );
            }
        }
        saved.state_hash = Some("wrong".into());
        assert!(review(&saved).is_none());
    }
}
