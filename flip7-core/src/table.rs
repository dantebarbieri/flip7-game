//! The state machine that enforces the rules.
//!
//! Actions nest: a Flip Three can turn up another Flip Three, whose target
//! turns up a Freeze, and so on, and any of them may need a decision first. So
//! unfinished work lives on an explicit stack of [`Frame`]s and the table can
//! stop at every decision, be saved, and carry on. The top frame always runs
//! first; when the stack is empty the next player is offered a card.
//!
//! [`PublicTable`] is everything a person at the table can see. [`Table`] adds
//! the two secrets, the deck order and the shuffling seed, and never hands them
//! out.

mod what_if;

use std::sync::Arc;

use rand::Rng;
use rand::prelude::SliceRandom;
use serde::{Deserialize, Serialize, Serializer};

use crate::card::{Card, CardCounts};
use crate::error::{Flip7Error, Result};
use crate::line::{Line, LineStatus};
use crate::rng::{Seed, shuffle_rng};
use crate::rules::{Rules, ScoreBreakdown};

pub use what_if::{WhatIf, WhatIfStep};

/// Work in progress. The last frame in [`PublicTable::stack`] is resolved first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Frame {
    /// The opening deal, with this many seats already served.
    Deal { served: usize },
    /// `player` still has to take `remaining` cards. Freeze and Flip Three
    /// cards that turn up wait in `set_aside`.
    FlipThree {
        player: usize,
        remaining: usize,
        set_aside: Vec<Card>,
    },
    /// `player` survived a Flip Three and now plays the cards set aside during
    /// it, first drawn first.
    Resolve { player: usize, queue: Vec<Card> },
}

/// What the table is waiting for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ActionNeeded {
    HitOrStay {
        player: usize,
        /// False when the player has no cards and must hit.
        can_stay: bool,
    },
    /// `player` drew `card` and must give it to one of `options`.
    ChooseTarget {
        player: usize,
        card: Card,
        options: Vec<usize>,
    },
    RoundOver {
        result: RoundResult,
    },
    GameOver {
        result: RoundResult,
        winners: Vec<usize>,
    },
}

