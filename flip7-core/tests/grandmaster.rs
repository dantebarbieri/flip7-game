use flip7_core::{
    Flip7Error, InteractiveGame, PlayerAction, ReshuffleRules, StandardRules,
    strategies::Grandmaster,
};
use std::sync::Arc;

#[test]
fn reproduces_the_frozen_policy_decisions() {
    let mut digest = 2166136261u32;
    let mut decisions = 0;
    for seed in 0..512u64 {
        let mut g =
            InteractiveGame::new(Arc::new(StandardRules), vec!["A".into(), "B".into()], seed)
                .unwrap();
        while !g.is_over() {
            let action = if g.action_needed().player().is_some() {
                decisions += 1;
                g.bot_action(&Grandmaster).unwrap()
            } else {
                PlayerAction::ContinueToNextRound
            };
            for b in serde_json::to_vec(&action).unwrap() {
                digest = (digest ^ u32::from(b)).wrapping_mul(16777619);
            }
            g.apply_action(action).unwrap();
        }
    }
    assert_eq!((digest, decisions), (1604986700, 31142));
}

#[test]
fn refuses_untrained_tables() {
    let three = InteractiveGame::new(
        Arc::new(StandardRules),
        vec!["A".into(), "B".into(), "C".into()],
        42u64,
    )
    .unwrap();
    let variant = InteractiveGame::new(
        Arc::new(ReshuffleRules),
        vec!["A".into(), "B".into()],
        42u64,
    )
    .unwrap();
    for g in [three, variant] {
        assert_eq!(g.bot_action(&Grandmaster), Err(Flip7Error::UnsupportedBot));
    }
}
