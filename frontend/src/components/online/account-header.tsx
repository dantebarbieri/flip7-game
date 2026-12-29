import { useEffect, useRef } from 'react';
import { registerAccountHeader, type AccountHeaderElement } from '@danteb/accounts-client/header';
import { accounts } from '@/lib/accounts';

/** Who is signed in, and how to change that. The same in all the games. */
export default function AccountHeader() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accounts || !host.current) return;
    registerAccountHeader();
    const element = document.createElement('accounts-header') as AccountHeaderElement;
    element.client = accounts;
    host.current.append(element);
    return () => {
      element.client = null;
      element.remove();
    };
  }, []);
  return accounts && <div ref={host} className="account-header mb-5" />;
}