impl ActionNeeded {
    /// The seat that must act, if it is one seat's decision.
    pub fn player(&self) -> Option<usize> {
        match self {
            Self::HitOrStay { player, .. } | Self::ChooseTarget { player, .. } => Some(*player),
            Self::RoundOver { .. } | Self::GameOver { .. } => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum PlayerAction {
    Hit,
    Stay,
    ChooseTarget { target: usize },
    ContinueToNextRound,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundResult {
    pub round_number: usize,
    pub round_scores: Vec<i32>,
    pub totals: Vec<i32>,
    pub busted: Vec<usize>,
    pub flipped_seven: Option<usize>,
    /// How the round ended for each seat. A Flip 7 leaves the others `Stayed`.
    #[serde(default)]
    pub statuses: Vec<LineStatus>,
}

/// `PublicTable` is only written out to be hashed, and stored games hold hashes
/// from before there were statuses. The lines say the same, so nothing is lost.
fn without_statuses<S: Serializer>(
    result: &Option<RoundResult>,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct Hashed<'a> {
        round_number: usize,
        round_scores: &'a [i32],
        totals: &'a [i32],
        busted: &'a [usize],
        flipped_seven: Option<usize>,
    }
    result
        .as_ref()
        .map(|r| Hashed {
            round_number: r.round_number,
            round_scores: &r.round_scores,
            totals: &r.totals,
            busted: &r.busted,
            flipped_seven: r.flipped_seven,
        })
        .serialize(serializer)
}

/// Why a card was turned over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DrawReason {
    Deal,
    Hit,
    FlipThree,
}

/// Something everyone at the table saw happen, in order. Drives the history,
/// replays and animation. An event that changes a line carries what the line is
/// worth from then on, so that a viewer never has to work out a score.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    RoundStarted {
        round_number: usize,
        dealer: usize,
    },
    /// The discards, or all cards, were shuffled into a new deck of `cards`.
    Reshuffled {
        cards: usize,
    },
    Drew {
        player: usize,
        card: Card,
        reason: DrawReason,
        /// Cards the player still has to take for the same Flip Three.
        still_to_flip: usize,
        /// Worth of the line with this card in it, before any Flip 7 bonus.
        /// `None` if the card does not simply join the line; a later event says
        /// what became of it.
        score: Option<ScoreBreakdown>,
    },
    Busted {
        player: usize,
        number: u8,
        score: ScoreBreakdown,
    },
    /// A Second Chance and the duplicate it canceled were discarded.
    SecondChanceUsed {
        player: usize,
        number: u8,
        score: ScoreBreakdown,
    },
    /// A surplus Second Chance changed hands.
    SecondChanceGiven {
        from: usize,
        to: usize,
        /// The receiver's.
        score: ScoreBreakdown,
    },
    /// Drawn during a Flip Three, to be played after it.
    SetAside {
        player: usize,
        card: Card,
    },
    /// `by` played a Freeze or Flip Three on `target`.
    Played {
        by: usize,
        target: usize,
        card: Card,
        /// The target's.
        score: ScoreBreakdown,
    },
    /// An action card was discarded without effect.
    Discarded {
        player: usize,
        card: Card,
    },
    Stayed {
        player: usize,
    },
    FlippedSeven {
        player: usize,
        /// With the bonus.
        score: ScoreBreakdown,
    },
    RoundEnded {
        result: RoundResult,
    },
    GameEnded {
        winners: Vec<usize>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Phase {
    /// Only while the engine is between decisions.
    Resolving,
    Turn {
        player: usize,
    },
    Target {
        player: usize,
        card: Card,
        options: Vec<usize>,
    },
    RoundOver,
    GameOver {
        winners: Vec<usize>,
    },
}

/// The visible state of the table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicTable {
    pub round_number: usize,
    pub dealer: usize,
    /// Seat whose turn it is, or was last. `None` during the opening deal.
    pub turn: Option<usize>,
    pub lines: Vec<Line>,
    /// Banked totals from finished rounds.
    pub totals: Vec<i32>,
    pub stack: Vec<Frame>,
    /// What is left in the face-down deck, not in what order.
    pub deck: CardCounts,
    pub discards: CardCounts,
    phase: Phase,
    #[serde(serialize_with = "without_statuses")]
    last_result: Option<RoundResult>,
}

impl PublicTable {
    pub fn num_players(&self) -> usize {
        self.lines.len()
    }

    pub fn active_players(&self) -> impl Iterator<Item = usize> + '_ {
        (0..self.lines.len()).filter(|&p| self.lines[p].is_active())
    }

    /// The cards the next draw comes from: the deck, or the discards if they
    /// are about to be reshuffled.
    pub fn draw_pool(&self) -> &CardCounts {
        if self.deck.is_empty() {
            &self.discards
        } else {
            &self.deck
        }
    }

    pub fn action_needed(&self, rules: &dyn Rules) -> ActionNeeded {
        match &self.phase {
            Phase::Turn { player } => ActionNeeded::HitOrStay {
                player: *player,
                can_stay: rules.may_stay(&self.lines[*player]),
            },
            Phase::Target {
                player,
                card,
                options,
            } => ActionNeeded::ChooseTarget {
                player: *player,
                card: *card,
                options: options.clone(),
            },
            Phase::RoundOver => ActionNeeded::RoundOver {
                result: self.result(),
            },
            Phase::GameOver { winners } => ActionNeeded::GameOver {
                result: self.result(),
                winners: winners.clone(),
            },
            Phase::Resolving => unreachable!("the table never rests between decisions"),
        }
    }

    /// The card waiting for a target, if any.
    pub fn card_in_hand(&self) -> Option<Card> {
        match &self.phase {
            Phase::Target { card, .. } => Some(*card),
            _ => None,
        }
    }

