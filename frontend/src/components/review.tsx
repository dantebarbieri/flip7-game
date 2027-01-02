import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, CircleAlert, CircleCheck, Diamond, Equal, Flame, OctagonX, X } from 'lucide-react';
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

type Choice = SeatReview['choices'][number];
type Grade = Choice['grade'];
const grades = {
  Brilliant: [Diamond, 'text-teal-700 dark:text-teal-300'],
  Great: [Flame, 'text-blue-700 dark:text-blue-300'],
  Best: [CircleCheck, 'text-green-700 dark:text-green-300'],
  Close: [Equal, 'text-muted-foreground'],
  Inaccuracy: [CircleAlert, 'text-yellow-800 dark:text-yellow-300'],
  Mistake: [AlertTriangle, 'text-orange-700 dark:text-orange-300'],
  Blunder: [OctagonX, 'text-red-700 dark:text-red-300'],
} as const satisfies Record<Grade, readonly [typeof Diamond, string]>;
const cards = { freeze: 'Freeze', second: 'Second Chance', flip3: 'Flip Three' };
const percent = (value: number) => `${(100 * value).toFixed(1)}%`;
const matches = ({ played, grandmaster }: Choice) => played.type === 'ChooseTarget'
  ? grandmaster?.type === 'ChooseTarget' && played.target === grandmaster.target
  : played.type === grandmaster?.type;

function Mark({ grade }: { grade: Grade }) {
  const [Icon, color] = grades[grade];
  return <span className={`inline-flex items-center gap-1 font-semibold ${color}`}><Icon className="size-4" aria-hidden />{grade}</span>;
}

function playLabel(choice: Choice, names: string[], move: PlayerAction = choice.played) {
  return move.type === 'ChooseTarget' ? `${choice.card ? cards[choice.card] : 'Target'} → ${names[move.target]}` : move.type;
}

function explanation(choice: Choice, names: string[]) {
  if (!choice.clear) return 'Too close to call.';
  const margin = (100 * Math.abs(choice.gap)).toFixed(1);
  const best = choice.alternatives.reduce((a, b) => a[1] > b[1] ? a : b)[0];
  return choice.gap > 0
    ? `${playLabel(choice, names, best)} was ahead by ${margin} percentage points.`
    : `Ahead of the next choice by ${margin} percentage points.`;
}

function Details({ choice: c, names, inline = false }: { choice: Choice; names: string[]; inline?: boolean }) {
  return <div className="space-y-1 text-sm">
    {!inline && <p>{explanation(c, names)}</p>}
    {c.grade === 'Brilliant' && <p>Both Banker and Accountant would have missed this play.</p>}
    {c.grandmaster && <p>Grandmaster would play: {playLabel(c, names, c.grandmaster)} · {matches(c) ? 'Same choice' : 'Different choice'}</p>}
    <p className="text-muted-foreground">{c.card
      ? { freeze: 'Freezing banks that line and stops further draws.', flip3: 'Three draws can build a small line or bust a crowded one.', second: 'A spare protects its recipient from a duplicate.' }[c.card]
      : `Stay: bank ${c.points} points. Hit: ${percent(c.risk)} immediate bust risk.`}</p>
    <p className="tabular-nums">Win chance: {c.alternatives.toSorted((a,b) => b[1]-a[1]).map(([move,p]) => `${playLabel(c,names,move)} ${percent(p)}`).join(' · ')}</p>
  </div>;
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
  position?: number;
}

// A choice at step k is made at replay position k - 1, before the result is visible.
export function insightAt(choices: Choice[], position: number) {
  const index = choices.findIndex(c => c.step === position + 1);
  const previous = choices.findLast(c => c.step < position + 1);
  const next = choices.find(c => c.step > position + 1);
  return { current: choices[index], previous, next, index };
}

function Insight({ choices, position, names, onJump, onClose, filter }: {
  choices: Choice[]; position: number; names: string[]; filter: Grade | null;
  onJump: Props['onJump']; onClose: Props['onClose'];
}) {
  const { current, previous, next, index } = insightAt(choices, position);
  return <section aria-label="Replay insights" className="max-h-[32dvh] shrink-0 overflow-y-auto rounded-xl border bg-card px-3 py-1 text-sm wrap-anywhere">
    <div className="flex flex-wrap items-center gap-1">
      <Button size="icon" variant="ghost" aria-label="Previous insight" disabled={!previous} onClick={() => previous && onJump(previous.step)}><ArrowLeft /></Button>
      <span className="mr-auto text-xs tabular-nums">{filter ?? 'Insights'} · {current ? `${index+1} / ` : ''}{choices.length}</span>
      <Button size="sm" variant="secondary" disabled={!next} onClick={() => next && onJump(next.step)}>Next insight <ArrowRight /></Button>
      <Button size="icon" variant="ghost" aria-label="Hide insights" onClick={onClose}><X /></Button>
    </div>
    <div aria-live="polite" className="pb-1">
      {current ? <>
        <div className="flex flex-wrap items-center gap-x-2"><Mark grade={current.grade} /><strong>Move {current.step} · {playLabel(current,names)}</strong></div>
        <details key={current.step}><summary className="cursor-pointer text-xs">{explanation(current,names)}</summary><Details choice={current} names={names} inline /></details>
      </> : !choices.length ? 'No decisions to compare for this seat.' : 'Use the arrows to jump to a reviewed decision.'}
    </div>
  </section>;
}

