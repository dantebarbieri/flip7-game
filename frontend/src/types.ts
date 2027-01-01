// Shapes produced by flip7-core. See `interactive.rs` and `table.rs`.

export type NumberCode = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11' | '12';
export type ModifierCode = '+2' | '+4' | '+6' | '+8' | '+10' | 'x2';
export type ActionCode = 'freeze' | 'flip3' | 'second';
export type CardCode = NumberCode | ModifierCode | ActionCode;

export type LineStatus = 'active' | 'stayed' | 'frozen' | 'busted' | 'flipped_seven';

export interface ScoreBreakdown {
  numbers: number;
  multiplier: number;
  plus: number;
  bonus: number;
  total: number;
}

export interface DrawOdds {
  cards: number;
  busts: number;
  saves: number;
  flip_sevens: number;
}

export interface PlayerView {
  cards: CardCode[];
  status: LineStatus;
  score: ScoreBreakdown;
  total: number;
  odds?: DrawOdds;
}

export interface RoundResult {
  round_number: number;
  round_scores: number[];
  totals: number[];
  busted: number[];
  flipped_seven: number | null;
  /** How the round ended for each seat. Missing from a server older than this page. */
  statuses?: LineStatus[];
}

export type ActionNeeded =
  | { type: 'HitOrStay'; player: number; can_stay: boolean }
  | { type: 'ChooseTarget'; player: number; card: ActionCode; options: number[] }
  | { type: 'RoundOver'; result: RoundResult }
  | { type: 'GameOver'; result: RoundResult; winners: number[] };

export type PlayerAction =
  | { type: 'Hit' }
  | { type: 'Stay' }
  | { type: 'ChooseTarget'; target: number }
  | { type: 'ContinueToNextRound' };

export type Frame =
  | { type: 'deal'; served: number }
  | { type: 'flip_three'; player: number; remaining: number; set_aside: ActionCode[] }
  | { type: 'resolve'; player: number; queue: ActionCode[] };

export interface WhatIfStep {
  card: CardCode;
  /** What the line would be worth with it. */
  total: number;
  saved: boolean;
  forced: boolean;
  /** Just before the card. Only at tables that show odds. */
  odds?: DrawOdds;
}

/** What someone who stayed would have drawn if they had kept going. */
export interface WhatIf {
  player: number;
  banked: number;
  steps: WhatIfStep[];
  /** Still `active` where the rest is yet to be dealt. */
  status: LineStatus;
  total: number;
  /** The step after which stopping would have paid best, if any beat what was banked. */
  best: number | null;
}

export interface GameView {
  rules_name: string;
  target_score: number;
  names: string[];
  round_number: number;
  dealer: number;
  turn: number | null;
  action_needed: ActionNeeded;
  players: PlayerView[];
  stack: Frame[];
  deck_size: number;
  discard_size: number;
  deck_counts?: number[];
  /** For everyone who stayed, as far as gives nothing away. Left out when there are none. */
  what_ifs?: WhatIf[];
  action_count: number;
}

export type DrawReason = 'deal' | 'hit' | 'flip_three';

export type GameEvent =
  | { type: 'round_started'; round_number: number; dealer: number }
  | { type: 'reshuffled'; cards: number }
  | { type: 'drew'; player: number; card: CardCode; reason: DrawReason; still_to_flip: number; score: ScoreBreakdown | null }
  | { type: 'busted'; player: number; number: number; score: ScoreBreakdown }
  | { type: 'second_chance_used'; player: number; number: number; score: ScoreBreakdown }
  | { type: 'second_chance_given'; from: number; to: number; score: ScoreBreakdown }
  | { type: 'set_aside'; player: number; card: ActionCode }
  | { type: 'played'; by: number; target: number; card: ActionCode; score: ScoreBreakdown }
  | { type: 'discarded'; player: number; card: ActionCode }
  | { type: 'stayed'; player: number }
  | { type: 'flipped_seven'; player: number; score: ScoreBreakdown }
  | { type: 'round_ended'; result: RoundResult }
  | { type: 'game_ended'; winners: number[] };

/** A decision and what came of it. The first deal of a game has no action. */
export interface Step {
  action: PlayerAction | null;
  events: GameEvent[];
  view: GameView;
}

/** Enough to rebuild a game. Contains the seed, and so the deck. */
export interface SavedGame {
  rules_rev: number;
  rules_name: string;
  /** A number, or 64 hexadecimal digits for a game that was played online. */
  seed: number | string;
  scripted?: { top: CardCode[]; dealer: number };
  names: string[];
  actions: PlayerAction[];
  state_hash?: string;
}

export interface ReplayInfo {
  id: number;
  steps: number;
  names: string[];
  rounds: { start: number; result: RoundResult | null }[];
  winners: number[];
  same_rules: boolean;
  same_state: boolean | null;
}

export interface GameStats {
  winners: number[];
  final_scores: number[];
  rounds: number;
  truncated: boolean;
}

/** How strong a bot is, from the calibration. */
export interface BotSkill {
  label: 'Beginner' | 'Easy' | 'Medium' | 'Hard' | 'Expert';
  /** `null` for a bot too weak to be rated. */
  rating: number | null;
  /** Percent of games for two won against the Banker. `null` for the Banker. */
  beats_banker: number | null;
}

export interface BotDescription {
  name: string;
  skill: BotSkill | null;
  summary: string;
  complexity: 'trivial' | 'low' | 'medium' | 'high';
  hit_or_stay: string;
  targets: string;
  strengths: string[];
  weaknesses: string[];
}

export interface Exploration {
  cards: CardCode[];
  status: LineStatus;
  score: ScoreBreakdown;
  odds: DrawOdds;
  flip_three_bust: number;
  hit_value: number;
  flip_three_value: number;
}