    pub fn is_round_over(&self) -> bool {
        matches!(self.phase, Phase::RoundOver | Phase::GameOver { .. })
    }

    pub fn is_game_over(&self) -> bool {
        matches!(self.phase, Phase::GameOver { .. })
    }

    fn result(&self) -> RoundResult {
        self.last_result.clone().expect("round has a result")
    }

    fn copy_from(&mut self, other: &PublicTable) {
        self.round_number = other.round_number;
        self.dealer = other.dealer;
        self.turn = other.turn;
        self.lines.resize_with(other.lines.len(), Line::default);
        for (mine, theirs) in self.lines.iter_mut().zip(&other.lines) {
            mine.copy_from(theirs);
        }
        self.totals.clone_from(&other.totals);
        self.stack.clone_from(&other.stack);
        self.deck = other.deck;
        self.discards = other.discards;
        self.phase.clone_from(&other.phase);
        self.last_result.clone_from(&other.last_result);
    }
}

/// A table with its secret deck. The next card is the last element.
#[derive(Clone)]
pub struct Table {
    rules: Arc<dyn Rules>,
    public: PublicTable,
    deck: Vec<Card>,
    seed: Seed,
    /// Shuffles so far; each has its own generator.
    shuffles: u64,
    /// Events since the last [`Table::take_events`]; `None` when not recording.
    events: Option<Vec<Event>>,
}

impl Table {
    /// Shuffle, pick a random dealer and deal the first round.
    pub fn new(rules: Arc<dyn Rules>, num_players: usize, seed: Seed) -> Result<Self> {
        check_players(&*rules, num_players)?;
        let mut deck = rules.build_deck();
        let mut rng = shuffle_rng(seed, 0);
        deck.shuffle(&mut rng);
        let dealer = rng.next_u32() as usize % num_players;
        Ok(Self::start(rules, num_players, deck, dealer, seed))
    }

    /// Deal from a fixed order: `top` first, then the rest of the deck in
    /// canonical order. For tests, lessons and demonstrations.
    pub fn scripted(
        rules: Arc<dyn Rules>,
        num_players: usize,
        top: &[Card],
        dealer: usize,
        seed: Seed,
    ) -> Result<Self> {
        check_players(&*rules, num_players)?;
        if dealer >= num_players {
            return Err(Flip7Error::InvalidDealer { dealer });
        }
        let mut rest = CardCounts::of(&rules.build_deck());
        for &card in top {
            if rest.get(card) == 0 {
                return Err(Flip7Error::InvalidScriptedDeck { card });
            }
            rest.remove(card);
        }
        let mut deck = Vec::with_capacity(rest.total() + top.len());
        rest.write_cards(&mut deck);
        deck.extend(top.iter().rev());
        Ok(Self::start(rules, num_players, deck, dealer, seed))
    }

    fn start(
        rules: Arc<dyn Rules>,
        num_players: usize,
        deck: Vec<Card>,
        dealer: usize,
        seed: Seed,
    ) -> Self {
        let mut table = Self {
            rules,
            public: PublicTable {
                round_number: 1,
                dealer,
                turn: None,
                lines: vec![Line::default(); num_players],
                totals: vec![0; num_players],
                stack: Vec::new(),
                deck: CardCounts::of(&deck),
                discards: CardCounts::default(),
                phase: Phase::Resolving,
                last_result: None,
            },
            deck,
            seed,
            shuffles: 1,
            events: Some(Vec::new()),
        };
        table.deal_round();
        table
    }

    /// A table that looks like `public` from every seat, with the unseen cards
    /// in a random order. This is how a strategy imagines what might happen
    /// next without learning anything it should not.
    pub fn imagine(rules: Arc<dyn Rules>, public: &PublicTable, rng: &mut dyn Rng) -> Self {
        let mut table = Self {
            rules,
            public: public.clone(),
            deck: Vec::with_capacity(public.deck.total()),
            seed: rng.next_u64().into(),
            shuffles: 0,
            events: None,
        };
        table.shuffle_unseen();
        table
    }

