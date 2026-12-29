import type { ComponentProps } from 'react';
import { Select } from '@/components/ui/field';
import { allBots, grade } from '@/lib/bots';

/** Pick a bot by name and strength. */
export default function BotSelect(props: Omit<ComponentProps<typeof Select>, 'children'>) {
  return (
    <Select {...props}>
      {allBots().map((bot) => (
        <option key={bot.name} value={bot.name}>
          {bot.name} · {grade(bot)}
        </option>
      ))}
    </Select>
  );
}
