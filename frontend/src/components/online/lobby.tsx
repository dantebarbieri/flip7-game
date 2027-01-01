import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Bot, Check, Crown, Eye, Link2, Plus, User, WifiOff, X } from 'lucide-react';
import BotBadge from '@/components/bot-badge';
import BotSelect from '@/components/bot-select';
import { Button } from '@/components/ui/button';
import { Choices, Toggle } from '@/components/ui/field';
import type { OnlineRoom } from '@/hooks/use-online-room';
import { RULES, rulesNote, type RulesName } from '@/lib/rules';
import { USUAL_BOT } from '@/lib/bots';
import { BASE } from '@/lib/paths';

const TIMERS = [
  { value: '30', label: '30 s' },
  { value: '60', label: '1 min' },
  { value: '120', label: '2 min' },
  { value: 'off', label: 'None' },
];

function Invite({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}${BASE}/rooms/${code}`;
  const share = async () => {
    // Touch screens have a sheet with everyone one might invite.
    if (window.matchMedia('(pointer: coarse)').matches && navigator.share) {
      await navigator.share({ title: 'Flip 7', text: 'Join my table', url }).catch(() => {});
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The code is there to be typed.
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-card p-4">
      <div className="mr-auto min-w-0">
        <p className="text-sm text-muted-foreground">Table code</p>
        <p className="font-display text-3xl tracking-widest" aria-label={code.split('').join(' ')}>
          {code}
        </p>
      </div>
      <Button className="h-11" onClick={share}>
        {copied ? <Check /> : <Link2 />} {copied ? 'Copied' : 'Invite'}
      </Button>
    </div>
  );
}

/** Before a game: who is playing, and how. */
export default function Lobby({ online }: { online: OnlineRoom }) {
  const navigate = useNavigate();
  const { send, seat: mine, notice } = online;
  const room = online.room!;
  const host = mine !== undefined && room.host === mine && !room.queue;
  const taken = room.seats.flatMap((seat, slot) => (seat.player_type.kind === 'Empty' ? [] : [{ seat, slot }]));
  const free = room.seats.findIndex((s) => s.player_type.kind === 'Empty');
  const eligible = taken.length === 2 && room.rules === 'Standard';
  const incompatible = !eligible && taken.some(({ seat }) => seat.player_type.kind === 'Bot' && seat.player_type.strategy === 'Grandmaster');
  const place = free >= 0 ? free : room.seats.findIndex((s) => s.player_type.kind === 'Bot');
  const hostName = room.seats[room.host]?.name;
  const timer = room.turn_timer_secs === null ? 'off' : String(room.turn_timer_secs);

  return (
    <main className="mx-auto max-w-xl px-4 pt-2">
      <div className="mb-3 flex min-h-11 flex-wrap items-center gap-1">
        <Button asChild variant="ghost" size="icon" className="-ml-2" aria-label="Back">
          <Link to="/online">
            <ArrowLeft />
          </Link>
        </Button>
        <h1 className="mr-auto font-display text-xl">{room.queue ? 'Matched game' : 'Your table'}</h1>
        {!room.queue && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              send({ type: 'Leave' });
              navigate('/online');
            }}
          >
            Leave
          </Button>
        )}
      </div>

      {!room.queue && <Invite code={room.room_code} />}

      <section aria-labelledby="players" className="mt-4 rounded-2xl border bg-card p-4">
        <div className="flex items-baseline">
          <h2 id="players" className="mr-auto font-display text-lg">
            Players
          </h2>
          <span className="text-sm text-muted-foreground">
            {taken.length} of {room.seats.length}
          </span>
        </div>
        <ol className="mt-2 divide-y">
          {taken.map(({ seat, slot }) => {
            const bot = seat.player_type.kind === 'Bot' ? seat.player_type.strategy : null;
            return (
              <li key={slot} className="flex min-h-13 flex-wrap items-center justify-end gap-x-2 py-1.5">
                <div className="flex min-w-0 flex-1 basis-44 flex-wrap items-center gap-2">
                  {bot ? <Bot className="size-5 shrink-0 text-muted-foreground" aria-hidden /> : <User className="size-5 shrink-0" aria-label="Person" />}
                  {bot && host ? (
                    <div className="mr-auto max-w-60 min-w-0 flex-1 basis-32">
                      <span className="flex items-center gap-1.5 any-pointer-coarse:min-h-11">
                        <span className="min-w-0 leading-tight font-semibold wrap-anywhere">{seat.name}</span>
                        <BotBadge name={seat.name} bot={bot} />
                      </span>
                      <BotSelect
                        grandmaster={eligible}
                        className="mt-1 w-full any-pointer-coarse:mt-0"
                        aria-label={`Bot in seat ${slot + 1}, ${seat.name}`}
                        value={bot}
                        onChange={(e) => send({ type: 'ConfigureSlot', slot, bot: e.target.value })}
                      />
                    </div>
                  ) : (
                    <span className="mr-auto min-w-0 wrap-anywhere font-semibold">
                      {seat.name}
                      {slot === mine && <span className="font-normal text-muted-foreground"> (you)</span>}
                      {bot && <BotBadge name={seat.name} bot={bot} className="ml-1.5 align-[1px]" />}
                    </span>
                  )}
                  {!bot && !seat.connected && (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      <WifiOff className="size-3.5" aria-hidden /> {room.queue ? 'On the way' : 'Away'}
                    </span>
                  )}
                  {slot === room.host && !room.queue && (
                    <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-muted-foreground">
                      <Crown className="size-3.5" aria-hidden /> Host
                    </span>
                  )}
                </div>
                {host && !bot && slot !== mine && (
                  <Button variant="ghost" size="sm" onClick={() => send({ type: 'PromoteHost', slot })}>
                    Make host
                  </Button>
                )}
                {host && slot !== mine && (
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label={`Remove ${seat.name}`}
                    onClick={() => send(bot ? { type: 'ConfigureSlot', slot, bot: null } : { type: 'KickPlayer', slot })}
                  >
                    <X />
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        {!room.queue && (
          <div className="mt-2 flex flex-wrap gap-2">
            {host && (
              <Button variant="secondary" disabled={free < 0} onClick={() => send({ type: 'ConfigureSlot', slot: free, bot: USUAL_BOT })}>
                <Plus /> Bot
              </Button>
            )}
            {mine === undefined ? (
              <Button disabled={place < 0} onClick={() => send({ type: 'TakeSlot', slot: place })}>
                Take a seat
              </Button>
            ) : (
              <Button variant="ghost" className="ml-auto" onClick={() => send({ type: 'BecomeSpectator' })}>
                <Eye /> Just watch
              </Button>
            )}
          </div>
        )}
        {room.spectators.length > 0 && <p className="mt-3 text-sm text-muted-foreground">Watching: {room.spectators.map((s) => s.name).join(', ')}</p>}
      </section>

      {!room.queue && (
        <section aria-label="Settings for this table" className="mt-4 space-y-4 rounded-2xl border bg-card p-4">
          {host ? (
            <>
              <div>
                <Choices<RulesName> label="Rules" value={room.rules as RulesName} options={RULES} onChange={(rules) => send({ type: 'SetRules', rules })} />
                <p className="mt-1.5 text-sm text-muted-foreground">{rulesNote(room.rules)}</p>
              </div>
              <Choices
                label="Time for each decision"
                value={timer}
                options={TIMERS}
                onChange={(value) => send({ type: 'SetTurnTimer', secs: value === 'off' ? null : Number(value) })}
              />
              <Toggle
                label="Bust odds"
                note="Counts the cards for everyone and shows the chance of a bust."
                checked={room.odds}
                onChange={(odds) => send({ type: 'SetOdds', odds })}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {room.turn_timer_secs === null ? 'No time limit' : `${room.turn_timer_secs} seconds for each decision`}.{' '}
              {room.odds ? 'Bust odds are shown.' : 'No bust odds: count the cards yourself.'}
              <span className="mt-2 block">
                {room.rules} rules. {rulesNote(room.rules)}
              </span>
            </p>
          )}
        </section>
      )}

      <div className="sticky bottom-0 -mx-4 short:static mt-2 bg-background px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-center">
        {notice && (
          <p role="alert" className="mb-3 text-sm font-semibold text-destructive">
            {notice.text}
          </p>
        )}
        {host ? (
          <>
            {incompatible && <p role="status">Grandmaster needs two players and Standard rules. Change the bot or table to deal.</p>}
            <Button size="lg" className="h-13 w-full rounded-xl font-display text-lg" disabled={taken.length < 2 || incompatible} onClick={() => send({ type: 'StartGame' })}>
              Deal
            </Button>
            {taken.length < 2 && <p className="mt-2 text-sm text-muted-foreground">Invite someone or add a bot to begin.</p>}
          </>
        ) : (
          <p role="status" className="font-semibold">
            {room.queue === 'starting' ? 'Shuffling…' : room.queue ? 'The game starts when everyone is here.' : `Waiting for ${hostName} to deal.`}
          </p>
        )}
      </div>
    </main>
  );
}
