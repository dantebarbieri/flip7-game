# How the bots are rated

`flip7-calibrate` plays the bots against each other and fits a rating for each.
One run writes three files, which always belong together:

| File | For |
|---|---|
| `calibration.json` | `accounts-admin calibration import`: the ratings and the evidence for them |
| `bots.json` | `accounts-admin bots sync`: the nine rated accounts plus Grandmaster, a two-player Standard specialist without a mixed-table rating |
| `flip7-core/src/skill.json` | the ratings and labels in the app |

```bash
cargo run --release -p flip7-server --bin flip7-calibrate -- --report report.md
cargo run --release -p flip7-server --bin flip7-calibrate -- --check   # do the bots still play as they did?
```

## Results

Standard rules, tables of two, three and four, Weng-Lin ratings. The Banker is
fixed at 1500, where a new player also starts. Games with bots are never rated for
people, so a bot’s rating is only a yardstick.

| Bot | Label | Rating | Seeds differ by | Wins against a Banker, two players |
|---|---|---:|---:|---:|
| Accountant | Hard | 1555 | 5.6 | 54.3% |
| Strategist | Hard | 1531 | 11.5 | 59.1% |
| Racer | Medium | 1508 | 9.2 | 54.6% |
| Banker | Medium | 1500 | – | – |
| Bully | Medium | 1475 | 11.6 | 47.7% |
| Three Card | Easy | 1427 | 13.6 | 40.6% |
| Worrier | Easy | 1388 | 6.7 | 33.6% |
| Daredevil | Beginner | 1045 | 15.1 | 12.7% |
| Random | Beginner | 989 | 6.9 | 4.0% |

The last column comes from 20,000 games per bot, which leaves a margin of about
0.7 points either way.

**The stronger bots are close.** Luck decides much of a game: even the
Strategist loses four games in ten to a Banker. Differences of 10 or 20 points
mean little, and the ratings are approximate.

**The Accountant is rated above the Strategist, though the Strategist wins more
games.** A rating counts every place at the table. The Accountant collects the
most points per game and so places well even when it does not win. The Strategist and the Racer play
for the win and take risks when they are behind, which costs them places.

### Labels

| Label | Rating | What it feels like |
|---|---|---|
| Beginner | below 1200, or too weak to rate | Beats a Banker in 4 to 13 games of 100 |
| Easy | from 1200 | 34 to 41 of 100 |
| Medium | from 1450 | 48 to 55 of 100 |
| Hard | from 1520 | 54 to 59 of 100 |
| Expert | from 1650 | No bot is this good |

Each limit sits in a gap between two bots. The one between Medium and Hard is
narrow: the Racer is 12 points below and the Strategist 11 above. A bot can cross
it when it is rated again.

### The size of the table matters

The rated games mix sizes in the proportion 4, 3, 4, 2. Rated games come from
matchmaking, which tries for a table of four, then settles for three, and in the
end for two. This is an assumption: once there are real games to count, the mix
should follow them.

Fitted at one size each, with the Banker always at 1500:

| Bot | 2 | 3 | 4 | 6 | 8 |
|---|---:|---:|---:|---:|---:|
| Accountant | 1548 | 1561 | 1545 | 1569 | 1566 |
| Strategist | 1593 | 1561 | 1516 | 1488 | 1466 |
| Racer | 1556 | 1533 | 1501 | 1475 | 1435 |
| Bully | 1480 | 1479 | 1475 | 1484 | 1479 |
| Three Card | 1401 | 1430 | 1432 | 1459 | 1457 |
| Worrier | 1339 | 1379 | 1389 | 1417 | 1428 |
| Daredevil | 943 | 1045 | 1048 | 1098 | 1114 |
| Random | 841 | 976 | 1005 | 1046 | 1069 |

The bots that play for the win lose ground at larger tables, where being second
or third also counts and there are more places to lose. With two players the
Strategist is clearly the best.

## Method

1. **Screen.** 8,000 games between all nine bots. A bot that wins less than 1%
   would be left out of the ratings, and get no account. Random won 3.9%, because
   tables are small and it sometimes meets itself, so all nine are rated.
2. **Five fits**, one per seed (1 to 5). The number of games doubles until the
   five agree within 25 points for every bot. That took 64,000 games per seed.
3. **One fit** over all 320,000 games. Every pair at a table counts as a result,
   with half a point each for a shared place.
4. **Checks**, all stored in `calibration.json`:
   - 4,000 games from another seed (1000). For every bot, the share of pairs it
     won is within 0.02 of the forecast. Log-loss is 0.5591, against 0.6931 if
     all bots were equal.
   - The Accountant as if it were a new player, rated game by game with the
     update used for people: 1581 ± 38 after 400 games, fitted 1555.
   - Made-up results from the fitted ratings give the ratings back within 1.52
     standard errors.
   - 500 fixed games and their fit, hashed. `--check` plays them again.

The same command gives the same files, on any number of threads.

## When to do it again

After any change to the rules (`RULES_REV`), the server's version, or how a bot
plays. Two checks stop a forgotten one:

- `flip7-server/tests/calibration.rs` fails when the ratings are for another
  build or rules version, or when the three files disagree.
- CI runs `--check`, which fails when a bot plays the fixed games differently.

The build name is the crate's version (`flip7-server/0.1.0`). Do not set
`ENGINE_BUILD` for the image, or the accounts service will refuse the ratings.

The committed run took 12 minutes on six threads.

## Putting them into service

With `ACCOUNTS_ENGINE_BUILD_FLIP7=flip7-server/0.1.0` and
`ACCOUNTS_RULES_VERSION_FLIP7=1` set for the accounts service:

```bash
accounts-admin bots sync --manifest bots.json
accounts-admin calibration import calibration.json
```
