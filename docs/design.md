# Design

An unofficial fan implementation of Flip 7. The artwork, names of bots and code
are original; the game is by The Op Games.

## Rules as implemented

Source: The Op's rulebook, Ruleset Edition 3.1 (<https://bghub.org/r/flip7.pdf>),
then the FAQ on Dized (<https://rules.dized.com/game/dPDRM857TU-BFRF7LzGE0g/faq>)
where the rulebook is silent. `StandardRules` in `flip7-core/src/rules.rs` holds
the numbers; `flip7-core/src/table.rs` holds the procedure.

| Question | Answer | Source |
|---|---|---|
| Can you stay with no cards? | No. Any card in front of you is enough, even a lone Second Chance. | Rulebook |
| Who is dealt to first? | The player left of the dealer; the dealer is last. | Our reading of "in turn order, including themself" |
| Action card during the deal | Resolved at once. The target may be someone not dealt to yet, who gets no card if that puts them out. Someone given a Flip Three still gets their own card. | Rulebook, Dized |
| Who plays next after a Flip Three? | The player after the one who drew it. | Dized |
| Freeze or Flip Three inside a Flip Three | Set aside, then played in the order drawn by the player who drew them. Discarded if that player busts or anyone gets a Flip 7. | Rulebook, Dized; the order is ours |
| They froze themselves first | Their other set-aside cards still count: the rule only cancels them on a bust. | Our reading |
| Nobody left to target | The card is discarded. | Our reading |
| Surplus Second Chance | Given at once, even in the middle of a Flip Three. | Our reading of "they then choose" |
| Using a Second Chance | Automatic. It and the duplicate go to the discards. | Rulebook |
| Flip 7 | Ends the round for all. Everyone who has not busted scores. | Rulebook |
| Deck runs out | Only the discards are shuffled, and only when a card is needed. Cards in front of players stay, busted or not. | Rulebook |
| Tie for first at 200 or more | Everyone plays another round, repeated until one player leads. | Dized |
| Players | 2 to 8. The box says 3 or more, with a second deck above 18. | See below |

**Reshuffle** (`ReshuffleRules`) changes one thing: before every round all 94
cards are shuffled together. It is a house rule, not a published one, and is
chosen for a game on one device or by the host of a table. Rated games and
matchmaking always use the standard rules, and so does the calibration.

Sources disagree on two points. The rulebook just says the most points win,
without mentioning ties; we follow Dized. One scorekeeping site says cards set
aside in a Flip Three are still played after a bust; the rulebook says they are
not.

Two players works: every rule still has a meaning and games last about as long.
Eight is a limit of the screen and of the shared rating system. The engine relies
on the deck never running dry, which holds up to eleven players: at most 7
numbers each plus 15 other cards is fewer than 94.

A choice with one legal answer is made automatically, so nobody is asked to
"choose" themselves.

## Engine

`Table` is a state machine that runs until someone has to decide something.
Unfinished work is an explicit stack of frames (the deal, a Flip Three with its
remaining count and set-aside cards, a queue of set-aside cards), so play can
stop, be saved, and resume at any decision. Targets are chosen when a card is
played, never earlier, so a target cannot go stale.

`PublicTable` is what everyone can see. The deck order and seed are private
fields of `Table`. Strategies receive only `PublicTable`; clients receive
`GameView`, which leaves out the make-up of the deck unless the odds helper is
on. Tests play pairs of games that differ only in the undealt cards and check
that every view and every bot answer is identical.

Each shuffle and each bot decision has its own generator derived from the seed.
A game is therefore reproduced by its seed and action log without running any
bot. `RULES_REV` must change whenever an old log would replay differently.

**"What if I had kept going?"** (`table/what_if.rs`) hits for someone who stayed,
alone at the table with the cards that were left when the round ended, until they
bust, flip 7 or have to freeze themselves. If others drew after they stayed, those
cards are gone, and the app says so. Under the standard rules the next round is
dealt from the same cards, so between rounds the answer shows only what that deal
turns over before anyone decides anything: one card for each player, up to the
first Freeze or Flip Three, whose holder then picks a target, and never past the
end of the deck. The rest waits for the end of the game. With Reshuffle the whole
answer comes after every round. There is none after a Flip 7, nor for
anyone who was frozen or busted. Views leave out the odds in it wherever the table
does not show odds. It moves no cards and is not in the state hash.

Every simulation, game and bot playout goes through the same `Table`.

Events carry the engine's score for the line they change, so the screen never
adds anything up and never shows cards and a score that disagree. Tests rebuild
every line from the events and score it again.

`ViewOptions::odds` is a convenience, not a secret: it adds the bust odds and the
make-up of the deck. Without it a view gives the discards as a number of cards
only, because their make-up plus the lines would give the same answer. Rated
rooms will leave it off.

## App

`flip7-wasm` wraps the engine in functions that take and return JSON. The page
holds one engine for play and replays; the simulator starts up to four workers,
each with its own.

- **Saves** hold the seed, the names and the action log (`SavedGame`), plus who is
  a bot. They replay without asking a bot, so changing a bot never breaks one. An
  import is replayed at once and refused if any action is illegal. It warns if
  `RULES_REV` differs or if the state hash does not come out the same. A save
  gives away the deck: fine on one's own device, never for a live online game.
- **Simulated games** are not stored. `/replay?bots=...&seed=...&game=...`
  plays one again from its number.
- **Skipping** runs bot turns in slices of 30 ms up to the next person's decision
  or the end of the round, and shows only the outcome.
- **Rules page** hands are real games on stacked decks (`lessons.ts`). Tests play
  every branch.

The Strategist in WebAssembly on an M5 Max, per decision (`pnpm e2e` measures it):

| | 4 players | 8 players |
|---|---|---|
| Chromium, page | 1.0 ms, worst 23 ms | 2.2 ms, worst 23 ms |
| Chromium, worker | 0.9 ms, worst 9 ms | 2.0 ms, worst 19 ms |
| WebKit, page and worker | 0.7 ms, worst 12 ms | 1.4 ms, worst 14 ms |

Fast enough to run on the page at full strength. No phone has been measured.

## Decision review

The replay page runs `review.rs` in a worker on demand. The driver reconstructs
the table before each choice. Only `StrategyView`, the action and its index go
to the evaluator. Each legal move gets the same 128 imagined deals. Strategist's
quick policy finishes the round and `RaceModel` values the resulting totals.
The best alternative must differ from the played move by more than 2.5 paired
standard errors plus 0.25 percentage points to call it clear. Separately, the
luck comparison sums exact immediate bust probabilities on voluntary hits and
counts actual busts on those hits. It omits deals and forced draws.

For two-player Standard games, review also asks the frozen Grandmaster policy
for its action from the same public view. Each seat's agreement counts exact
matches (including target seat) across non-forced decisions, even close calls.
This comparison stays in the browser and has no role in grading or Elo.

The review groups decisions by their pre-play margin in estimated win
probability. Small or uncertain margins are Close. A clear lead earns Best,
or Great from two percentage points when Banker or Accountant would have
chosen differently. Brilliant also requires a lead of five
points or more and a move that both Banker and Accountant would miss using
the same public information. Clear shortfalls earn Inaccuracy, Mistake from
two points, or Blunder from five. These labels describe the simulations;
they do not measure how difficult a choice was for a person. Selecting a
category limits the replay arrows to that seat's matching decisions. A jump
goes to the position immediately before the action.

Run `cargo run --release -p flip7-core --example review_calibration` to reproduce
the fits in `review.rs`: 270 two-seat, 135 four-seat and 77 seven-seat standard
games with rotating lineups. For each bot and size, fit a normal distribution to
the log of 0.0001 plus mean positive regret (best win probability minus played).
Each fit has 42–60 eligible seat games. Record three counts: never stayed,
stayed at least once at 10 points or less, or only stayed above 10. This helps
separate the Daredevil from cautious players with similar average losses.
Weight the published bot Elo values by the loss density times the frequency of
that style (add one to each count), with equal prior weights. Report the
weighted mean plus or minus one weighted standard deviation, at least 100 Elo
each way, rounded to tens. This describes overlap among the reference bots;
it has no guaranteed coverage for people. Adjacent sizes and Reshuffle borrow
these fits. A single statistic can confuse different styles, especially at
large tables. Skip estimates on scripted games, outliers with little support,
or fewer than 12 choices, five clear comparisons or a span of four rounds.
Append `-- --validate` to run a separate set of seeds and see mean estimates
and sample sizes by bot.

Only an account's own private review can send a summary to its history, keyed
by the server's local reference and seat. The private replay response carries
the caller's seat in a header so the bytes stay identical. Local submissions
retain the last 50 mappings in this browser. Shared replays have no owner in
the review UI. Seat changes suppress estimates; old logs cannot distinguish
timeouts from voluntary answers. No review changes an official rating.

## Bots

| Bot | Idea |
|---|---|
| Random | Coin flips |
| Daredevil | Never stays |
| Worrier | Stays once the exact bust chance passes 12% |
| Three Card | Stops at three number cards |
| Bully | Stops at 20, chases and targets the leader |
| Banker | Stops at 30 points |
| Accountant | Best average round score, two cards ahead, exact deck |
| Racer | Same look-ahead, but maximizes the chance of winning the race to 200 |
| Strategist | Plays the round out up to 200 times per choice with the unseen cards shuffled, and scores the results by the chance of winning |
| Grandmaster | Frozen neural policy trained on paired rollouts for two-player Standard games. Uses visible scores and cards. |

Grandmaster won 20,260 of 40,000 games against Strategist on 20,000 seat-swapped seeds starting at 10,000,000. It has a separate account and no mixed-table rating. The original nine strategies and their calibration order are unchanged.

A tenth bot that hit up to a fixed 27% bust chance was dropped: it chose the same
targets as the Accountant every time, hit or stayed differently on 8% of turns,
and won equally often.

The chance of winning comes from `race.rs`: an exact calculation of the race to
200, assuming later rounds score like rounds between Accountants.

### Results

[Ratings and labels](calibration.md) come from a separate run. Brackets here are 95% Wilson intervals. Seats rotate.

Every group of four from the nine bots, 500 games per group, 63,000 games:

| Bot | Wins (even share 25%) | Average final score |
|---|---|---|
| Strategist | 43.8% [43.2, 44.4] | 167 |
| Racer | 40.0% [39.4, 40.6] | 164 |
| Accountant | 38.3% [37.8, 38.9] | 181 |
| Banker | 33.8% [33.2, 34.3] | 173 |
| Bully | 27.3% [26.8, 27.9] | 168 |
| Three Card | 18.3% [17.9, 18.8] | 163 |
| Worrier | 15.2% [14.7, 15.6] | 159 |
| Daredevil | 7.7% [7.4, 8.0] | 89 |
| Random | 0.5% [0.5, 0.6] | 103 |

The top four at one table, 8,000 games: Strategist 33.6% [32.5, 34.6], Racer
25.8% [24.8, 26.7], Accountant 21.6% [20.7, 22.5], Banker 19.1% [18.2, 20.0].

Heads up, 2,000 games per pair, the Strategist beats the Racer 52.8% [50.6,
54.9], the Accountant 53.4% [51.2, 55.6], the Banker 56.9% [54.7, 59.1] and the
Daredevil 90.5% [89.1, 91.7].

Luck dominates. Counting every card is worth a few percentage points over
stopping at 30, and someone who never stays still beats the best bot about once
in ten games. The clearest skill is playing the scoreboard: the Racer scores
fewer points than the Accountant and wins more. More playouts add little: in
6,000 games, 200, 600 and 1,500 per choice won 25.8%, 25.9% and 26.6%, with
overlapping intervals.

```bash
cargo run --release --example arena field 500 4
cargo run --release --example arena pairs 2000
cargo run --release --example arena table 8000 Strategist Racer Accountant Banker
cargo run --release --example agreement   # how often two bots decide differently
cargo run --release --example timing      # time per decision
```

## Look

- **Numbers** each have a thing with the number built in: an eclipse for 0, one
  candle, a pair of cherries, up to a clock for 12. Each has its own color.
- **Three outlines** tell the kinds apart without color: rounded numbers,
  notched ticket modifiers, cut-corner actions.
- **Small cards are redrawn**, not shrunk. At 24 px the number fills the card.
- **Seven slots** in every line show how far away a Flip 7 is.
- **Suspense** depends on how many numbers the player holds, which everyone can
  see. It must not depend on the odds, or it would leak the helper’s answer. A
  calm draw takes 0.8 s, the tensest safe one 1.6 s and the worst bust 2.6 s.
- **Reduced motion** drops the face-down pause and all movement, and keeps the
  words, marks and time to read.

- **Pictures move once** when a card is turned over, then rest (`card-motion.css`).
  The motion starts when the face shows, runs beside the timed beats without
  adding to them, and carries on when the card lands in its line. It is the same
  whether or not the card busts. Cards under 40 px, fast bots, skipping and
  reduced motion leave it out. Only transforms and opacity change.
- **Action cards cross the table** to their target: a snowflake and frost, three
  fanned cards, or a life ring.
- **The layout** (`layout.ts`) shrinks opponents first. My line, the deck and the
  buttons stay on screen at 320x568 and up with eight players. Opponents scroll if
  they must: the list says how many are out of sight and follows whoever is
  playing. A phone on its side puts opponents and the deck beside my line and the
  buttons. With large text the table scrolls once nothing can shrink, under Hit and
  Stay if there is room to keep them in place.
- **Thumbs.** On a touch screen everything to press is at least 44 px, and no text
  is under 12 px. Opponents' panels can be thinner: whoever may be chosen is also
  on a button by the thumb. Every edge leaves room for the notch and the home
  indicator.
- **Bots** have a badge beside their name, a button that opens a bubble with the
  strategy and how it plays (`bot-badge.tsx`). It opens for a mouse passing over, a
  tap, Enter or Space. In the thinnest rows it is only as tall as the row. On a panel
  that is itself a button, while choosing a target, it is a plain label.

The interface plays back the engine's event list (`choreography.ts`,
`table-state.ts`) and always ends on the engine's own view. It moves cards and
decides nothing.

