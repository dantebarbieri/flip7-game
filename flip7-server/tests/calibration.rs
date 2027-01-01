//! The committed ratings belong to these bots and these rules. If a test here
//! fails after a change, rate the bots again: see docs/calibration.md.

use flip7_core::RULES_REV;
use flip7_core::skill::skill_records;
use flip7_server::accounts::RATED_POOL;
use flip7_server::store::engine_build;
use game_ratings::calibrate::{CalibrationFile, import_json};
use serde_json::Value;

const CALIBRATION: &str = include_str!("../../calibration.json");
const BOTS: &str = include_str!("../../bots.json");

fn committed() -> CalibrationFile {
    import_json(CALIBRATION, &engine_build(), &RULES_REV.to_string())
        .expect("calibration.json is out of date or not good enough")
}

#[test]
fn the_ratings_are_for_this_build_and_these_rules() {
    let file = committed();
    assert_eq!(file.pool, RATED_POOL);
    assert_eq!(file.spec.parameters[file.spec.anchor].id, "Banker");
}

#[test]
fn ratings_for_another_build_or_other_rules_are_refused() {
    let rules = RULES_REV.to_string();
    assert!(import_json(CALIBRATION, "flip7-server/other", &rules).is_err());
    let next = (RULES_REV + 1).to_string();
    assert!(import_json(CALIBRATION, &engine_build(), &next).is_err());
}

#[test]
fn accounts_and_labels_use_the_same_ratings() {
    let file = committed();
    let manifest: Value = serde_json::from_str(BOTS).unwrap();
    let bots = manifest["bots"].as_array().unwrap();
    assert_eq!(bots.len(), file.fit.estimates.len() + 1);
    let special = bots
        .iter()
        .find(|b| b["strategy"] == "Grandmaster")
        .unwrap();
    assert!(special.get("ratings").is_none());
    for estimate in &file.fit.estimates {
        let bot = bots
            .iter()
            .find(|b| b["strategy"] == estimate.id.as_str())
            .unwrap_or_else(|| panic!("{} is not in bots.json", estimate.id));
        let rating = &bot["ratings"][RATED_POOL];
        assert!((rating["mu"].as_f64().unwrap() - estimate.latent).abs() < 1e-3);
        assert!((rating["sigma"].as_f64().unwrap() - estimate.fixed_uncertainty).abs() < 1e-3);
        let display = (1500.0 + 40.0 * (estimate.latent - 25.0)).round();
        assert_eq!(rating["display"].as_f64().unwrap(), display);
        let shown = skill_records().iter().find(|r| r.name == estimate.id);
        assert_eq!(shown.unwrap().rating, Some(display as i32));
    }
    for record in skill_records().iter().filter(|r| r.rating.is_none()) {
        assert!(file.excluded_strategies.contains(&record.name));
    }
}
