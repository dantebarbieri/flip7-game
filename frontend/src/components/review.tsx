import { useEffect, useState } from 'react';
import Dialog from '@/components/ui/dialog';
import { Select } from '@/components/ui/field';
import { Button } from '@/components/ui/button';
import type { PlayerAction, SavedGame } from '@/types';
import type { SeatReview } from '@/lib/engine';
import { accounts } from '@/lib/accounts';

export interface ReviewOwner { owner: string; ref: string; seat: number }

export async function saveReview({ owner, ref, seat }: ReviewOwner, review: SeatReview) {
  const user = accounts?.getState().account;
  if (!accounts || user?.kind !== 'full' || user.id !== owner || !review.estimate || !review.choices.length) return;
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(ref)) return;
  const [rating, lower, upper] = review.estimate;
  await accounts.api(`/v1/me/reviews/flip7/${ref}`, {
    method: 'PUT', body: JSON.stringify({ seat, version: 'flip7-1', decisions: review.choices.length, rating, lower, upper }),
  }).catch(() => undefined);
}

interface Props {
  record: SavedGame;
  owner?: ReviewOwner;
  seat: number;
  bots?: (string | null)[];
  left?: number[];
  onSeat: (seat: number) => void;
  onClose: () => void;
  onJump: (step: number) => void;
}

const percent = (value: number) => `${(100 * value).toFixed(1)}%`;
const cards = { freeze: 'Freeze', second: 'Second Chance', flip3: 'Flip Three' };
const matches = ({ played, grandmaster }: SeatReview['choices'][number]) =>
  played.type === 'ChooseTarget'
    ? grandmaster?.type === 'ChooseTarget' && played.target === grandmaster.target
    : played.type === grandmaster?.type;

export default function ReviewDialog({ record, owner, seat, bots, left, onSeat, onClose, onJump }: Props) {
  const [results, setResults] = useState<SeatReview[] | null>();
  useEffect(() => {
    const worker = new Worker(new URL('../lib/review.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => setResults(data);
    worker.onerror = () => setResults(null);
    worker.postMessage(record);
    return () => worker.terminate();
  }, [record]);
  const result = results?.[seat];
  const mixed = left?.includes(seat);
  useEffect(() => {
    if (owner?.seat === seat && result && !mixed && !bots?.[seat]) void saveReview(owner, result);
  }, [owner, seat, result, mixed, bots]);
  const estimate = !mixed && result?.estimate;
  const compared = result?.choices.filter(c => c.grandmaster) ?? [];
  const matched = compared.filter(matches).length;
  const label = (a: PlayerAction) => a.type === 'ChooseTarget' ? record.names[a.target] : a.type;
  return (
    <Dialog open onOpenChange={onClose} title="Decision review">
      <div className="space-y-3 text-sm wrap-anywhere">
        <Select aria-label="Review seat" value={seat} onChange={(e) => onSeat(Number(e.target.value))}>
          {record.names.map((name, i) => <option key={i} value={i}>{name}{bots?.[i] && bots[i] !== name && ` · ${bots[i]}`}</option>)}
        </Select>
        {!result ? <p role="status">{results === null ? 'This game could not be reviewed.' : 'Comparing choices on shuffled decks…'}</p> : <>
          <section className="rounded-xl bg-muted p-3">
            <h3 className="font-bold">{result.choices.length} decisions · One-game estimate</h3>
            {estimate ? <p className="text-lg tabular-nums">About {estimate[0]} Elo <span className="text-sm">(rough range {estimate[1]}–{estimate[2]})</span></p>
              : <p>{mixed ? 'A bot took over this seat. No estimate.' : 'Too little comparable evidence for an Elo estimate.'}</p>}
            <p className="text-muted-foreground">This leaves official ratings unchanged.</p>
          </section>
          {compared.length > 0 && <section>
            <h3 className="font-bold">Grandmaster agreement: {percent(matched / compared.length)}</h3>
            <p>Matched {matched} of {compared.length} eligible decisions. Grandmaster sees only what was visible before each choice. A disagreement alone doesn’t mean a mistake.</p>
          </section>}
          <section>
            <h3 className="font-bold">Draw luck</h3>
            <p>{result.hits ? `${result.busts} immediate busts on ${result.hits} voluntary hits. Expected ${result.expected_busts.toFixed(1)} from the odds before each hit.` : 'No voluntary hits to compare.'}</p>
          </section>
          <details className="text-muted-foreground">
            <summary className="cursor-pointer font-semibold">How the estimates work</summary>
            <p>Each legal choice faced the same 128 imagined decks, using only cards visible up to that move. The Strategist’s rollout policy finished the round. Percentages estimate the chance of winning the game. Small or noisy differences count as close.</p>
            <p className="mt-2">We compare missed win chances and the smallest score banked by staying with nine rated bots at similar table sizes. The range reflects the spread of ratings among bots with similar games. Reshuffle uses the standard benchmark. At least 12 choices spanning four rounds and five clear calls are needed. Forced moves are skipped. Timed games may include automatic answers.</p>
          </details>
          <h3 className="font-bold">Biggest differences first</h3>
          {result.choices.toSorted((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).map((c) => {
            const ranked = c.alternatives.toSorted((a, b) => b[1] - a[1]);
            const best = label(ranked[0]![0]);
            const margin = (100 * Math.abs(c.gap)).toFixed(1);
            return (
            <section key={c.step} className="space-y-1 border-t pt-2">
              <div className="flex items-center justify-between gap-2">
                <strong>Round {c.round} · {c.card && `${cards[c.card]} → `}{label(c.played)}</strong>
                <Button size="sm" variant="secondary" onClick={() => onJump(c.step)}>See move {c.step}</Button>
              </div>
              {c.grandmaster && <p>Grandmaster would play: {c.card && `${cards[c.card]} → `}{label(c.grandmaster)} · {matches(c) ? 'Same choice' : 'Different choice'}</p>}
              <p>{!c.clear ? 'Close call.' : c.gap > 0 ? `Consider ${best}: it improved the estimated win chance by ${margin} percentage points.` : `Good choice: ${best} led the next option by ${margin} percentage points.`} {c.card
                ? { freeze: 'Freezing locks in that line and stops further draws.', flip3: 'Three draws can build a small line or bust a crowded one.', second: 'A spare protects its recipient from a duplicate.' }[c.card]
                : `Staying banks ${c.points} points. Hitting risks an immediate bust (${percent(c.risk)}).`}</p>
              <p className="text-muted-foreground tabular-nums">Win chance: {ranked.map(([a, p]) => `${label(a)} ${percent(p)}`).join(' · ')}</p>
            </section>
            );
          })}
        </>}
      </div>
    </Dialog>
  );
}