`/gallery` shows the cards, states and moments; `/gallery/table` is an
eight-player round. Both use real games written by
`cargo run --release --example scenes > frontend/src/fixtures/scenes.json`.
After `pnpm build`, `pnpm shots` fills the ignored folder `docs/screenshots`,
`pnpm motion` checks the card motion and `pnpm e2e` plays through the app in
Chromium and WebKit. `pnpm a11y` runs axe on every page in both themes, plays a
game with the keyboard alone, doubles the text size and slows the processor down
six times. `pnpm layout` puts tables, lobbies and dialogs on phones with the server
played by the script, and measures them for overlaps, cut or tiny text and small
targets; `--all` takes several minutes and covers every size, both themes, notches and
text at 200%. `pnpm social` draws the picture for link previews.

The focus follows the game: when a button goes away or is disabled, the next one
that can be pressed gets it, so Enter and Tab are enough for a whole game.

## Online

`flip7-server` holds the tables, plays the bots and is the only one that knows the
deck. `room.rs` has the rules of a table, `messages.rs` what is said over the
WebSocket, `store.rs` the SQLite log.

- **The deck stays secret.** Online seeds are 256 random bits. While a game is
  live, nothing that leaves the server contains the seed, the order of the deck, a
  state hash or a replay; the bots' own seeds are unrelated to it. Everyone gets
  the same view, since all cards on the table are public. Tests search everything
  two players and a spectator receive during whole games, and what the replay
  endpoint says meanwhile. A finished replay contains the deck. With Reshuffle a view
  shows some of the cards left between rounds, after which they are shuffled again.
