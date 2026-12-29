import { useEffect } from 'react';
import { useIdentity } from '@/lib/accounts';
import { flushReports } from '@/lib/local-history';

/** Hands in games that could not be reported when they ended. */
export default function HistorySync() {
  const id = useIdentity().account?.id;
  useEffect(() => {
    if (!id) return;
    const flush = () => void (document.visibilityState === 'visible' && flushReports());
    flush();
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, [id]);
  return null;
}
