//! Rates the bots for the `flip7:ffa` pool. See docs/calibration.md.
//!
//! Plays seeded games between all bots at tables of two, three and four, fits
//! Weng-Lin ratings with the shared `game_ratings::calibrate` code (the Banker
//! is pinned at 1500) and writes three files from one run: `calibration.json`
//! for `accounts-admin calibration import`, `bots.json` for `accounts-admin
//! bots sync`, and `flip7-core/src/skill.json` for the labels in the app.
//!
//! 1. Screen: bots that win less than 1% of their games are left out.
//! 2. One fit per seed, with twice the games until all five agree within 25
//!    points.
//! 3. One fit over all games, checked against games from another seed, the
//!    live rating update, made-up results and a repeated run.
//! 4. Every bot heads up against the Banker.
//!
//! The same arguments give the same files, whatever the number of threads.

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use clap::Parser;
use flip7_core::simulator::DEFAULT_MAX_ROUNDS;
use flip7_core::skill::{HeadsUp, SkillRecord};
use flip7_core::{StandardRules, Strategy, all_strategies, play_game};
use flip7_server::accounts::{RATED_POOL, places};
use flip7_server::store::engine_build;
use game_ratings::calibrate::{
    Acceptance, CalibrationFile, Fit, FitSpec, HeldOutCell, Model, Observation, Parameter,
    ParameterKind, Probe, Recovery, SeedSpread, SeededLineups, StrategyWinRate, duel, fit,
    held_out_log_loss, import_json, predicted_score,
};
use game_ratings::{ALGORITHM_VERSION, RankedPlayer, WengLinRating, update_weng_lin};
use serde::Serialize;
use sha2::{Digest, Sha256};

/// Pinned at 1500, where a new player starts too.
const ANCHOR: &str = "Banker";
/// Seats at table `i`, repeating. Rated games come from matchmaking, which
/// forms four, then settles for three and in the end for two.
const TABLES: [usize; 4] = [4, 3, 4, 2];
const MODEL: Model = Model::WengLin;
const LEAST_WINS: f64 = 0.01;
const MAX_SPREAD: f64 = 25.0;
const SEEDS: [u64; 5] = [1, 2, 3, 4, 5];
const SCREEN_SEED: u64 = 999;
const HELD_OUT_SEED: u64 = 1000;
const GOLDEN_SEED: u64 = 4242;
const GOLDEN_GAMES: usize = 500;
const PROBE_SEED: u64 = 927;
const PROBE_GAMES: usize = 400;
const RECOVERY_SEED: u64 = 31;
const HEADS_UP_SEED: u64 = 77;
const SIZES_SEED: u64 = 555;

#[derive(Parser)]
#[command(about = "Rate the Flip 7 bots for the flip7:ffa pool")]
struct Args {
    /// The repository.
    #[arg(long, default_value = ".")]
    root: PathBuf,
    /// Also write the tables for docs/calibration.md here.
    #[arg(long)]
    report: Option<PathBuf>,
    /// Games per seed to begin with.
    #[arg(long, default_value_t = 4000)]
    games_per_seed: usize,
    #[arg(long, default_value_t = 4000)]
    held_out_games: usize,
    #[arg(long, default_value_t = 8000)]
    screen_games: usize,
    /// Games of each bot against the Banker.
    #[arg(long, default_value_t = 20_000)]
    heads_up_games: usize,
    #[arg(long, default_value_t = 6)]
    threads: usize,
    /// Only replay the fixed games and see whether the bots still play as they
    /// did when they were rated.
    #[arg(long)]
    check: bool,
}

/// One finished game: bot and place, from 1, per seat.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct Outcome {
    lineup: Vec<usize>,
    places: Vec<u16>,
}

impl Outcome {
    /// Ordered pairs of different seats: bot, bot, and the first one's score.
    fn pairs(&self) -> impl Iterator<Item = (usize, usize, f64)> + '_ {
        let seats = 0..self.lineup.len();
        seats.clone().flat_map(move |i| {
            seats.clone().filter(move |&j| j != i).map(move |j| {
                let score = match self.places[i].cmp(&self.places[j]) {
                    std::cmp::Ordering::Less => 1.0,
                    std::cmp::Ordering::Equal => 0.5,
                    std::cmp::Ordering::Greater => 0.0,
                };
                (self.lineup[i], self.lineup[j], score)
            })
        })
    }

    /// What `seat` gets of the win. A shared first place is a shared win.
    fn win(&self, seat: usize) -> f64 {
        if self.places[seat] != 1 {
            return 0.0;
        }
        1.0 / self.places.iter().filter(|&&p| p == 1).count() as f64
    }
}