    /// Reset an imagined table to `public` with a new random deck order.
    pub fn reimagine(&mut self, public: &PublicTable) {
        self.public.copy_from(public);
        self.shuffle_unseen();
    }

    /// Reset an imagined table to `public`, dealing the same future as `other`.
    pub fn reimagine_like(&mut self, public: &PublicTable, other: &Table) {
        self.public.copy_from(public);
        self.deck.clone_from(&other.deck);
        self.seed = other.seed;
        self.shuffles = other.shuffles;
    }

    fn shuffle_unseen(&mut self) {
        self.deck.clear();
        self.public.deck.write_cards(&mut self.deck);
        self.shuffle_deck();
    }

    fn shuffle_deck(&mut self) {
        self.deck
            .shuffle(&mut shuffle_rng(self.seed, self.shuffles));
        self.shuffles += 1;
    }

    pub fn public(&self) -> &PublicTable {
        &self.public
    }

    pub fn rules(&self) -> &dyn Rules {
        &*self.rules
    }

    pub fn shared_rules(&self) -> Arc<dyn Rules> {
        Arc::clone(&self.rules)
    }

    pub fn action_needed(&self) -> ActionNeeded {
        self.public.action_needed(&*self.rules)
    }

    /// Deck order, for integrity hashes only.
    pub(crate) fn secret_deck(&self) -> &[Card] {
        &self.deck
    }

    /// Events since the last call.
    pub fn take_events(&mut self) -> Vec<Event> {
        self.events.as_mut().map(std::mem::take).unwrap_or_default()
    }

    /// Count every card wherever it is. Must always equal the full deck.
    pub fn count_all_cards(&self) -> CardCounts {
        let mut all = CardCounts::of(&self.deck);
        for (card, count) in self.public.discards.iter() {
            for _ in 0..count {
                all.add(card);
            }
        }
        let set_aside = self.public.stack.iter().flat_map(|frame| match frame {
            Frame::Deal { .. } => &[][..],
            Frame::FlipThree { set_aside, .. } => set_aside,
            Frame::Resolve { queue, .. } => queue,
        });
        let in_lines = self.public.lines.iter().flat_map(|line| &line.cards);
        for &card in set_aside.chain(in_lines) {
            all.add(card);
        }
        if let Some(card) = self.public.card_in_hand() {
            all.add(card);
        }
        all
    }

    /// Apply a decision and resolve everything up to the next one. On error the
    /// table is unchanged.
    pub fn apply(&mut self, action: PlayerAction) -> Result<()> {
        match (&self.public.phase, action) {
            (Phase::GameOver { .. }, _) => return Err(Flip7Error::GameAlreadyOver),
            (&Phase::Turn { player }, PlayerAction::Hit) => {
                self.public.phase = Phase::Resolving;
                self.draw_for(player, DrawReason::Hit);
            }
            (&Phase::Turn { player }, PlayerAction::Stay) => {
                if !self.rules.may_stay(&self.public.lines[player]) {
                    return Err(Flip7Error::CannotStayWithoutCards);
                }
                self.public.phase = Phase::Resolving;
                self.public.lines[player].status = LineStatus::Stayed;
                self.emit(|| Event::Stayed { player });
            }
            (
                Phase::Target {
                    player,
                    card,
                    options,
                },
                PlayerAction::ChooseTarget { target },
            ) => {
                if !options.contains(&target) {
                    return Err(Flip7Error::InvalidTarget { target });
                }
                let (player, card) = (*player, *card);
                self.public.phase = Phase::Resolving;
                self.play_on(player, target, card);
            }
            (Phase::RoundOver, PlayerAction::ContinueToNextRound) => {
                self.collect_lines();
                self.public.round_number += 1;
                self.public.dealer = (self.public.dealer + 1) % self.public.num_players();
                self.public.phase = Phase::Resolving;
                self.deal_round();
                return Ok(());
            }
            (Phase::Turn { .. }, _) => {
                return Err(Flip7Error::UnexpectedAction {
                    expected: "hit or stay",
                });
            }
            (Phase::Target { .. }, _) => {
                return Err(Flip7Error::UnexpectedAction {
                    expected: "a target",
                });
            }
            (Phase::RoundOver, _) => {
                return Err(Flip7Error::UnexpectedAction {
                    expected: "the next round",
                });
            }
            (Phase::Resolving, _) => unreachable!("the table never rests between decisions"),
        }
        self.advance();
        Ok(())
    }

