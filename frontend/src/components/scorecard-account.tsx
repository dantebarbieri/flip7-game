import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2, Share2 } from 'lucide-react';
import { accountErrorMessage, type ManualClaimLink, type ManualGame as StoredGame, type ManualSeatStatus } from '@danteb/accounts-client';
import { copyLink, hasShareSheet, openShareSheet } from '@danteb/accounts-client/replay-share';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/field';
import { accounts, useIdentity } from '@/lib/accounts';
import type { ManualGame, SavedToAccount } from '@/lib/manual-scorecard';
import { shareScorecard } from '@/lib/share-scorecard';
import { makeClaimLinks, needsResave, revokeClaimLinks, saveToAccount, seatStatus } from '@/lib/scorecard-accounts';

/** How long to wait after an edit before saving the sheet again. */
export const RESAVE_DELAY = 1200;

const SEAT_STATUS: Record<ManualSeatStatus, string> = {
  recorder: 'You',
  claimed: 'Added to their history',
  link_pending: 'Link sent',
  open: 'No link yet',
};

const box = 'mt-4 rounded-2xl border bg-card p-4 sm:p-5';

/**
 * Saving a finished scorecard to the signed-in account, and links for the
 * other players. The scorecard works the same without any of it.
 */
export default function ScorecardAccount({ game, onSaved }: { game: ManualGame; onSaved: (saved: SavedToAccount) => void }) {
  const { account, pending, down } = useIdentity();
  if (!accounts || pending) return null;
  const savedHere = !!account && game.account?.accountId === account.id;
  if (!game.result) {
    return savedHere ? <p className="mt-3 px-2 text-sm text-muted-foreground sm:px-0">Saved to your account. Your changes are saved there once the game is finished again.</p> : null;
  }
  if (down && !account) {
    return <p className="mt-3 px-2 text-sm text-muted-foreground sm:px-0">Accounts is not answering. This scorecard is kept in this browser.</p>;
  }
  if (!account) {
    return (
      <section aria-label="Save to an account" className={box}>
        <p className="text-sm text-muted-foreground">Sign in to keep this game in your history and send it to the other players.</p>
        <Button asChild className="mt-3" variant="secondary">
          <a href={accounts.loginUrl()}>Sign in</a>
        </Button>
      </section>
    );
  }
  if (account.kind !== 'full') {
    return (
      <section aria-label="Save to an account" className={box}>
        <p className="text-sm text-muted-foreground">Only saved accounts keep a history. Save yours to keep this game.</p>
        <Button asChild className="mt-3" variant="secondary">
          <a href={accounts.loginUrl('upgrade')}>Save your account first</a>
        </Button>
      </section>
    );
  }
  return <SaveGame game={game} accountId={account.id} onSaved={onSaved} />;
}

