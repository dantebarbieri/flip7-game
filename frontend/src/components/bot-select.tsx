import type { ComponentProps } from 'react';
import { Select } from '@/components/ui/field';
import { allBots } from '@/lib/bots';

/** Pick a bot by name and strength. Grouped by grade: a phone has no room for it after the name. */
export default function BotSelect({ rated = true, ...props }: Omit<ComponentProps<typeof Select>, 'children'> & {
  /** Say the rating too. Not needed where it is given below. */
  rated?: boolean;
}) {
  const bots = allBots();
  const grades = [...new Set(bots.map((bot) => bot.skill?.label ?? 'Not rated'))];
  return (
    <Select {...props}>
      {grades.map((grade) => (
        <optgroup key={grade} label={grade}>
          {bots
            .filter((bot) => (bot.skill?.label ?? 'Not rated') === grade)
            .map((bot) => (
              <option key={bot.name} value={bot.name}>
                {bot.name}
                {rated && bot.skill?.rating != null && ` ${bot.skill.rating}`}
              </option>
            ))}
        </optgroup>
      ))}
    </Select>
  );
}
