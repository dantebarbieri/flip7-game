import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LayoutGroup } from 'motion/react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { ActionNeeded, PlayerAction } from '@/types';
import { ACTION_STYLES } from '@/lib/cards';
import type { TableState } from '@/lib/table-state';
import { CONTROLS, LARGE_TEXT, tableLayout, type PanelLayout } from '@/lib/layout';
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
  /** The bot in each seat. */
  bots?: (string | null)[];
  /** Seats where a bot plays for a person who left. */
  left?: number[];
  /** Seats of people who lost their connection. */
  away?: number[];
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
    <div className="space-y-1.5">
      {/* Hit on the right, under a right thumb: it is pressed far more often than Stay. */}
      <div className="grid grid-cols-2 gap-2">
        <Button
          size="lg"
          variant="secondary"
          className="h-auto min-h-13 flex-col gap-0 rounded-xl px-2 font-display text-lg leading-tight whitespace-normal"
          disabled={!myTurn || !needed.can_stay}
          onClick={() => onAction?.({ type: 'Stay' })}
        >
          Stay
          <span className="font-sans text-xs font-semibold">
            {myTurn && !needed.can_stay ? 'You need a card first' : `Bank ${mine.score.total}`}
          </span>
        </Button>
        <Button
          size="lg"
          className="h-auto min-h-13 rounded-xl font-display text-lg"
          disabled={!myTurn}
          onClick={() => onAction?.({ type: 'Hit' })}
        >
          Hit
        </Button>
      </div>
      <div data-minor className="min-h-11">{showOdds && odds ? <BustMeter odds={odds} /> : aside}</div>
    </div>
  );
}

/**
 * Everyone who may be chosen, near the thumb. On a phone the opponents can be
 * out of reach at the top, or scrolled out of sight.
 */