struct Arena {
    bots: Vec<Box<dyn Strategy>>,
    threads: usize,
}

type Plan = Vec<(Vec<usize>, u64)>;

impl Arena {
    fn play_one(&self, lineup: &[usize], seed: u64) -> Outcome {
        let seated: Vec<&dyn Strategy> = lineup.iter().map(|&bot| &*self.bots[bot]).collect();
        let game = play_game(
            Arc::new(StandardRules),
            &seated,
            seed,
            DEFAULT_MAX_ROUNDS,
            false,
        )
        .expect("bots play by the rules");
        assert!(!game.truncated, "a game without end");
        Outcome {
            lineup: lineup.to_vec(),
            places: places(&game.final_scores, &[]),
        }
    }

    /// Games come back in the order of the plan.
    fn play(&self, plan: &Plan) -> Vec<Outcome> {
        let part = plan.len().div_ceil(self.threads.max(1) * 8).max(1);
        let parts: Vec<_> = plan.chunks(part).collect();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let mut done: Vec<(usize, Vec<Outcome>)> = std::thread::scope(|scope| {
            let workers: Vec<_> = (0..self.threads.max(1))
                .map(|_| {
                    scope.spawn(|| {
                        let mut mine = Vec::new();
                        loop {
                            let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                            let Some(games) = parts.get(i) else {
                                return mine;
                            };
                            let outcomes = games.iter().map(|(l, s)| self.play_one(l, *s));
                            mine.push((i, outcomes.collect()));
                        }
                    })
                })
                .collect();
            workers
                .into_iter()
                .flat_map(|w| w.join().expect("worker finishes"))
                .collect()
        });
        done.sort_by_key(|(i, _)| *i);
        done.into_iter().flat_map(|(_, games)| games).collect()
    }
}

/// Random tables of the bots in `pool`, which may meet themselves.
fn tables(pool: &[usize], seed: u64, games: usize, seats: &[usize]) -> Plan {
    let mut rng = SeededLineups::new(seed);
    (0..games)
        .map(|i| {
            let lineup = rng
                .lineup(pool.len(), seats[i % seats.len()], i)
                .expect("a table of 2 to 8");
            (
                lineup.into_iter().map(|j| pool[j]).collect(),
                rng.next_u64(),
            )
        })
        .collect()
}

/// Ordered pairs as the fit wants them, equal ones added up. Two of the same
/// bot say nothing. `param` is the place of each bot in the fit.
fn observations(outcomes: &[Outcome], param: &[Option<usize>]) -> Vec<Observation> {
    let mut sums: BTreeMap<(usize, usize, u8), u64> = BTreeMap::new();
    for (a, b, score) in outcomes.iter().flat_map(Outcome::pairs) {
        if let (Some(a), Some(b)) = (param[a], param[b])
            && a != b
        {
            *sums.entry((a, b, (2.0 * score) as u8)).or_default() += 1;
        }
    }
    sums.into_iter()
        .map(|((a, b, halves), count)| Observation {
            weight: count as f64,
            ..duel(a, b, f64::from(halves) / 2.0)
        })
        .collect()
}

fn display(latent: f64) -> f64 {
    1500.0 + (latent - MODEL.prior()) * MODEL.display_scale()
}

fn spread(estimates: &[f64]) -> f64 {
    let most = estimates.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let least = estimates.iter().copied().fold(f64::INFINITY, f64::min);
    (most - least) * MODEL.display_scale()
}