    fn emit(&mut self, event: impl FnOnce() -> Event) {
        if let Some(events) = &mut self.events {
            events.push(event());
        }
    }

    fn deal_round(&mut self) {
        let (round_number, dealer) = (self.public.round_number, self.public.dealer);
        self.emit(|| Event::RoundStarted {
            round_number,
            dealer,
        });
        if round_number > 1 && self.rules.reshuffles_every_round() {
            self.shuffle_everything();
        }
        self.public.turn = None;
        self.public.stack.push(Frame::Deal { served: 0 });
        self.advance();
    }

    /// Start over with a full deck. No cards may lie in front of anyone.
    fn shuffle_everything(&mut self) {
        self.public.discards.clear();
        self.public.deck = CardCounts::of(&self.rules.build_deck());
        self.shuffle_unseen();
        let cards = self.deck.len();
        self.emit(|| Event::Reshuffled { cards });
    }

    /// Set the finished round's cards aside.
    fn collect_lines(&mut self) {
        for line in &mut self.public.lines {
            for &card in &line.cards {
                self.public.discards.add(card);
            }
            line.cards.clear();
            line.status = LineStatus::Active;
        }
    }

    /// Run the stack until someone has to decide something.
    fn advance(&mut self) {
        while self.public.phase == Phase::Resolving {
            match self.public.stack.pop() {
                Some(Frame::Deal { served }) => self.step_deal(served),
                Some(Frame::FlipThree {
                    player,
                    remaining,
                    set_aside,
                }) => self.step_flip_three(player, remaining, set_aside),
                Some(Frame::Resolve { player, queue }) => self.step_resolve(player, queue),
                None => self.next_turn(),
            }
        }
    }

    fn step_deal(&mut self, served: usize) {
        let n = self.public.num_players();
        if served == n {
            return;
        }
        self.public.stack.push(Frame::Deal { served: served + 1 });
        // Someone frozen or busted before the dealer reaches them gets nothing.
        let player = (self.public.dealer + 1 + served) % n;
        if self.public.lines[player].is_active() {
            self.draw_for(player, DrawReason::Deal);
        }
    }

    fn step_flip_three(&mut self, player: usize, remaining: usize, set_aside: Vec<Card>) {
        if self.public.lines[player].status == LineStatus::Busted {
            self.discard_unplayed(player, set_aside);
        } else if remaining > 0 {
            self.public.stack.push(Frame::FlipThree {
                player,
                remaining: remaining - 1,
                set_aside,
            });
            self.draw_for(player, DrawReason::FlipThree);
        } else if !set_aside.is_empty() {
            self.public.stack.push(Frame::Resolve {
                player,
                queue: set_aside,
            });
        }
    }

    fn step_resolve(&mut self, player: usize, mut queue: Vec<Card>) {
        // An earlier card in the queue may have busted its own player.
        if self.public.lines[player].status == LineStatus::Busted {
            self.discard_unplayed(player, queue);
        } else if !queue.is_empty() {
            let card = queue.remove(0);
            self.public.stack.push(Frame::Resolve { player, queue });
            self.choose_target(player, card);
        }
    }

