import { useEffect, useRef } from 'react';
import { registerAccountHeader, type AccountHeaderElement } from '@danteb/accounts-client/header';
import { accounts } from '@/lib/accounts';

/** The bar's own links are small. It has no setting for that, but its root is open. */
const THUMBS = '@media (any-pointer: coarse) { a, button, .primary { display: inline-flex; align-items: center; min-height: 44px; } nav a:not(.primary) { padding-inline: 4px; } }';

/** Who is signed in, and how to change that. The same in all the games. */
export default function AccountHeader() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accounts || !host.current) return;
    registerAccountHeader();
    const element = document.createElement('accounts-header') as AccountHeaderElement;
    element.client = accounts;
    host.current.append(element);
    const style = document.createElement('style');
    style.textContent = THUMBS;
    element.shadowRoot?.append(style);
    return () => {
      element.client = null;
      element.remove();
    };
  }, []);
  return accounts && <div ref={host} className="mb-5" />;
}
