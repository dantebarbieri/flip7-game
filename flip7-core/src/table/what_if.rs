//! What someone who stayed would have drawn if they had kept going.
//!
//! The answer lies in the cards left when the round ended. Where the deck lasts
//! for several rounds those are the ones the next round deals, so nobody may see
//! them before the game is over. Where every round has a fresh deck they are of
//! no more use, and the answer can be given at once.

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
    /// Busted, frozen, or a Flip 7.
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
    /// The answer for everyone who chose to stay. Empty during a round, after a
    /// Flip 7, and while the cards left are still to be dealt.
    pub fn what_ifs(&self) -> Vec<WhatIf> {
        let harmless = match self.public.phase {
            Phase::RoundOver => self.rules.reshuffles_every_round(),
            Phase::GameOver { .. } => true,
            _ => false,
        };
        let lines = &self.public.lines;
        let with = |status| (0..lines.len()).filter(move |&p| lines[p].status == status);
        if !harmless || with(LineStatus::FlippedSeven).next().is_some() {
            return Vec::new();
        }
        with(LineStatus::Stayed).map(|p| self.what_if(p)).collect()
    }

    fn what_if(&self, player: usize) -> WhatIf {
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
        while !alone.public.is_round_over() {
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