- **The browser test deals a known game** (`pnpm e2e:online`). It builds the server
  with the Cargo feature `chosen-seed`, which reads the seed from the environment.
  The feature is off by default, and CI checks that the image does not have it. If a
  change to the engine spoils that game, `cargo run --release --example seeds`
  finds another.
- **Every action is logged before it is announced**, so a server that is killed
  comes back to the same table, even in the middle of a Flip Three. Lobbies and
  finished tables do not come back, and those who only watch have to ask again.
- **Nothing waits on a worker.** With one processor the runtime has one worker, and
  the accounts client writes to the same database in transactions that wait between
  statements. A save that kept the worker while waiting for one of those would keep
  it from finishing: "database is locked", five seconds later. So every use of the
  database, and every decision of a bot, goes through `blocking::run`, which first
  hands the worker's other tasks to another thread. It is still one uninterrupted
  step, so a move cannot be saved without being announced or the other way around.
  Nothing that others need without waiting, such as the list of rooms, is held
  meanwhile. All server tests run on a single worker.
- **A party link is a table that does not exist yet.** `/party/<uuid>` opens a table
  for the first person who follows it and seats the others there. The id is only as
  secret as a table's code. It is saved with the game, and once the table has closed
  the same link opens another.
  A seat in its lobby is kept for ten minutes, and a page that lost one asks for
  another.
