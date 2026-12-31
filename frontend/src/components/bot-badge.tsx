import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Popover } from 'radix-ui';
import { Bot } from 'lucide-react';
import { findBot, grade } from '@/lib/bots';
import { cn } from '@/lib/utils';

/** Time to move the mouse from the badge into the bubble. */
const LINGER = 150;
/** Closes the bubble that is open: there is never more than one. */
let closeOther: (() => void) | undefined;

interface LookProps {
  /** Only the icon, where there is no room for the word. */
  icon?: boolean;
  className?: string;
}

/** The badge as a plain label, for inside something that is a button itself. */
export function BotLabel({ icon, className }: LookProps) {
  return icon ? (
    <Bot className={cn('size-3 shrink-0 text-muted-foreground', className)} aria-label="Bot" />
  ) : (
    <span className={cn('shrink-0 rounded bg-muted px-1 text-xs leading-4 font-semibold text-muted-foreground', className)}>Bot</span>
  );
}

/** Marks a bot, and says in a bubble which one it is and how it plays. */
export default function BotBadge({ name, bot, left, side = 'bottom', hit, icon, className }: LookProps & {
  /** Of the player. */
  name: string;
  /** Its strategy. */
  bot: string;
  /** It plays for the person of that name, who left. */
  left?: boolean;
  side?: 'top' | 'bottom';
  /** Where a finger can press, if not evenly around the badge. */
  hit?: string;
}) {
  // One opened by the mouse passing over it closes when the mouse leaves.
  const [open, setOpen] = useState<false | 'hover' | 'pressed'>(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Just closed under the mouse, which has to leave before it opens it again. */
  const quiet = useRef(false);
  const close = useCallback(() => {
    quiet.current = true;
    setOpen(false);
  }, []);

  const stay = () => clearTimeout(timer.current);
  const leave = () => {
    stay();
    timer.current = setTimeout(() => setOpen((now) => (now === 'hover' ? false : now)), LINGER);
  };
  useEffect(() => stay, []);

  const shown = !!open;
  useEffect(() => {
    if (!shown) return;
    closeOther?.();
    closeOther = close;
    const press = ({ target }: Event) => {
      if (!button.current?.contains(target as Node) && !bubble.current?.contains(target as Node)) close();
    };
    const scroll = ({ target }: Event) => {
      if ((target as Node).contains(button.current)) close();
    };
    // Safari can leave a button without the focus going anywhere.
    const tab = ({ key }: KeyboardEvent) => key === 'Tab' && close();
    document.addEventListener('keydown', tab);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('scroll', scroll, true);
    return () => {
      if (closeOther === close) closeOther = undefined;
      document.removeEventListener('keydown', tab);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [close, shown]);

  // On a phone on its side, Hit and Stay are beside the opponents: keep off them.
  const column = shown && button.current?.closest('[data-opponents]')?.getBoundingClientRect().right;
  const edge = column ? Math.max(8, window.innerWidth - column) : 8;

  const known = findBot(bot);
  const you = name === 'You';
  return (
    <Popover.Root open={shown} onOpenChange={(next) => !next && close()}>
      <Popover.Trigger
        ref={button}
        data-bot-badge
        aria-label={you ? `A bot plays for you: ${bot}` : `${name} is a bot: ${bot}`}
        aria-haspopup={undefined}
        aria-controls={shown ? id : undefined}
        aria-describedby={shown ? id : undefined}
        className={cn(
          'inline-flex shrink-0 cursor-pointer rounded outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring dark:hover:brightness-125',
          !hit && 'relative',
          className,
        )}
        onPointerEnter={(e) => {
          quiet.current = false;
          if (e.pointerType === 'mouse') stay();
        }}
        onPointerMove={(e) => {
          // A page that scrolls or changes under a still mouse is nobody pointing at it.
          if (e.pointerType === 'mouse' && !quiet.current && (e.movementX || e.movementY)) setOpen((now) => now || 'hover');
        }}
        onPointerLeave={(e) => e.pointerType === 'mouse' && leave()}
        onClick={(e) => {
          // Instead of what the popover would do: a click keeps open what the mouse opened.
          e.preventDefault();
          // Safari does not, and the table would then give the focus to Hit, closing the bubble.
          e.currentTarget.focus({ preventScroll: true });
          if (open === 'pressed') close();
          else setOpen('pressed');
        }}
      >
        <BotLabel icon={icon} />
        <span data-hit className={cn('absolute hidden any-pointer-coarse:block', hit ?? 'top-1/2 left-1/2 h-11 w-[max(2.75rem,100%)] -translate-1/2')} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={bubble}
          id={id}
          role="tooltip"
          data-bubble
          side={side}
          align="start"
          alignOffset={-12}
          sideOffset={6}
          collisionPadding={{ top: 8, bottom: 8, left: 8, right: edge }}
          className="z-60 max-h-(--radix-popover-content-available-height) w-max max-w-[min(17rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border border-ring bg-card px-3 py-2 text-left text-sm leading-snug wrap-anywhere text-card-foreground shadow-lg"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerEnter={stay}
          onPointerLeave={(e) => e.pointerType === 'mouse' && leave()}
          // The focus stays on the badge.
          onMouseDown={(e) => e.preventDefault()}
          // It can lie over part of what opened it, where a second tap should close it.
          onClick={close}
        >
          <p>
            <span className="font-bold">{bot}</span>
            {known && <span className="ml-2 inline-block text-xs font-semibold text-muted-foreground">{grade(known)}</span>}
          </p>
          {known && <p className="mt-0.5">{known.summary}</p>}
          {left && <p className="mt-0.5 font-semibold">{you ? 'Playing for you, because you left.' : `Playing for ${name}, who left.`}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
