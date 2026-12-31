import { useState, useSyncExternalStore } from 'react';
import { useAccount } from '@danteb/accounts-react';
import { waitingFor, watchWaiting } from '@/lib/local-history';

/** Says that a finished game is not in the history yet. Only with accounts. */
export default function HistoryNote({ game }: { game: string }) {
  const { account, status } = useAccount();
  const owner = useSyncExternalStore(watchWaiting, () => waitingFor(game));
  // Once there is a note its room stays, or the buttons would move.
  const [room, setRoom] = useState(false);
  if (owner && !room) setRoom(true);
  if (!room) return null;
  const mine = !account || account.kind !== 'full' || account.id === owner;
  const signedOut = !account && status === 'ready';
  const shown = !!owner && mine && (signedOut || (status !== 'ready' && status !== 'connecting'));
  return (
    <p role="status" className="mt-3 text-center text-sm text-balance text-muted-foreground">
      <span style={{ visibility: shown ? undefined : 'hidden' }}>
        This game is waiting to be added to your history. It will be sent when {signedOut ? 'you sign in' : 'your account connects'}.
      </span>
    </p>
  );
}