- **The app lives at `/flip7/`** on a host it shares with other games, and a proxy
  removes that before the request gets here. So the server and nginx know only the
  root, and the app adds the path to everything the router does not (`lib/paths.ts`).
  The router's `basename` keeps its last slash: without it the home page would be
  `/flip7`, which the service worker does not cover. Storage and caches are named
  after the game, and the worker leaves those of others alone.
- **Every action names the decision it answers.** Late and repeated ones are
  refused, and the sender gets the current table.
- **Clients animate in their own time.** A step carries the events and the final
  view. A page that falls more than three steps behind jumps to the latest one.
  The clock starts after `playback_ms`, the longest any speed takes to show the
  step.
- **When time runs out** the player stays if they may, otherwise hits. A Freeze or
  Flip Three goes to the opponent with the most points, banked plus on the table;
  a spare Second Chance to the one with the fewest. Ties go to the next in turn
  order.
- **The next round** starts when everyone connected is ready, or after 20 s.
- **Absence.** A seat stays taken. In a casual game its turns are timed out. In a
  rated game someone away for 120 s on their own turn forfeits, a bot finishes for
  them, and they are ranked last.
- **Bots have names**, from a fixed list, that nobody else at the table has. If
  someone arrives with the same one, the bot takes another. Once a game has begun
  no name changes, and a bot that takes over a seat keeps the name of its player.
  Accounts, ratings and history go by the strategy.
