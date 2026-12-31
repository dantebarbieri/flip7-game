import type { BotDescription } from '@/types';
import { engine } from '@/lib/engine';

/** The bot that is seated first, and that the others are measured against. */
export const USUAL_BOT = 'Banker';

let known: BotDescription[] | undefined;

/** From weakest to strongest. */
export function allBots(): BotDescription[] {
  known ??= engine.bots().sort((a, b) => (a.skill?.rating ?? 0) - (b.skill?.rating ?? 0));
  return known;
}

export function findBot(name: string | null | undefined): BotDescription | undefined {
  return name ? allBots().find((bot) => bot.name === name) : undefined;
}

/** The bots at a simulated table, where they are called after themselves: `Racer`, `Racer 2`. */
export function botsNamed(names: string[]): (string | null)[] {
  return names.map((name) => allBots().find((bot) => name.replace(/ \d+$/, '') === bot.name)?.name ?? null);
}

/** `Medium, 1508` */
export function grade({ skill }: BotDescription): string {
  if (!skill) return 'Not rated';
  return skill.rating === null ? skill.label : `${skill.label}, ${skill.rating}`;
}

/** What the rating means at the table. */
export function strength({ skill }: BotDescription): string {
  if (!skill) return '';
  return skill.beats_banker === null ? 'The yardstick for the others.' : `Alone against a Banker, it wins ${skill.beats_banker} games in 100.`;
}
