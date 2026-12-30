import { useId, useSyncExternalStore } from 'react';
import { useAccount } from '@danteb/accounts-react';
import { Button } from '@/components/ui/button';
import { accounts } from '@/lib/accounts';
import { claimGames, dropUnclaimed, unclaimedCount, watchWaiting } from '@/lib/local-history';

export interface Unclaimed {
  /** The full account to ask. */
  account: string;
  count: number;
}

/** Finished games that may belong to whoever is connected now. */
export const useUnclaimed: () => Unclaimed | null = accounts
  ? function useUnclaimedGames() {
      const { account, status } = useAccount();
      const count = useSyncExternalStore(watchWaiting, unclaimedCount);
      return count > 0 && status === 'ready' && account?.kind === 'full' ? { account: account.id, count } : null;
    }
  : () => null;

/** Asks whose they are. Takes room of its own, so it never covers anything. */
export default function HistoryPrompt({ unclaimed, onAnswer }: { unclaimed: Unclaimed | null; onAnswer: () => void }) {
  const id = useId();
  const answer = (action: () => void) => () => {
    action();
    onAnswer();
  };
  return (
    <div
      className={
        unclaimed
          ? 'flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b bg-card pt-[max(0.25rem,env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-1 pl-[max(0.75rem,env(safe-area-inset-left))]'
          : undefined
      }
    >
      {/* Always there, so that a screen reader hears the question arrive. */}
      <p id={id} role="status" className="text-sm font-semibold">
        {unclaimed && (unclaimed.count === 1 ? 'Add this game to your history?' : `Add ${unclaimed.count} finished games to your history?`)}
      </p>
      {unclaimed && (
        <div className="flex gap-2">
          <Button size="sm" aria-describedby={id} onClick={answer(() => claimGames(unclaimed.account))}>
            Add
          </Button>
          <Button size="sm" variant="ghost" aria-describedby={id} onClick={answer(dropUnclaimed)}>
            Don't add
          </Button>
        </div>
      )}
    </div>
  );
}