export default function ReviewDialog({ record, owner, seat, bots, left, onSeat, onClose, onJump, position }: Props) {
  const [results, setResults] = useState<SeatReview[] | null>();
  const [filter, setFilter] = useState<{ seat: number; grade: Grade } | null>(null);
  const active = filter?.seat === seat ? filter.grade : null;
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
  const choices = result?.choices ?? [];
  const compared = choices.filter(c => c.grandmaster);
  const matched = compared.filter(matches).length;
  const shown = active ? choices.filter(c => c.grade === active) : choices;
  const missed = choices.reduce((sum,c) => sum + Math.max(0,c.gap),0) / choices.length;
  const sameEstimate = estimate && results?.some((r,i) => i !== seat && !left?.includes(i) && r.estimate?.[0] === estimate[0]);
  if (position !== undefined && result) return <Insight choices={shown} position={position} names={record.names} filter={active} onJump={onJump} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title="Decision review">
      <div className="space-y-3 text-sm wrap-anywhere">
        <Select aria-label="Review seat" value={seat} onChange={(e) => { setFilter(null); onSeat(Number(e.target.value)); }}>
          {record.names.map((name, i) => <option key={i} value={i}>{name}{bots?.[i] && bots[i] !== name && ` · ${bots[i]}`}</option>)}
        </Select>
        {!result ? <p role="status">{results === null ? 'This game could not be reviewed.' : 'Comparing choices on shuffled decks…'}</p> : <>
          <section className="space-y-1 rounded-xl bg-muted p-3 tabular-nums">
            <h3 className="font-semibold">{choices.length} decisions · {estimate ? `~${estimate[0]} Elo (${estimate[1]}–${estimate[2]})` : mixed ? 'Bot takeover' : 'No Elo estimate'}</h3>
            {!!choices.length && <p>Avg. win chance missed: <strong>{(missed*100).toFixed(2)} percentage points</strong></p>}
            {sameEstimate && <p className="text-xs">Another seat has the same rounded estimate. One game can’t establish equal skill.</p>}
            {compared.length > 0 && <div><strong>Grandmaster agreement: {percent(matched / compared.length)}</strong> <span className="text-xs">Matched {matched} of {compared.length} eligible decisions.</span></div>}
            <p><strong>Draw luck</strong> · {result.hits ? `${result.busts} busts on ${result.hits} hits · ${result.expected_busts.toFixed(1)} expected` : 'No voluntary hits'}</p>
          </section>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Filter decisions">
            {(Object.keys(grades) as Grade[]).map(grade => {
              const n = choices.filter(c => c.grade === grade).length;
              return <Button key={grade} aria-label={`${grade} ${n}`} size="sm" variant={active === grade ? 'secondary' : 'outline'} className="h-auto min-h-10 min-w-0 justify-between gap-1 whitespace-normal px-2 text-xs" disabled={!n} aria-pressed={active === grade} onClick={() => setFilter(active === grade ? null : {seat,grade})}><Mark grade={grade} /><strong>{n}</strong></Button>;
            })}
            <Button size="sm" variant="outline" className="h-auto min-h-10 whitespace-normal text-xs" aria-pressed={!active} onClick={() => setFilter(null)}>All · {choices.length}</Button>
          </div>
          {!!shown.length && <Button className="w-full" onClick={() => onJump(shown[0]!.step)}>{active ? `Review: ${active}` : 'Review all moves'} <ArrowRight /></Button>}
          <details className="text-muted-foreground">
            <summary className="cursor-pointer font-semibold">How to read this review</summary>
            <p>Each option faces the same 128 imagined decks, using cards visible at the time. Close means the difference was small or uncertain. Forced moves are skipped.</p>
            <p>Clear leads earn Best. Great needs a lead of 2 percentage points (pp) and a choice Banker or Accountant missed. Brilliant needs at least 5 pp and both bots to miss it. A clear shortfall is an Inaccuracy, a Mistake from 2 pp, or a Blunder from 5 pp.</p>
            <p>One-game Elo uses nine bots, average missed win chance and the smallest score banked. The estimate rounds to tens; the rough range is at least ±100. It takes 12 choices over four rounds and five clear calls. Timed games may include automatic choices. {compared.length > 0 && 'Grandmaster agreement is separate. '}Official ratings stay unchanged.</p>
          </details>
          {shown.map(c => <section key={c.step} className="border-t pt-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <Mark grade={c.grade} /><Button size="sm" variant="secondary" onClick={() => onJump(c.step)}>See move {c.step}</Button>
            </div>
            <details><summary className="cursor-pointer py-1 font-semibold">Round {c.round} · {playLabel(c,record.names)}</summary>
              <Details choice={c} names={record.names} />
            </details>
          </section>)}
        </>}
      </div>
    </Dialog>
  );
}
