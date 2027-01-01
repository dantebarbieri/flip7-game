/** The rule sets, by their names in `rules.rs`. */
export type RulesName = 'Standard' | 'Reshuffle';

export const RULES: { value: RulesName; label: string }[] = [
  { value: 'Standard', label: 'Standard' },
  { value: 'Reshuffle', label: 'Reshuffle' },
];

const NOTES: Record<RulesName, string> = {
  Standard: 'The deck lasts from round to round. Only the discards are shuffled, when it runs out. After each round you can see as far as the next deal goes.',
  Reshuffle: 'All the cards are shuffled together before every round. After each one you can see all you would have drawn.',
};

export const rulesNote = (name: string) => NOTES[name as RulesName] as string | undefined;
