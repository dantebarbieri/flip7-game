import type { ActionCode, CardCode, ModifierCode, NumberCode } from '@/types';

export const NUMBERS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const satisfies readonly NumberCode[];
export const MODIFIERS = ['+2', '+4', '+6', '+8', '+10', 'x2'] as const satisfies readonly ModifierCode[];
export const ACTIONS = ['freeze', 'flip3', 'second'] as const satisfies readonly ActionCode[];

export type CardKind = 'number' | 'modifier' | 'action';

export function kindOf(card: CardCode): CardKind {
  if (card === 'freeze' || card === 'flip3' || card === 'second') return 'action';
  return card === 'x2' || card.startsWith('+') ? 'modifier' : 'number';
}

export const PAPER = '#fbf4e4';
export const INK = '#1d1930';

interface NumberStyle {
  /** The thing on the card. Each has the number built into it. */
  thing: string;
  why: string;
  panel: string;
  glow: string;
}

export const NUMBER_STYLES: Record<NumberCode, NumberStyle> = {
  '0': { thing: 'Eclipse', why: 'nothing there but a ring', panel: '#30344a', glow: '#4a5072' },
  '1': { thing: 'Candle', why: 'one flame', panel: '#47608f', glow: '#6d88ba' },
  '2': { thing: 'Cherries', why: 'always a pair', panel: '#0e7c7b', glow: '#3fa8a0' },
  '3': { thing: 'Balloons', why: 'three on a string', panel: '#6a4fa0', glow: '#9279c9' },
  '4': { thing: 'Clover', why: 'four lucky leaves', panel: '#2f7d3b', glow: '#a5d48a' },
  '5': { thing: 'Starfish', why: 'five arms', panel: '#1c69ad', glow: '#58a5dd' },
  '6': { thing: 'Honeycomb', why: 'six cells, six sides', panel: '#a86a00', glow: '#e2a52c' },
  '7': { thing: 'Rainbow', why: 'seven bands', panel: '#b02f6c', glow: '#e58ab2' },
  '8': { thing: 'Octopus', why: 'eight arms', panel: '#17566b', glow: '#3a8ba0' },
  '9': { thing: 'Cat', why: 'nine lives', panel: '#c4551a', glow: '#f0985a' },
  '10': { thing: 'Pins', why: 'a full rack of ten', panel: '#7c3a26', glow: '#b56a4c' },
  '11': { thing: 'Rocket', why: 'eleven, and liftoff', panel: '#352b78', glow: '#6257b5' },
  '12': { thing: 'Clock', why: 'twelve hours', panel: '#ab1f37', glow: '#df6072' },
};

export const ACTION_STYLES: Record<ActionCode, { name: string; printed: string; rule: string; color: string; deep: string }> = {
  freeze: {
    name: 'Freeze',
    printed: 'FREEZE',
    rule: 'Someone banks their points and is out of the round.',
    color: '#8fdcf5',
    deep: '#0f3d5c',
  },
  flip3: {
    name: 'Flip Three',
    printed: 'FLIP 3',
    rule: 'Someone must take the next three cards.',
    color: '#ffc83d',
    deep: '#5a3000',
  },
  second: {
    name: 'Second Chance',
    printed: '2ND CHANCE',
    rule: 'Keep it. It cancels your next duplicate.',
    color: '#ff8f7a',
    deep: '#6b1420',
  },
};

/** Name for screen readers and tooltips. */
export function cardName(card: CardCode): string {
  if (card === 'freeze' || card === 'flip3' || card === 'second') return ACTION_STYLES[card].name;
  if (card === 'x2') return 'Times two';
  if (card.startsWith('+')) return `Plus ${card.slice(1)}`;
  return card;
}

/** What is printed on the card. */
export function cardText(card: CardCode): string {
  return card === 'x2' ? '×2' : card;
}