    fn next_turn(&mut self) {
        let n = self.public.num_players();
        let after = self.public.turn.unwrap_or(self.public.dealer);
        let next = (1..=n)
            .map(|step| (after + step) % n)
            .find(|&p| self.public.lines[p].is_active());
        match next {
            Some(player) => {
                self.public.turn = Some(player);
                self.public.phase = Phase::Turn { player };
            }
            None => self.end_round(None),
        }
    }

    fn draw_for(&mut self, player: usize, reason: DrawReason) {
        let still_to_flip = match self.public.stack.last() {
            Some(Frame::FlipThree { remaining, .. }) if reason == DrawReason::FlipThree => {
                *remaining
            }
            _ => 0,
        };
        let card = self.draw_card();
        let score = self.score_after_joining(player, card);
        self.emit(|| Event::Drew {
            player,
            card,
            reason,
            still_to_flip,
            score,
        });
        match card {
            Card::Number(n) => self.place_number(player, n),
            Card::Plus(_) | Card::TimesTwo => self.public.lines[player].cards.push(card),
            Card::SecondChance => self.place_second_chance(player),
            Card::Freeze | Card::FlipThree => {
                if reason == DrawReason::FlipThree
                    && let Some(Frame::FlipThree { set_aside, .. }) = self.public.stack.last_mut()
                {
                    set_aside.push(card);
                    self.emit(|| Event::SetAside { player, card });
                } else {
                    self.choose_target(player, card);
                }
            }
        }
    }

    /// See [`Event::Drew`].
    fn score_after_joining(&self, player: usize, card: Card) -> Option<ScoreBreakdown> {
        let line = &self.public.lines[player];
        let joins = match card {
            Card::Number(n) => !line.has_number(n),
            Card::Plus(_) | Card::TimesTwo => true,
            Card::SecondChance => !line.has_second_chance(),
            Card::Freeze | Card::FlipThree => false,
        };
        if self.events.is_none() || !joins {
            return None;
        }
        let mut line = line.clone();
        line.cards.push(card);
        let score = self.rules.score(&line);
        Some(ScoreBreakdown {
            bonus: 0,
            total: score.total - score.bonus,
            ..score
        })
    }

    fn score_of(&self, player: usize) -> ScoreBreakdown {
        self.rules.score(&self.public.lines[player])
    }

    fn draw_card(&mut self) -> Card {
        if self.deck.is_empty() {
            self.public.discards.write_cards(&mut self.deck);
            self.public.deck = self.public.discards;
            self.public.discards.clear();
            self.shuffle_deck();
            let cards = self.deck.len();
            self.emit(|| Event::Reshuffled { cards });
        }
        // At most seven numbers can lie in front of each player, so up to eight
        // players plus all 15 other cards never use up the 94.
        let card = self.deck.pop().expect("the deck cannot run dry");
        self.public.deck.remove(card);
        card
    }

    fn place_number(&mut self, player: usize, n: u8) {
        let line = &mut self.public.lines[player];
        if !line.has_number(n) {
            line.cards.push(Card::Number(n));
            if line.unique_numbers() == self.rules.numbers_to_flip() {
                line.status = LineStatus::FlippedSeven;
                let score = self.score_of(player);
                self.emit(|| Event::FlippedSeven { player, score });
                self.end_round(Some(player));
            }
            return;
        }
        if let Some(at) = line.cards.iter().position(|&c| c == Card::SecondChance) {
            line.cards.remove(at);
            self.public.discards.add(Card::SecondChance);
            self.public.discards.add(Card::Number(n));
            let score = self.score_of(player);
            self.emit(|| Event::SecondChanceUsed {
                player,
                number: n,
                score,
            });
        } else {
            line.cards.push(Card::Number(n));
            line.status = LineStatus::Busted;
            let score = self.score_of(player);
            self.emit(|| Event::Busted {
                player,
                number: n,
                score,
            });
        }
    }