/// Hash of a fixed set of games and their fit. The estimates are rounded, as
/// logarithms differ in the last digit from one system to another.
fn golden(arena: &Arena, pool: &[usize], spec: &FitSpec, param: &[Option<usize>]) -> String {
    let outcomes = arena.play(&tables(pool, GOLDEN_SEED, GOLDEN_GAMES, &TABLES));
    let fitted = fit(spec, &observations(&outcomes, param)).expect("the fixed games fit");
    let estimates: Vec<String> = fitted
        .estimates
        .iter()
        .map(|e| format!("{} {:.4}", e.id, e.latent))
        .collect();
    let bytes = serde_json::to_vec(&(&outcomes, &estimates)).expect("serializes");
    Sha256::digest(&bytes)
        .iter()
        .fold(String::new(), |mut hex, b| {
            let _ = write!(hex, "{b:02x}");
            hex
        })
}

/// How well the fit foretells each bot's results in games it has not seen.
fn held_out_cells(
    spec: &FitSpec,
    fitted: &Fit,
    games: &[Outcome],
    param: &[Option<usize>],
) -> Result<Vec<HeldOutCell>, Box<dyn Error>> {
    let mut cells = Vec::new();
    for (p, parameter) in spec.parameters.iter().enumerate() {
        let (mut count, mut pairs, mut observed, mut predicted) = (0, 0_u64, 0.0, 0.0);
        for game in games {
            let before = pairs;
            for (a, b, score) in game.pairs() {
                let (Some(a), Some(b)) = (param[a], param[b]) else {
                    continue;
                };
                if a == p && b != p {
                    pairs += 1;
                    observed += score;
                    predicted += predicted_score(spec, fitted, &duel(a, b, 1.0))?;
                }
            }
            count += u64::from(pairs > before);
        }
        cells.push(HeldOutCell {
            id: parameter.id.clone(),
            games: count,
            observed: observed / pairs as f64,
            predicted: predicted / pairs as f64,
        });
    }
    Ok(cells)
}

/// Rate the best bot as if it were a new player, one game after another, with
/// the update that is used for people.
fn probe(
    arena: &Arena,
    included: &[usize],
    spec: &FitSpec,
    fitted: &Fit,
) -> Result<Probe, Box<dyn Error>> {
    let best = (0..included.len())
        .filter(|&p| p != spec.anchor)
        .max_by(|&a, &b| {
            let latent = |p: usize| fitted.estimates[p].latent;
            latent(a).total_cmp(&latent(b))
        })
        .expect("more than one bot");
    let mut rng = SeededLineups::new(PROBE_SEED);
    let mut rating = WengLinRating::default();
    for i in 0..PROBE_GAMES {
        let seats = TABLES[i % TABLES.len()];
        let mut lineup = rng.lineup(included.len(), seats, 0)?;
        let seat = i % seats;
        lineup[seat] = best;
        let bots: Vec<usize> = lineup.iter().map(|&p| included[p]).collect();
        let outcome = arena.play_one(&bots, rng.next_u64());
        let players: Vec<RankedPlayer> = lineup
            .iter()
            .zip(&outcome.places)
            .enumerate()
            .map(|(at, (&p, &place))| RankedPlayer {
                rating: if at == seat {
                    rating
                } else {
                    WengLinRating {
                        mu: fitted.estimates[p].latent,
                        sigma: fitted.estimates[p].fixed_uncertainty,
                        games: 0,
                        last_rated_at: None,
                    }
                },
                place: usize::from(place),
                fixed: at != seat,
            })
            .collect();
        rating = update_weng_lin(&players, i as i64)?[seat];
    }
    Ok(Probe {
        parameter_id: spec.parameters[best].id.clone(),
        games: PROBE_GAMES as u64,
        final_display: display(rating.mu),
        fitted_display: display(fitted.estimates[best].latent),
        final_rd: rating.sigma * MODEL.display_scale(),
    })
}

/// Make up results from the fitted ratings and see whether they come back.
fn recovery(spec: &FitSpec, fitted: &Fit, games: u64) -> Result<Vec<Recovery>, Box<dyn Error>> {
    let mut rng = SeededLineups::new(RECOVERY_SEED);
    let mut results = Vec::new();
    for i in 0..games as usize {
        let lineup = rng.lineup(spec.parameters.len(), TABLES[i % TABLES.len()], 0)?;
        for (seat, &a) in lineup.iter().enumerate() {
            for &b in &lineup[seat + 1..] {
                if a == b {
                    continue;
                }
                let chance = (rng.next_u64() >> 11) as f64 / (1_u64 << 53) as f64;
                let won = chance < predicted_score(spec, fitted, &duel(a, b, 1.0))?;
                results.push(duel(a, b, f64::from(u8::from(won))));
                results.push(duel(b, a, f64::from(u8::from(!won))));
            }
        }
    }
    let recovered = fit(spec, &results)?;
    Ok(recovered
        .estimates
        .iter()
        .zip(&fitted.estimates)
        .map(|(found, truth)| Recovery {
            parameter_id: found.id.clone(),
            truth: truth.latent,
            fitted: found.latent,
            standard_error: found.standard_error,
        })
        .collect())
}

