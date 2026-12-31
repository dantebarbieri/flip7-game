import { useEffect } from 'react';
import { useAccount } from '@danteb/accounts-react';
import { accountConnected, flushReports } from '@/lib/local-history';

/** Hands in games that could not be reported when they ended. Only with accounts. */
export default function HistorySync() {
  const { account, status } = useAccount();
  const { id, kind } = account ?? {};
  const ready = status === 'ready';
  // Not on every change of the account: only when it connects.
  useEffect(() => {
    if (ready) accountConnected(id && kind ? { id, kind } : null);
  }, [id, kind, ready]);
  useEffect(() => {
    if (!id) return;
    const flush = () => void (document.visibilityState === 'visible' && flushReports());
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, [id]);
  return null;
}