    fn place_second_chance(&mut self, player: usize) {
        if !self.public.lines[player].has_second_chance() {
            self.public.lines[player].cards.push(Card::SecondChance);
            return;
        }
        let options: Vec<usize> = self
            .public
            .active_players()
            .filter(|&p| !self.public.lines[p].has_second_chance())
            .collect();
        self.offer(player, Card::SecondChance, options);
    }

    fn choose_target(&mut self, player: usize, card: Card) {
        let options = self.public.active_players().collect();
        self.offer(player, card, options);
    }

    /// Ask `player` to choose, unless there is no choice to make.
    fn offer(&mut self, player: usize, card: Card, options: Vec<usize>) {
        match options[..] {
            [] => self.discard_unplayed(player, vec![card]),
            [target] => self.play_on(player, target, card),
            _ => {
                self.public.phase = Phase::Target {
                    player,
                    card,
                    options,
                }
            }
        }
    }

    fn play_on(&mut self, by: usize, target: usize, card: Card) {
        let line = &mut self.public.lines[target];
        line.cards.push(card);
        match card {
            Card::SecondChance => {
                let score = self.score_of(target);
                self.emit(|| Event::SecondChanceGiven {
                    from: by,
                    to: target,
                    score,
                });
                return;
            }
            Card::Freeze => line.status = LineStatus::Frozen,
            Card::FlipThree => self.public.stack.push(Frame::FlipThree {
                player: target,
                remaining: self.rules.flip_three_draws(),
                set_aside: Vec::new(),
            }),
            Card::Number(_) | Card::Plus(_) | Card::TimesTwo => {
                unreachable!("only action cards are played on people")
            }
        }
        let score = self.score_of(target);
        self.emit(|| Event::Played {
            by,
            target,
            card,
            score,
        });
    }

    fn discard_unplayed(&mut self, player: usize, cards: Vec<Card>) {
        for card in cards {
            self.public.discards.add(card);
            self.emit(|| Event::Discarded { player, card });
        }
    }

    fn end_round(&mut self, flipped_seven: Option<usize>) {
        while let Some(frame) = self.public.stack.pop() {
            match frame {
                Frame::Deal { .. } => {}
                Frame::FlipThree {
                    player,
                    set_aside: cards,
                    ..
                }
                | Frame::Resolve {
                    player,
                    queue: cards,
                } => self.discard_unplayed(player, cards),
            }
        }
        let public = &mut self.public;
        let mut round_scores = Vec::with_capacity(public.lines.len());
        for (line, total) in public.lines.iter_mut().zip(&mut public.totals) {
            let score = self.rules.score(line).total;
            *total += score;
            round_scores.push(score);
            // A Flip 7 stops everyone else where they are, points included.
            if line.is_active() {
                line.status = LineStatus::Stayed;
            }
        }
        let result = RoundResult {
            round_number: public.round_number,
            round_scores,
            totals: public.totals.clone(),
            busted: (0..public.lines.len())
                .filter(|&p| public.lines[p].status == LineStatus::Busted)
                .collect(),
            flipped_seven,
            statuses: public.lines.iter().map(|line| line.status).collect(),
        };
        public.last_result = Some(result.clone());
        let winners = self.rules.winners(&public.totals);
        public.phase = match &winners {
            Some(winners) => Phase::GameOver {
                winners: winners.clone(),
            },
            None => Phase::RoundOver,
        };
        self.emit(|| Event::RoundEnded { result });
        if let Some(winners) = winners {
            self.emit(|| Event::GameEnded { winners });
        }
    }
}

fn check_players(rules: &dyn Rules, got: usize) -> Result<()> {
    let (min, max) = (rules.min_players(), rules.max_players());
    if got < min {
        Err(Flip7Error::NotEnoughPlayers { min, got })
    } else if got > max {
        Err(Flip7Error::TooManyPlayers { max, got })
    } else {
        Ok(())
    }
}
