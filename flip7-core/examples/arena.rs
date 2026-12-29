//! Pit bots against each other on several threads.
//!
//! ```text
//! arena pairs GAMES [NAME...]        every pair, two players
//! arena table GAMES NAME NAME...     one table, 2 to 8 seats
//! arena field GAMES SEATS [NAME...]  every group of SEATS different bots
//! ```
//!
//! `Strategist:800` sets the most playouts per decision, `Banker:25` the points
//! at which it stays.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use flip7_core::strategies::{BankerStrategy, StrategistStrategy};
use flip7_core::{
    AggregateStats, Simulator, StandardRules, Strategy, all_strategies, strategy_by_name,
    wilson_interval,
};

fn bot(name: &str) -> Box<dyn Strategy> {
    if let Some(playouts) = name.strip_prefix("Strategist:") {
        let playouts = playouts.parse().expect("playouts is a number");
        return Box::new(StrategistStrategy { playouts });
    }
    if let Some(points) = name.strip_prefix("Banker:") {
        let points = points.parse().expect("points is a number");
        return Box::new(BankerStrategy { points });
    }
    strategy_by_name(name).unwrap_or_else(|| panic!("no bot called {name}"))
}

const THREADS: usize = 6;

fn play(names: &[String], games: usize, seed: u64) -> AggregateStats {
    let next = AtomicUsize::new(0);
    let mut total = AggregateStats::new(names.len());
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..THREADS)
            .map(|_| {
                scope.spawn(|| {
                    let entrants = names.iter().map(|name| bot(name)).collect();
                    let simulator = Simulator::new(Arc::new(StandardRules), entrants, seed);
                    let mut stats = AggregateStats::new(names.len());
                    loop {
                        let start = next.fetch_add(25, Ordering::Relaxed);
                        if start >= games {
                            return stats;
                        }
                        let batch = simulator
                            .run(start..games.min(start + 25))
                            .expect("games play");
                        stats.merge(&batch);
                    }
                })
            })
            .collect();
        for worker in workers {
            total.merge(&worker.join().expect("worker finishes"));
        }
    });
    total
}

fn percent(wins: usize, games: usize) -> String {
    let (low, high) = wilson_interval(wins, games);
    format!(
        "{:5.1}% [{:.1}, {:.1}]",
        100.0 * wins as f64 / games as f64,
        100.0 * low,
        100.0 * high
    )
}

fn groups(n: usize, size: usize) -> Vec<Vec<usize>> {
    (0..1_usize << n)
        .filter(|set| set.count_ones() as usize == size)
        .map(|set| (0..n).filter(|i| set & 1 << i != 0).collect())
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = args.first().map(String::as_str).unwrap_or("");
    let number = |i: usize| -> usize {
        args.get(i)
            .and_then(|a| a.parse().ok())
            .expect("usage: arena pairs|table|field GAMES ...")
    };
    let games = number(1);
    let (seats, names) = match mode {
        "pairs" => (2, &args[2..]),
        "field" => (number(2), &args[3..]),
        "table" => (args.len() - 2, &args[2..]),
        _ => panic!("usage: arena pairs|table|field GAMES ..."),
    };
    let names: Vec<String> = if names.is_empty() {
        all_strategies()
            .iter()
            .map(|s| s.name().to_string())
            .collect()
    } else {
        names.to_vec()
    };
    let mut overall: BTreeMap<usize, (usize, usize, i64)> = BTreeMap::new();
    let (mut rounds, mut played) = (0, 0);
    for (index, group) in groups(names.len(), seats).into_iter().enumerate() {
        let table: Vec<String> = group.iter().map(|&i| names[i].clone()).collect();
        let stats = play(&table, games, 7_000_000 + (index * games) as u64);
        assert_eq!(stats.truncated, 0, "a game hit the round limit");
        rounds += stats.rounds;
        played += stats.games;
        if mode != "field" {
            let line: Vec<String> = table
                .iter()
                .zip(&stats.wins)
                .map(|(name, &wins)| format!("{name} {}", percent(wins, stats.games)))
                .collect();
            println!(
                "{}  ({:.1} rounds)",
                line.join("  "),
                stats.average_rounds()
            );
        }
        for (slot, &i) in group.iter().enumerate() {
            let entry = overall.entry(i).or_default();
            entry.0 += stats.wins[slot];
            entry.1 += stats.games;
            entry.2 += stats.score_sums[slot];
        }
    }
    println!(
        "\n{played} games, {:.1} rounds each, {seats} seats, even share {:.1}%",
        rounds as f64 / played as f64,
        100.0 / seats as f64
    );
    let mut ranking: Vec<_> = overall.into_iter().collect();
    ranking.sort_by(|a, b| (b.1.0 * a.1.1).cmp(&(a.1.0 * b.1.1)));
    for (i, (wins, games, score)) in ranking {
        println!(
            "{:12} {}  average final score {:.0}",
            names[i],
            percent(wins, games),
            score as f64 / games as f64
        );
    }
}
