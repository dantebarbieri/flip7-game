//! What someone who stayed would have drawn if they had kept going.
//!
//! The answer lies in the cards left when the round ended. Where every round has
//! a fresh deck they are of no more use, and the answer can be given at once.
//! Where the deck lasts for several rounds they are the ones the next round
//! deals. Its first cards are turned over for everyone before anybody decides
//! anything, so those may be shown; the rest waits for the end of the game.

use rand::prelude::SliceRandom;
use serde::{Deserialize, Serialize};

use super::{DrawReason, Event, Phase, PlayerAction, Table};
use crate::card::{Card, CardCounts};
use crate::line::{Line, LineStatus};
use crate::odds::{DrawOdds, draw_odds};
use crate::rng::shuffle_rng;

/// One player hitting, alone at the table, until they are out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WhatIf {
    pub player: usize,
    /// What they really banked.
    pub banked: i32,
    pub steps: Vec<WhatIfStep>,
    /// Busted, frozen, or a Flip 7. Still active where the rest of the cards
    /// are yet to be dealt.
    pub status: LineStatus,
    /// What they would have scored.
    pub total: i32,
    /// The step after which stopping would have paid best, if any would have
    /// paid more than what they banked.
    pub best: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WhatIfStep {
    pub card: Card,
    /// What the line would be worth with it.
    pub total: i32,
    /// A Second Chance took care of it.
    pub saved: bool,
    /// Taken for a Flip Three.
    pub forced: bool,
    /// Chances just before it. Left out where a table does not show odds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub odds: Option<DrawOdds>,
}

impl Table {
    /// The answer for everyone who chose to stay. Empty during a round and after
    /// a Flip 7. Between rounds of a lasting deck it goes only as far as the next
    /// deal shows.
    pub fn what_ifs(&self) -> Vec<WhatIf> {
        let limit = match self.public.phase {
            Phase::RoundOver if self.rules.reshuffles_every_round() => usize::MAX,
            Phase::RoundOver => self.dealt_before_any_choice(),
            Phase::GameOver { .. } => usize::MAX,
            _ => return Vec::new(),
        };
        let lines = &self.public.lines;
        let with = |status| (0..lines.len()).filter(move |&p| lines[p].status == status);
        if limit == 0 || with(LineStatus::FlippedSeven).next().is_some() {
            return Vec::new();
        }
        with(LineStatus::Stayed)
            .map(|p| self.what_if(p, limit))
            .collect()
    }

    /// How many of the cards left the next round turns over before anyone has a
    /// choice to make. Everyone gets one, and the first Freeze or Flip Three asks
    /// for a target. A deck that runs out is shuffled with this round's cards.
    fn dealt_before_any_choice(&self) -> usize {
        let mut shown = 0;
        for &card in self.deck.iter().rev().take(self.public.num_players()) {
            shown += 1;
            if matches!(card, Card::Freeze | Card::FlipThree) {
                break;
            }
        }
        shown
    }

    fn what_if(&self, player: usize, limit: usize) -> WhatIf {
        // Put the reshuffled discards under the deck instead of waiting for it
        // to run out. No run is longer than the two together: it ends after at
        // most 7 numbers, 3 saves and a bust, and no line that ended without a
        // Flip 7 holds more than 7 of the 79 numbers.
        let mut deck = Vec::new();
        self.public.discards.write_cards(&mut deck);
        deck.shuffle(&mut shuffle_rng(self.seed, self.shuffles));
        let below = deck.len();
        deck.extend(&self.deck);

        let mut line = Line {
            cards: self.public.lines[player].cards.clone(),
            status: LineStatus::Active,
        };
        let banked = self.rules.score(&line).total;
        let mut public = self.public.clone();
        public.lines[player] = line.clone();
        public.turn = Some(player);
        public.phase = Phase::Turn { player };
        public.deck = CardCounts::of(&deck);
        public.discards = CardCounts::default();
        let mut alone = Table {
            rules: self.shared_rules(),
            public,
            deck: deck.clone(),
            seed: self.seed,
            shuffles: self.shuffles,
            events: Some(Vec::new()),
        };

        let mut steps: Vec<WhatIfStep> = Vec::new();
        let mut best = None;
        let mut most = banked;
        let mut total = banked;
        while !alone.public.is_round_over() && steps.len() < limit {
            alone
                .apply(PlayerAction::Hit)
                .expect("someone alone at the table can always hit");
            for event in alone.take_events() {
                match event {
                    Event::Drew {
                        card,
                        reason,
                        score,
                        ..
                    } => {
                        let next = deck.len() - steps.len();
                        let pool = &deck[if next > below { below } else { 0 }..next];
                        steps.push(WhatIfStep {
                            card,
                            total,
                            saved: false,
                            forced: reason == DrawReason::FlipThree,
                            odds: Some(draw_odds(&line, &CardCounts::of(pool), &*self.rules)),
                        });
                        // It simply joins the line.
                        if score.is_some() {
                            line.cards.push(card);
                        }
                    }
                    Event::SecondChanceUsed { .. } => {
                        line.cards.retain(|&c| c != Card::SecondChance);
                        steps.last_mut().expect("a card was drawn").saved = true;
                    }
                    Event::Busted { .. } => line.status = LineStatus::Busted,
                    Event::FlippedSeven { .. } => line.status = LineStatus::FlippedSeven,
                    Event::Played {
                        card: Card::Freeze, ..
                    } => line.status = LineStatus::Frozen,
                    _ => {}
                }
                total = self.rules.score(&line).total;
                if let Some(step) = steps.last_mut() {
                    step.total = total;
                }
            }
            // A Flip Three at the limit draws past it.
            if steps.len() > limit {
                steps.truncate(limit);
                line.status = LineStatus::Active;
                total = steps[limit - 1].total;
                break;
            }
            // Only between hits: nobody can stop during a Flip Three.
            if line.is_active() && total > most {
                most = total;
                best = Some(steps.len() - 1);
            }
        }
        WhatIf {
            player,
            banked,
            steps,
            status: line.status,
            total,
            best,
        }
    }
}