/// Keep the two-player-only account outside the mixed-size fit.
fn manifest(bots: &[Box<dyn Strategy>], file: &CalibrationFile) -> String {
    let mut lines: Vec<String> = bots
        .iter()
        .filter_map(|bot| {
            let e = file.fit.estimates.iter().find(|e| e.id == bot.name())?;
            let text = |s: &str| serde_json::to_string(s).expect("serializes");
            Some(format!(
                "    {{ \"strategy\": {}, \"version\": \"1\", \"name\": {}, \"description\": {}, \"ratings\": {{ \"{RATED_POOL}\": {{ \"mu\": {:.4}, \"sigma\": {:.4}, \"display\": {:.0}, \"rd\": {:.0} }} }} }}",
                text(bot.name()),
                text(&format!("{}-F7", bot.name().replace(' ', ""))),
                text(&bot.describe().summary),
                e.latent,
                e.fixed_uncertainty,
                display(e.latent),
                e.fixed_uncertainty * MODEL.display_scale(),
            ))
        })
        .collect();
    let summary = flip7_core::strategies::Grandmaster.describe().summary;
    lines.push(format!(
        "    {{ \"strategy\": \"Grandmaster\", \"version\": \"1\", \"name\": \"Grandmaster-F7\", \"description\": {} }}",
        serde_json::to_string(&summary).expect("serializes")
    ));
    format!(
        "{{\n  \"game\": \"flip7\",\n  \"bots\": [\n{}\n  ]\n}}\n",
        lines.join(",\n")
    )
}

