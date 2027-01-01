//! Frozen two-player network v1, trained from paired simulations.
use crate::{Card, PlayerAction as Action, Strategy, StrategyView, draw_odds};
use rand::Rng;
use std::sync::OnceLock;
pub struct Grandmaster;
use serde::Deserialize;

type Features = [f32; 32];

// Input-major layout so the inner loop vectorizes on both ARM and x86.
#[derive(Deserialize)]
struct Network {
    schema: String,
    w1: [Features; 32],
    b1: Features,
    w2: [[f32; 16]; 32],
    b2: [f32; 16],
    w3: [f32; 16],
    b3: f32,
    check: (Features, f32),
}

fn layer<const I: usize, const O: usize>(
    x: &[f32; I],
    w: &[[f32; O]; I],
    mut y: [f32; O],
) -> [f32; O] {
    for (&v, row) in x.iter().zip(w) {
        for (o, &weight) in y.iter_mut().zip(row) {
            *o += v * weight;
        }
    }
    y.map(|v| v.max(0.0))
}

impl Network {
    fn parse(bytes: &[u8], schema: &str) -> Self {
        let net: Self = serde_json::from_slice(bytes).expect("parse policy");
        assert_eq!(net.schema, schema, "incompatible policy");
        assert!(
            (net.score(&net.check.0) - net.check.1).abs() < 0.001,
            "Rust and PyTorch predictions disagree"
        );
        net
    }

    fn score(&self, x: &Features) -> f32 {
        let a = layer(x, &self.w1, self.b1);
        let b = layer(&a, &self.w2, self.b2);
        self.b3 + b.iter().zip(self.w3).map(|(v, w)| v * w).sum::<f32>()
    }
}

impl Strategy for Grandmaster {
    fn name(&self) -> &str {
        "Grandmaster"
    }
    fn describe(&self) -> crate::StrategyDescription {
        crate::StrategyDescription {
            name: self.name().into(),
            summary: "Trained on simulated decisions for two players under Standard rules.".into(),
            complexity: crate::Complexity::High,
            hit_or_stay: "Uses scores, visible cards and draw odds.".into(),
            targets: "Compares self and opponent using a learned policy.".into(),
            strengths: vec!["Fast decisions without simulations".into()],
            weaknesses: vec!["Trained for two players under standard rules only".into()],
        }
    }
    fn wants_hit(&self, v: &StrategyView, _: &mut dyn Rng) -> bool {
        assert_eq!(v.table.num_players(), 2);
        policy(v) == Action::Hit
    }
    fn choose_target(
        &self,
        v: &StrategyView,
        _: Card,
        options: &[usize],
        _: &mut dyn Rng,
    ) -> usize {
        assert_eq!(v.table.num_players(), 2);
        let Action::ChooseTarget { target } = policy(v) else {
            unreachable!()
        };
        assert!(options.contains(&target));
        target
    }
}

// At two seats the choices are binary: hit vs stay, or self vs opponent.
fn choices(view: &StrategyView) -> [Action; 2] {
    if view.table.card_in_hand().is_some() {
        [view.me, 1 - view.me].map(|target| Action::ChooseTarget { target })
    } else {
        [Action::Hit, Action::Stay]
    }
}

// Only a public view enters the feature encoder, policy and search.
fn features(v: &StrategyView) -> Features {
    let t = v.table;
    let me = v.me;
    let opp = 1 - me;
    let pool = t.draw_pool();
    let n = pool.total() as f32;
    let mut x = [0.; 32];
    for (offset, p) in [(0, me), (10, opp)] {
        let line = &t.lines[p];
        let odds = draw_odds(line, pool, &**v.rules);
        let score = v.round_score(p);
        let left = v.rules.target_score() - v.projected_total(p);
        x[offset..offset + 10].copy_from_slice(&[
            score as f32 / 30.,
            line.unique_numbers() as f32 / 6.,
            line.has_second_chance() as u8 as f32,
            line.has(Card::TimesTwo) as u8 as f32,
            (odds.busts + odds.saves) as f32 / n,
            left as f32 / 100.,
            (left as f32 / 20.).clamp(-1., 1.),
            (left <= 0) as u8 as f32,
            (line.unique_numbers() == 6) as u8 as f32,
            line.is_active() as u8 as f32,
        ]);
    }
    let diff = v.projected_total(me) - v.projected_total(opp);
    let rate = |c| pool.get(c) as f32 / n;
    x[20..].copy_from_slice(&[
        diff as f32 / 50.,
        (diff as f32 / 15.).clamp(-1., 1.),
        diff.signum() as f32,
        (t.card_in_hand() == Some(Card::Freeze)) as u8 as f32,
        (t.card_in_hand() == Some(Card::FlipThree)) as u8 as f32,
        rate(Card::TimesTwo),
        rate(Card::SecondChance),
        rate(Card::Freeze),
        rate(Card::FlipThree),
        n / 94.,
        margin(v) / 10.,
        (t.turn.is_none()) as u8 as f32,
    ]);
    x
}

// Expected immediate points from the next card, ignoring action-card effects.
fn margin(v: &StrategyView) -> f32 {
    let hand = v.my_line();
    let mask = hand.number_mask();
    let score = v.rules.score(hand);
    let bonus = if mask.count_ones() == 6 {
        v.rules.flip_bonus()
    } else {
        0
    };
    let loss = if hand.has_second_chance() {
        0
    } else {
        -score.total
    };
    let pool = v.table.draw_pool();
    let sum: i32 = pool
        .iter()
        .map(|(c, k)| {
            let gain = match c {
                Card::Number(i) if mask & (1 << i) != 0 => loss,
                Card::Number(i) => score.multiplier * i32::from(i) + bonus,
                Card::Plus(i) => i32::from(i),
                Card::TimesTwo => score.numbers,
                _ => 0,
            };
            gain * k as i32
        })
        .sum();
    sum as f32 / pool.total() as f32
}

fn certain(v: &StrategyView) -> Option<Action> {
    if v.table.card_in_hand().is_some() {
        return None;
    }
    if !v.rules.may_stay(v.my_line()) {
        return Some(Action::Hit);
    }
    if v.is_alone() {
        let (a, b) = (v.projected_total(v.me), v.projected_total(1 - v.me));
        if a.max(b) >= v.rules.target_score() && a != b {
            return Some(if a > b { Action::Stay } else { Action::Hit });
        }
    }
    None
}

pub(crate) fn policy(v: &StrategyView) -> Action {
    static MODEL: OnceLock<Network> = OnceLock::new();
    if let Some(action) = certain(v) {
        return action;
    }
    let network = MODEL.get_or_init(|| {
        Network::parse(include_bytes!("grandmaster-v1.json"), "flip7-standard-2-v1")
    });
    choices(v)[usize::from(network.score(&features(v)) <= 0.)]
}