- **Rules** are a setting of the table, saved with the game.
- **Odds** are a setting of the table, the same for everyone. Rated tables never
  have them, and the server refuses to turn them on.
- **Seat tokens** go in the first message, never in an address.

Accounts are optional and shared with other games. With them come matchmaking
(rated and casual), a history that includes games against bots, and seats that
follow the account to another device. A game with a bot in it is always casual.
Rated games need a saved account; guests are told so when they pick one.
Opening the app never makes an account. Without one, a name is enough for tables
and party links, and the server refuses a bad sign-in rather than taking it for a
name. When the server itself has lost touch with accounts, that says nothing about
the player: it answers 503, or closes the socket with 1013, and the app asks again.
A seat taken with an account waits for that account to sign in. If an account
has a seat at a table where the browser has another one, without an account, the
player chooses. The replay of a game with accounts in it is only for them, so the
table does not offer it to the others.

**Shared replays.** Anyone who played a finished game with an account can make a link to
it, `/flip7/shared/<token>`. The rules, the endpoints and how a deleted account ends its
links are in [`replay-links.md`](https://github.com/dantebarbieri/game-accounts/blob/main/docs/replay-links.md)
of game-accounts. The links are in the `replay_shares` table of `game.db`, which older
versions ignore. `shared.rs` builds the public copy and takes every stored struct apart
field by field, so a new field does not compile until someone decides whether to publish
it. Names are replaced in both places a replay has them, its seats and its history, and a
person whose seat went to a bot stays hidden. A game handed in from a browser can have any
text in it, so only the game's own words get out: a bot with another name is "Computer 2",
by seat. The seed is in it, and so the whole deck,
but it belongs to that one finished game. The page asks nobody who they are until they go
on to the game. A game that is only in the browser cannot be shared. One that was handed
in to the history can be, from its replay page.

A game against bots that ends while no account is connected waits in the browser.
It belongs to the full account that was last connected there, and is sent as soon
as that account connects again. The result says so while it waits. Nobody else's
account sends it. With no such account, or after signing out, it is nobody's: the
next full account is asked whether to add it, because on a shared device it may be
someone else's.