fn check(arena: &Arena, names: &[String], path: &Path) -> Result<(), Box<dyn Error>> {
    let json = std::fs::read_to_string(path)?;
    let rules = flip7_core::RULES_REV.to_string();
    let file = import_json(&json, &engine_build(), &rules)?;
    if manifest(&arena.bots, &file) != std::fs::read_to_string(path.with_file_name("bots.json"))? {
        return Err("bots.json does not match the calibrated pool and special accounts".into());
    }
    let bot = |id: &str| names.iter().position(|n| n == id).ok_or("an unknown bot");
    let included: Vec<usize> = file
        .spec
        .parameters
        .iter()
        .map(|p| bot(&p.id))
        .collect::<Result<_, _>>()?;
    let mut param = vec![None; names.len()];
    for (p, &bot) in included.iter().enumerate() {
        param[bot] = Some(p);
    }
    if golden(arena, &included, &file.spec, &param) != file.acceptance.golden_sha256 {
        return Err("the bots play differently since they were rated: calibrate them again".into());
    }
    println!("The bots play as they did when they were rated.");
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let args = Args::parse();
    let arena = Arena {
        bots: all_strategies(),
        threads: args.threads,
    };
    let names: Vec<String> = arena.bots.iter().map(|b| b.name().to_string()).collect();
    let calibration = args.root.join("calibration.json");
    if args.check {
        return check(&arena, &names, &calibration);
    }

    let all: Vec<usize> = (0..names.len()).collect();
    let screen = arena.play(&tables(&all, SCREEN_SEED, args.screen_games, &TABLES));
    let mut seats = vec![0_u64; names.len()];
    let mut wins = vec![0.0; names.len()];
    for game in &screen {
        for (seat, &bot) in game.lineup.iter().enumerate() {
            seats[bot] += 1;
            wins[bot] += game.win(seat);
        }
    }
    let enough = |bot: &usize| wins[*bot] / seats[*bot] as f64 >= LEAST_WINS;
    let (included, excluded): (Vec<usize>, Vec<usize>) = all.iter().partition(|b| enough(b));
    for &bot in &all {
        let share = 100.0 * wins[bot] / seats[bot] as f64;
        eprintln!("screen: {:12} wins {share:.2}%", names[bot]);
    }
    let mut param = vec![None; names.len()];
    for (p, &bot) in included.iter().enumerate() {
        param[bot] = Some(p);
    }
    let anchor = included
        .iter()
        .position(|&bot| names[bot] == ANCHOR)
        .ok_or("the anchor was left out")?;
    let spec = FitSpec {
        model: MODEL,
        anchor,
        parameters: included
            .iter()
            .map(|&bot| Parameter {
                id: names[bot].clone(),
                kind: ParameterKind::Bot,
            })
            .collect(),
    };

    let mut games_per_seed = args.games_per_seed;
    let (per_seed, fits) = loop {
        let mut runs = Vec::new();
        let mut fits: Vec<Fit> = Vec::new();
        for seed in SEEDS {
            let outcomes = arena.play(&tables(&included, seed, games_per_seed, &TABLES));
            fits.push(fit(&spec, &observations(&outcomes, &param))?);
            runs.push(outcomes);
        }
        let widest = (0..included.len())
            .map(|p| {
                spread(
                    &fits
                        .iter()
                        .map(|f| f.estimates[p].latent)
                        .collect::<Vec<_>>(),
                )
            })
            .fold(0.0, f64::max);
        eprintln!("{games_per_seed} games per seed: seeds differ by up to {widest:.1} points");
        if widest <= MAX_SPREAD {
            break (runs, fits);
        }
        games_per_seed *= 2;
    };
    let seed_spreads: Vec<SeedSpread> = included
        .iter()
        .enumerate()
        .map(|(p, &bot)| SeedSpread {
            parameter_id: names[bot].clone(),
            estimates: fits.iter().map(|f| f.estimates[p].latent).collect(),
        })
        .collect();

    let games: Vec<Outcome> = per_seed.into_iter().flatten().collect();
    let fitted = fit(&spec, &observations(&games, &param))?;
    let held = arena.play(&tables(
        &included,
        HELD_OUT_SEED,
        args.held_out_games,
        &TABLES,
    ));
    let (held_out_log_loss, equal_strength_log_loss) =
        held_out_log_loss(&spec, &fitted, &observations(&held, &param))?;
    let acceptance = Acceptance {
        held_out_cells: held_out_cells(&spec, &fitted, &held, &param)?,
        held_out_log_loss,
        equal_strength_log_loss,
        probe: probe(&arena, &included, &spec, &fitted)?,
        synthetic_recovery: recovery(&spec, &fitted, games.len() as u64)?,
        golden_games: GOLDEN_GAMES as u64,
        golden_sha256: golden(&arena, &included, &spec, &param),
        repeated_golden_sha256: golden(&arena, &included, &spec, &param),
        seed_spreads,
    };
    let rules_version = flip7_core::RULES_REV.to_string();
    let file = CalibrationFile {
        format_version: 1,
        algo_version: ALGORITHM_VERSION.to_string(),
        pool: RATED_POOL.to_string(),
        engine_build: engine_build(),
        rules_version: rules_version.clone(),
        fitting_games: games.len() as u64,
        held_out_games: held.len() as u64,
        seeds: SEEDS.to_vec(),
        held_out_seed: HELD_OUT_SEED,
        spec,
        fit: fitted,
        excluded_strategies: excluded.iter().map(|&bot| names[bot].clone()).collect(),
        win_rates: included
            .iter()
            .chain(&excluded)
            .map(|&bot| StrategyWinRate {
                parameter_id: names[bot].clone(),
                games: seats[bot],
                wins: wins[bot],
            })
            .collect(),
        acceptance,
    };

    // The same pairs at each size of table, to see how much it matters.
    let mut by_size: Vec<(usize, Fit)> = Vec::new();
    for size in [2, 3, 4, 6, 8] {
        let plan = tables(&included, SIZES_SEED + size as u64, 80_000 / size, &[size]);
        by_size.push((
            size,
            fit(&file.spec, &observations(&arena.play(&plan), &param))?,
        ));
    }

    let banker = names.iter().position(|n| n == ANCHOR).expect("it exists");
    let mut rng = SeededLineups::new(HEADS_UP_SEED);
    let skill: Vec<SkillRecord> = all
        .iter()
        .map(|&bot| {
            let plan: Plan = (0..args.heads_up_games)
                .map(|i| {
                    let lineup = if i % 2 == 0 {
                        vec![bot, banker]
                    } else {
                        vec![banker, bot]
                    };
                    (lineup, rng.next_u64())
                })
                .collect();
            let wins: f64 = arena
                .play(&plan)
                .iter()
                .enumerate()
                .map(|(i, game)| game.win(i % 2))
                .sum();
            SkillRecord {
                name: names[bot].clone(),
                rating: param[bot].map(|p| display(file.fit.estimates[p].latent).round() as i32),
                heads_up: (bot != banker).then_some(HeadsUp {
                    games: args.heads_up_games as u32,
                    wins: wins.round() as u32,
                }),
            }
        })
        .collect();

    let mut report = String::from(
        "| Bot | Rating | ±RD | Seed spread | Wins against the Banker | Screening wins |\n|---|---:|---:|---:|---:|---:|\n",
    );
    for &bot in all.iter().rev() {
        let screened = 100.0 * wins[bot] / seats[bot] as f64;
        let versus = skill[bot].heads_up.as_ref().map_or("–".into(), |h| {
            format!("{:.1}%", 100.0 * f64::from(h.wins) / f64::from(h.games))
        });
        let rated = param[bot].map_or("– | – | –".into(), |p| {
            let e = &file.fit.estimates[p];
            format!(
                "{:.0} | {:.0} | {:.1}",
                display(e.latent),
                e.fixed_uncertainty * MODEL.display_scale(),
                spread(&file.acceptance.seed_spreads[p].estimates)
            )
        });
        writeln!(
            report,
            "| {} | {rated} | {versus} | {screened:.1}% |",
            names[bot]
        )?;
    }
    writeln!(report, "\nFitted at one size of table:\n")?;
    writeln!(
        report,
        "| Bot | 2 | 3 | 4 | 6 | 8 |\n|---|---:|---:|---:|---:|---:|"
    )?;
    for (p, &bot) in included.iter().enumerate().rev() {
        let cells: Vec<String> = by_size
            .iter()
            .map(|(_, f)| format!("{:.0}", display(f.estimates[p].latent)))
            .collect();
        writeln!(report, "| {} | {} |", names[bot], cells.join(" | "))?;
    }
    writeln!(
        report,
        "\n| Unseen games | Observed | Predicted |\n|---|---:|---:|"
    )?;
    for cell in &file.acceptance.held_out_cells {
        writeln!(
            report,
            "| {} ({}) | {:.3} | {:.3} |",
            cell.id, cell.games, cell.observed, cell.predicted
        )?;
    }
    let a = &file.acceptance;
    let worst = a
        .synthetic_recovery
        .iter()
        .filter(|r| r.standard_error > 0.0)
        .map(|r| (r.fitted - r.truth).abs() / r.standard_error)
        .fold(0.0, f64::max);
    writeln!(
        report,
        "\n{} games ({games_per_seed} per seed), {} unseen. Log-loss {:.4}, {:.4} if all were equal. Probe {}: {:.0} ± {:.0}, fitted {:.0}. Recovery within {worst:.2} SE. Golden {}.",
        file.fitting_games,
        file.held_out_games,
        a.held_out_log_loss,
        a.equal_strength_log_loss,
        a.probe.parameter_id,
        a.probe.final_display,
        a.probe.final_rd,
        a.probe.fitted_display,
        &a.golden_sha256[..12],
    )?;
    print!("{report}");
    if let Some(path) = &args.report {
        std::fs::write(path, &report)?;
    }

    let json = serde_json::to_string_pretty(&file)?;
    import_json(&json, &file.engine_build, &rules_version)?;
    std::fs::write(&calibration, format!("{json}\n"))?;
    std::fs::write(args.root.join("bots.json"), manifest(&arena.bots, &file))?;
    std::fs::write(
        args.root.join("flip7-core/src/skill.json"),
        format!("{}\n", serde_json::to_string_pretty(&skill)?),
    )?;
    Ok(())
}
