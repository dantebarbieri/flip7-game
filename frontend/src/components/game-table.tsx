import { useEffect, useId, useRef, type ReactNode } from 'react';
import { LayoutGroup } from 'motion/react';
import type { PlayerAction } from '@/types';
import type { TableState } from '@/lib/table-state';
import { tableLayout, type PanelLayout } from '@/lib/layout';
import ActionFlight from '@/components/action-flight';
import BustMeter from '@/components/bust-meter';
import PlayerPanel from '@/components/player-panel';
import Stage from '@/components/stage';
import { Button } from '@/components/ui/button';
import { useElementSize } from '@/hooks/use-element-size';
import { cn } from '@/lib/utils';

interface GameTableProps {
  state: TableState;
  /** Seat shown at the bottom. */
  me: number;
  /** Text for the live region. */
  message?: string;
  showOdds?: boolean;
  onAction?: (action: PlayerAction) => void;
  /** Shown instead of Hit and Stay. */
  footer?: ReactNode;
  /** Goes below the buttons, where the odds are on my own turn. */
  aside?: ReactNode;
}

function Controls({ state, me, showOdds, onAction, aside }: Pick<GameTableProps, 'state' | 'me' | 'showOdds' | 'onAction' | 'aside'>) {
  const { needed, staged } = state;
  const mine = state.players[me]!;
  const myTurn = needed?.type === 'HitOrStay' && needed.player === me && !!onAction;
  // The odds of the card about to be turned, or being turned right now.
  const odds = (myTurn || staged?.player === me) && mine.status === 'active' ? mine.odds : undefined;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Button
          size="lg"
          className="h-13 rounded-xl font-display text-lg"
          disabled={!myTurn}
          onClick={() => onAction?.({ type: 'Hit' })}
        >
          Hit
        </Button>
        <Button
          size="lg"
          variant="secondary"
          className="h-13 flex-col gap-0 rounded-xl font-display text-lg leading-tight"
          disabled={!myTurn || !needed.can_stay}
          onClick={() => onAction?.({ type: 'Stay' })}
        >
          Stay
          <span className="font-sans text-xs font-semibold">
            {myTurn && !needed.can_stay ? 'You need a card first' : `Bank ${mine.score.total}`}
          </span>
        </Button>
      </div>
      <div className="h-9">{showOdds && odds ? <BustMeter odds={odds} /> : aside}</div>
    </div>
  );
}

/**
 * The whole table. Fills its parent, which must have a height, and sizes the
 * cards to suit. Opponents come in turn order: down the list on a phone,
 * clockwise around the table on a wide screen.
 */
export default function GameTable({ state, me, message, showOdds, onAction, footer, aside }: GameTableProps) {
  // Several tables can share a page, and each has a card number 1.
  const id = useId();
  const [ref, size] = useElementSize<HTMLDivElement>();
  const { players, needed, staged } = state;
  const others = players.map((_, i) => (me + 1 + i) % players.length).slice(0, -1);
  const layout = tableLayout(size.width, size.height, others.length);
  const best = Math.max(...players.map((p) => p.total));
  const target = needed?.type === 'ChooseTarget' && needed.player === me ? needed : undefined;
  const current = staged?.player ?? (needed && 'player' in needed ? needed.player : undefined);

  // When the opponents have to scroll, follow the action.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = list.current?.querySelector<HTMLElement>(`[data-seat="${current}"]`);
    if (!panel || !list.current) return;
    const { scrollTop, clientHeight } = list.current;
    if (panel.offsetTop < scrollTop || panel.offsetTop + panel.offsetHeight > scrollTop + clientHeight) {
      list.current.scrollTop = panel.offsetTop - clientHeight / 2 + panel.offsetHeight / 2;
    }
  }, [current]);

  const panel = (seat: number, kind: PanelLayout) => (
    <div key={seat} data-seat={seat} className="w-full">
      <PlayerPanel
        player={players[seat]!}
        layout={kind}
        tight={layout.tight}
        isDealer={state.dealer === seat}
        isCurrent={current === seat}
        isLeader={best > 0 && players[seat]!.total === best}
        targetFor={target?.options.includes(seat) ? target.card : undefined}
        onTarget={() => onAction?.({ type: 'ChooseTarget', target: seat })}
      />
    </div>
  );

  const stage = <Stage state={state} me={me} width={layout.stage} room={layout.arrangement === 'list' ? Math.min(size.width, 640) : 560} />;
  const own = panel(me, 'main');
  const controls = footer ?? <Controls state={state} me={me} showOdds={showOdds} onAction={onAction} aside={aside} />;
  const { opponents } = layout;

  let body: ReactNode;
  if (layout.arrangement === 'list') {
    body = (
      <div className="mx-auto flex h-full max-w-[640px] flex-col gap-2">
        <div
          ref={list}
          className={cn(
            'relative flex min-h-0 shrink flex-col overflow-y-auto',
            opponents === 'slim' ? 'gap-0.5' : opponents === 'tile' ? 'gap-1.5' : 'gap-1',
            // Room for the target labels, which stick out at the top.
            target && 'p-0.5 pt-2',
          )}
        >
          {others.map((seat) => panel(seat, opponents))}
        </div>
        <div className="flex flex-1 shrink-0 flex-col justify-center">{stage}</div>
        <div className="shrink-0">{own}</div>
        <div className="shrink-0">{controls}</div>
      </div>
    );
  } else if (layout.arrangement === 'top') {
    body = (
      <div className="flex h-full flex-col justify-between gap-3">
        <div className="flex justify-center gap-5">
          {others.map((seat) => (
            <div key={seat} className="max-w-[620px] min-w-0 flex-1">
              {panel(seat, opponents)}
            </div>
          ))}
        </div>
        {stage}
        <div className="mx-auto w-full space-y-3" style={{ maxWidth: layout.own }}>
          {own}
          {controls}
        </div>
      </div>
    );
  } else {
    const left = others.slice(0, Math.ceil(others.length / 2));
    const right = others.slice(left.length);
    body = (
      <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)] gap-5">
        <div className="flex flex-col-reverse justify-center gap-4">{left.map((seat) => panel(seat, opponents))}</div>
        <div className="flex flex-col justify-between gap-3">
          <div className="flex flex-1 flex-col justify-center">{stage}</div>
          {own}
          {controls}
        </div>
        <div className="flex flex-col justify-center gap-4">{right.map((seat) => panel(seat, opponents))}</div>
      </div>
    );
  }

  return (
    <LayoutGroup id={id}>
      <div ref={ref} className="relative h-full">
        {body}
        {state.flight && <ActionFlight flight={state.flight} table={ref} />}
        <p className="sr-only" aria-live="polite">
          {message}
        </p>
      </div>
    </LayoutGroup>
  );
}