function TargetPicker({ state, target, me, large, onAction }: {
  state: TableState;
  target: Extract<ActionNeeded, { type: 'ChooseTarget' }>;
  me: number;
  /** Large text: fewer in a row. */
  large: boolean;
  onAction?: (action: PlayerAction) => void;
}) {
  const card = ACTION_STYLES[target.card].name;
  const seats = state.players.map((_, i) => (me + 1 + i) % state.players.length).filter((seat) => target.options.includes(seat));
  return (
    <div
      role="group"
      aria-label={`Who gets ${card}?`}
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(${large ? 2 : seats.length <= 3 ? seats.length : Math.ceil(seats.length / 2)}, minmax(0, 1fr))` }}
    >
      {seats.map((seat) => {
        const player = state.players[seat]!;
        return (
          <Button
            key={seat}
            variant="secondary"
            className="h-11 min-w-0 flex-col gap-0 rounded-lg border border-ring px-0.5 py-0 leading-tight"
            aria-label={`${card}: choose ${player.name}`}
            onClick={() => onAction?.({ type: 'ChooseTarget', target: seat })}
          >
            <span className="w-full shrink-0 truncate text-xs leading-4.5 font-bold">{player.name}</span>
            <span className="text-xs font-semibold tracking-tight text-muted-foreground tabular-nums">
              {seats.length <= 4 && !large ? `${player.score.total} now, ${player.total} pts` : `+${player.score.total} · ${player.total}`}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

/** How many panels of a scrolling list are out of sight, or partly so, at each end. */
function useHidden(ref: React.RefObject<HTMLElement | null>, changes: unknown) {
  const [hidden, setHidden] = useState({ up: 0, down: 0 });
  const measure = useCallback(() => {
    const list = ref.current;
    if (!list) return;
    const { scrollTop, clientHeight, scrollHeight } = list;
    const panels = [...list.querySelectorAll<HTMLElement>('[data-seat]')];
    const up = scrollTop > 2 ? panels.filter((p) => p.offsetTop < scrollTop - 2).length : 0;
    const down = scrollTop + clientHeight < scrollHeight - 2 ? panels.filter((p) => p.offsetTop + p.offsetHeight > scrollTop + clientHeight + 2).length : 0;
    setHidden((old) => (old.up === up && old.down === down ? old : { up, down }));
  }, [ref]);
  useLayoutEffect(measure, [changes, measure]);
  return [hidden, measure] as const;
}

/** Says at the edge of a list that there is more of it. */
function More({ count, up }: { count: number; up?: boolean }) {
  if (!count) return null;
  const Icon = up ? ChevronUp : ChevronDown;
  return (
    <span
      aria-hidden
      data-more
      className={cn(
        'pointer-events-none absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full border bg-card px-2 text-xs leading-4.5 font-semibold whitespace-nowrap shadow-sm',
        up ? 'top-0' : 'bottom-0',
      )}
    >
      <Icon className="size-3.5" /> {count} more
    </span>
  );
}

/** The height of whatever is below my own line, and the size of its text. */
function useControlsSize() {
  const [size, setSize] = useState({ height: 0, text: 1 });
  const watch = useCallback((element: HTMLDivElement) => {
    if (typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const height = element.offsetHeight;
      const text = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
      setSize((old) => (old.height === height && old.text === text ? old : { height, text }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [watch, size] as const;
}

/**
 * A button that is disabled or taken away drops the keyboard focus. Give it to
 * the next one that can be pressed, so a game can be played with Enter alone.
 */
function useKeptFocus() {
  const ref = useRef<HTMLDivElement>(null);
  const had = useRef(false);
  useEffect(() => {
    const track = (e: FocusEvent) => {
      const table = ref.current?.closest('[data-table]');
      had.current = !!table?.contains(e.target as Node);
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  // Whatever caused the render may have enabled a button.
  useEffect(() => {
    const now = document.activeElement;
    if (!had.current || (now && now !== document.body && !now.matches(':disabled'))) return;
    const table = ref.current?.closest('[data-table]');
    const next = ref.current?.querySelector<HTMLElement>('button:enabled:not([data-minor] *)') ?? table?.querySelector<HTMLElement>('[data-seat] > button');
    next?.focus({ preventScroll: true });
  });
  return ref;
}

/**
 * The whole table. Fills its parent, which must have a height, and sizes the
 * cards to suit. Opponents come in turn order: down the list on a phone,
 * clockwise around the table on a wide screen.
 */
export default function GameTable({ state, me, bots, left, away, message, showOdds, onAction, footer, aside }: GameTableProps) {
  // Several tables can share a page, and each has a card number 1.
  const id = useId();
  const [ref, size] = useElementSize<HTMLDivElement>();
  const { players, needed, staged } = state;
  const others = players.map((_, i) => (me + 1 + i) % players.length).slice(0, -1);
  const [watchControls, below] = useControlsSize();
  const { text } = below;
  // Always as tall as Hit and Stay with the odds, or the table would jump.
  const least = CONTROLS * text;
  const layout = tableLayout(size.width, size.height, others.length, { controls: Math.max(least, below.height), text });
  const best = Math.max(...players.map((p) => p.total));
  const target = needed?.type === 'ChooseTarget' && needed.player === me ? needed : undefined;
  const current = staged?.player ?? (needed && 'player' in needed ? needed.player : undefined);

  // When the opponents have to scroll, follow the action.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = list.current?.querySelector<HTMLElement>(`[data-seat="${current}"]`);
    if (!panel || !list.current) return;
    // Halfway, so that the edges do not cover it.
    const { scrollTop, clientHeight } = list.current;
    if (panel.offsetTop < scrollTop || panel.offsetTop + panel.offsetHeight > scrollTop + clientHeight) {
      list.current.scrollTop = panel.offsetTop - clientHeight / 2 + panel.offsetHeight / 2;
    }
  }, [current, size.width, size.height, layout.opponents, layout.stage, layout.least]);

  const [more, measure] = useHidden(list, `${size.width}x${size.height} ${layout.opponents} ${!!target}`);

  const panel = (seat: number, kind: PanelLayout) => (
    <div key={seat} data-seat={seat} className="w-full">
      <PlayerPanel
        player={players[seat]!}
        bot={bots?.[seat]}
        hasLeft={left?.includes(seat)}
        layout={kind}
        width={kind === 'main' ? layout.own : layout.panel}
        slot={layout.slot}
        text={text}
        tight={layout.tight}
        isDealer={state.dealer === seat}
        isAway={away?.includes(seat)}
        isCurrent={current === seat}
        isLeader={best > 0 && players[seat]!.total === best}
        targetFor={target?.options.includes(seat) ? target.card : undefined}
        onTarget={() => onAction?.({ type: 'ChooseTarget', target: seat })}
      />
    </div>
  );

  const controlsRef = useKeptFocus();

  const compact = layout.arrangement === 'list' || layout.arrangement === 'split';
  const stage = <Stage state={state} me={me} width={layout.stage} room={compact ? layout.panel : 560} text={text} />;
  const own = panel(me, 'main');
  const controls = (
    <div ref={controlsRef} data-controls style={{ minHeight: least }}>
      <div ref={watchControls}>
        {footer ??
          (target && compact ? (
            <TargetPicker state={state} target={target} me={me} large={text > LARGE_TEXT} onAction={onAction} />
          ) : (
            <Controls state={state} me={me} showOdds={showOdds} onAction={onAction} aside={aside} />
          ))}
      </div>
    </div>
  );
  const { opponents } = layout;

  // Only with large text or in a tiny window: otherwise all of it is on screen.
  const scrolls = size.known && layout.least > size.height;
  // Hit and Stay stay by the thumb even then, unless they would hide most of the table.
  const pinned = scrolls && Math.max(least, below.height) < size.height * 0.45;

  let body: ReactNode;
  if (compact) {
    const crowd = (
      <div className="relative flex min-h-0 shrink flex-col">
        <div
          ref={list}
          data-opponents
          onScroll={measure}
          className={cn(
            'relative flex min-h-0 shrink flex-col overflow-y-auto',
            opponents === 'slim' || opponents === 'pair' ? 'gap-0.5' : opponents === 'tile' ? 'gap-1.5' : 'gap-1',
            // Room for the target labels, which stick out at the top.
            target && 'p-0.5 pt-2',
            more.up > 0 && 'fade-up',
            more.down > 0 && 'fade-down',
          )}
        >
          {others.map((seat) => panel(seat, opponents))}
        </div>
        <More count={more.up} up />
        <More count={more.down} />
      </div>
    );
    const middle = <div className="flex flex-1 shrink-0 flex-col justify-center">{stage}</div>;
    const mine = <div className="shrink-0">{own}</div>;
    const buttons = <div className={cn('shrink-0', pinned && 'sticky bottom-0 z-20 bg-background pt-1')}>{controls}</div>;
    body =
      layout.arrangement === 'list' ? (
        <div className="mx-auto flex h-full max-w-[640px] flex-col gap-2">
          {crowd}
          {middle}
          {mine}
          {buttons}
        </div>
      ) : (
        <div className="grid h-full grid-cols-[repeat(2,minmax(0,640px))] justify-center gap-3">
          <div className="flex min-h-0 flex-col gap-2">
            {crowd}
            {middle}
          </div>
          <div className="flex min-h-0 flex-col justify-end gap-2">
            {mine}
            {buttons}
          </div>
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
    const before = others.slice(0, Math.ceil(others.length / 2));
    const after = others.slice(before.length);
    body = (
      <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)] gap-5">
        <div className="flex flex-col-reverse justify-center gap-4">{before.map((seat) => panel(seat, opponents))}</div>
        <div className="flex flex-col justify-between gap-3">
          <div className="flex flex-1 flex-col justify-center">{stage}</div>
          {own}
          {controls}
        </div>
        <div className="flex flex-col justify-center gap-4">{after.map((seat) => panel(seat, opponents))}</div>
      </div>
    );
  }

  return (
    <div ref={ref} data-table className={cn('relative h-full', scrolls && 'overflow-y-auto')}>
      {/* Starts over once the size is known, or the cards would fly to their places. */}
      <LayoutGroup key={String(size.known)} id={id}>
        <div style={{ height: scrolls ? layout.least : '100%' }}>{body}</div>
      </LayoutGroup>
      {state.flight && <ActionFlight flight={state.flight} table={ref} />}
      <p className="sr-only" aria-live="polite">
        {message}
      </p>
    </div>
  );
}
