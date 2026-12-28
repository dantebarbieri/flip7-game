import { LayoutGroup } from 'motion/react';
import type { PlayerAction } from '@/types';
import type { TableState } from '@/lib/table-state';
import BustMeter from '@/components/bust-meter';
import PlayerPanel, { type PanelLayout } from '@/components/player-panel';
import Stage from '@/components/stage';
import { Button } from '@/components/ui/button';
import { useIsWide } from '@/hooks/use-is-wide';
import { cn } from '@/lib/utils';

interface GameTableProps {
  /** Spread out over the height of the window. */
  tall?: boolean;
  state: TableState;
  /** Seat shown at the bottom. */
  me: number;
  /** Text for the live region. */
  message?: string;
  showOdds?: boolean;
  onAction?: (action: PlayerAction) => void;
}

/**
 * The whole table. Wide screens seat everyone around it, clockwise from the
 * bottom; narrow ones list opponents in turn order above the stage.
 */
export default function GameTable({ state, me, message, showOdds, tall, onAction }: GameTableProps) {
  const wide = useIsWide();
  const { players, needed, staged } = state;
  const others = players.map((_, i) => (me + 1 + i) % players.length).slice(0, -1);
  const best = Math.max(...players.map((p) => p.total));
  const target = needed?.type === 'ChooseTarget' && needed.player === me ? needed : undefined;
  const current = staged?.player ?? (needed && 'player' in needed ? needed.player : undefined);

  const panel = (seat: number, layout: PanelLayout) => (
    <PlayerPanel
      key={seat}
      player={players[seat]!}
      layout={layout}
      isDealer={state.dealer === seat}
      isCurrent={current === seat}
      isLeader={best > 0 && players[seat]!.total === best}
      targetFor={target?.options.includes(seat) ? target.card : undefined}
      onTarget={() => onAction?.({ type: 'ChooseTarget', target: seat })}
    />
  );

  const mine = players[me]!;
  const myTurn = needed?.type === 'HitOrStay' && needed.player === me;
  const controls = (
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
      {showOdds && <div className="h-7">{mine.odds && mine.status === 'active' && <BustMeter odds={mine.odds} />}</div>}
    </div>
  );
  const live = (
    <p className="sr-only" aria-live="polite">
      {message}
    </p>
  );

  if (!wide) {
    return (
      <LayoutGroup>
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">{others.map((seat) => panel(seat, 'row'))}</div>
          <Stage state={state} size={others.length > 5 ? 'ml' : 'lg'} deckSize={others.length > 5 ? 'sm' : 'md'} />
          {panel(me, 'main')}
          {/* Always within reach, even when eight players do not fit. */}
          <div className="sticky bottom-0 z-20 -mx-2 bg-background/90 px-2 pt-1 pb-2 backdrop-blur-sm">{controls}</div>
          {live}
        </div>
      </LayoutGroup>
    );
  }
  const left = others.slice(0, Math.ceil(others.length / 2));
  const right = others.slice(left.length);
  return (
    <LayoutGroup>
      <div
        className={cn(
          'grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)] gap-5',
          tall && 'min-h-[calc(100dvh-8.5rem)]',
        )}
      >
        <div className="flex flex-col-reverse justify-center gap-4">{left.map((seat) => panel(seat, 'tile'))}</div>
        <div className="flex flex-col justify-between gap-5">
          <div className="flex flex-1 flex-col justify-center py-4">
            <Stage state={state} size="xl" deckSize="lg" />
          </div>
          {panel(me, 'main')}
          {controls}
        </div>
        <div className="flex flex-col justify-center gap-4">{right.map((seat) => panel(seat, 'tile'))}</div>
        {live}
      </div>
    </LayoutGroup>
  );
}