function SaveGame({ game, accountId, onSaved }: { game: ManualGame; accountId: string; onSaved: (saved: SavedToAccount) => void }) {
  const client = accounts!;
  const saved = game.account?.accountId === accountId ? game.account : undefined;
  const [seat, setSeat] = useState<string | null>(saved?.recorderSeat ?? null);
  const [busy, setBusy] = useState<'save' | 'links' | 'revoke'>();
  const [error, setError] = useState<string>();
  const [stored, setStored] = useState<StoredGame>();
  const [links, setLinks] = useState<ManualClaimLink[]>([]);
  /** A version that was refused, so it is not sent again and again. */
  const refused = useRef<string>(undefined);
  const latest = useRef(game);
  latest.current = game;

  const save = async (recorderSeat: string | null) => {
    const sheet = latest.current;
    setBusy('save');
    setError(undefined);
    try {
      const result = await saveToAccount(client, sheet, recorderSeat, accountId);
      setStored(result.stored);
      onSaved(result.account);
    } catch (e) {
      refused.current = sheet.updatedAt;
      setError(accountErrorMessage(e));
    } finally {
      setBusy(undefined);
    }
  };

  // Keeps the account's copy the same as this one after every edit.
  const stale = needsResave(game, accountId) && refused.current !== game.updatedAt;
  useEffect(() => {
    if (!stale || busy) return;
    const timer = setTimeout(() => void save(latest.current.account?.recorderSeat ?? seat), RESAVE_DELAY);
    return () => clearTimeout(timer);
  }, [stale, busy, game.updatedAt]);

  // Who has claimed a seat, for a game saved before this visit.
  useEffect(() => {
    if (!saved || stored) return;
    let live = true;
    seatStatus(client, game.id).then(
      (g) => live && setStored(g),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [!!saved]);

  const refresh = () =>
    seatStatus(client, game.id).then(
      (g) => setStored(g),
      () => {},
    );

  const sendLinks = async () => {
    setBusy('links');
    setError(undefined);
    try {
      setLinks((await makeClaimLinks(client, game.id)).links);
      await refresh();
    } catch (e) {
      setError(accountErrorMessage(e));
    } finally {
      setBusy(undefined);
    }
  };

  const revoke = async () => {
    setBusy('revoke');
    setError(undefined);
    try {
      await revokeClaimLinks(client, game.id);
      setLinks([]);
      await refresh();
    } catch (e) {
      setError(accountErrorMessage(e));
    } finally {
      setBusy(undefined);
    }
  };

  const status = (seatId: string) => stored?.players.find((p) => p.seat_id === seatId)?.status;
  const pendingLinks = stored?.players.some((p) => p.status === 'link_pending');

  return (
    <section aria-labelledby="save-to-account" className={box}>
      <h2 id="save-to-account" className="font-display text-xl">
        Your history
      </h2>
      <label className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        I was
        <Select
          value={seat ?? ''}
          disabled={busy === 'save'}
          onChange={(e) => {
            const next = e.target.value || null;
            setSeat(next);
            if (saved) void save(next);
          }}
        >
          <option value="">not playing, only keeping score</option>
          {game.players.map((p) => (
            <option key={p.seatId} value={p.seatId}>
              {p.name}
            </option>
          ))}
        </Select>
      </label>
      {saved ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm font-semibold" aria-live="polite">
          <Check className="size-4 text-emerald-600" /> {busy === 'save' || stale ? 'Saving changes…' : 'Saved to your account'}
        </p>
      ) : (
        <Button className="mt-3" disabled={busy === 'save'} onClick={() => void save(seat)}>
          {busy === 'save' ? 'Saving…' : 'Save to my account'}
        </Button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error} This scorecard is still kept in this browser.
        </p>
      )}
      {saved && (
        <div className="mt-4 border-t pt-3">
          <p className="text-sm text-muted-foreground">Share the scorecard to look at, or send one link where every player picks their name and keeps the game.</p>
          <Button variant="secondary" className="mt-3" onClick={(e) => void shareScorecard(saved.historyId, e.currentTarget).then(refresh)}>
            <Share2 /> Share
          </Button>
          <p className="mt-4 text-sm text-muted-foreground">Or send each player a link of their own. Each works once.</p>
          {stored && (
            <ul className="mt-2 space-y-1 text-sm">
              {game.players.map((p) => {
                const s = status(p.seatId);
                return s ? (
                  <li key={p.seatId} className="flex gap-2">
                    <span className="mr-auto font-semibold">{p.name}</span>
                    <span className="text-muted-foreground">{SEAT_STATUS[s]}</span>
                  </li>
                ) : null;
              })}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" disabled={!!busy} onClick={() => void sendLinks()}>
              <Link2 /> {links.length ? 'Make new links' : 'Send links to the other players'}
            </Button>
            {(links.length > 0 || pendingLinks) && (
              <Button variant="ghost" disabled={!!busy} onClick={() => void revoke()}>
                Turn off the links
              </Button>
            )}
          </div>
          {links.length > 0 && (
            <ul className="mt-3 space-y-3">
              {links.map((link) => (
                <ClaimLink key={link.seat_id} link={link} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function ClaimLink({ link }: { link: ManualClaimLink }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <li>
      <p className="text-sm font-semibold">For {link.name}</p>
      <div className="mt-1 flex gap-1">
        <Input ref={field} readOnly value={link.url} aria-label={`Link for ${link.name}`} className="flex-1 text-xs" onFocus={(e) => e.target.select()} />
        <Button variant="secondary" size="sm" aria-label={`Copy the link for ${link.name}`} onClick={() => void copyLink(link.url, field.current).then(setCopied)}>
          {copied ? <Check /> : <Copy />}
        </Button>
        {hasShareSheet() && (
          <Button variant="secondary" size="sm" aria-label={`Share the link for ${link.name}`} onClick={() => void openShareSheet(link.url, 'Flip 7 game')}>
            <Share2 />
          </Button>
        )}
      </div>
    </li>
  );
}
