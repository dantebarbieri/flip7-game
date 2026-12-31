// Every state worth measuring, most of them on a stand-in for the server, which
// can put any table on the screen. Used by layout.mjs.

export const ACCOUNTS = 'https://accounts.example';
/** As long as names get, and guests who differ only at the end. */
const LONG = ['Ada', 'Guest-3f9a1c7be204', 'Guest-3f9a1c7be999', 'MAXIMUM_POWER_WIZARD', 'Theo', 'Bartholomew-the-7th', 'Omar', 'Ruby'];
const BOTS = [null, null, null, null, 'Strategist', null, 'Three Card', 'Accountant'];
const CODE = 'ABC234';

const LINES = [
  ['12 11 10 9 8 6 x2 +10 +8 second', 'active', 187],
  ['12 11 10 9 7 5 +10 +8 +4 second', 'active', 213],
  ['12 3', 'busted', 104],
  ['10 11 7 5 x2 +6', 'frozen', 198],
  ['1 2 3 4 5 6 7 +2', 'flipped_seven', 221],
  ['9 8', 'stayed', 88],
  ['4', 'active', 7],
  ['12 12', 'busted', 164],
];

function worth(cards, status) {
  const numbers = cards.filter((c) => /^\d+$/.test(c)).reduce((sum, c) => sum + Number(c), 0);
  const multiplier = cards.includes('x2') ? 2 : 1;
  const plus = cards.filter((c) => c.startsWith('+')).reduce((sum, c) => sum + Number(c), 0);
  const bonus = status === 'flipped_seven' ? 15 : 0;
  return { numbers, multiplier, plus, bonus, total: status === 'busted' ? 0 : numbers * multiplier + plus + bonus };
}

const points = (seat, number) => (seat === number % 8 ? 0 : seat === 1 && number % 4 === 0 ? 61 : 5 + ((seat * 17 + number * 13) % 24));

function round(n, number, players) {
  const seats = Array.from({ length: players }, (_, i) => i);
  const flipped = number % 4 === 0 ? 1 : null;
  const status = (seat) => (seat === number % 8 ? 'busted' : seat === flipped ? 'flipped_seven' : (seat + number) % 3 ? 'stayed' : 'frozen');
  return {
    round_number: number,
    round_scores: seats.map((seat) => points(seat, number)),
    totals: seats.map((seat) => Array.from({ length: number }, (_, i) => points(seat, i + 1)).reduce((sum, n) => sum + n)),
    busted: seats.filter((seat) => status(seat) === 'busted'),
    flipped_seven: flipped,
    statuses: seats.map(status),
  };
}

const rounds = (players, count) => Array.from({ length: count }, (_, i) => round(count, i + 1, players));

/** A table as the server would describe it. */
export function view(players, needed, extra = {}) {
  return {
    rules_name: 'Standard',
    target_score: 200,
    names: LONG.slice(0, players),
    round_number: 14,
    dealer: 1,
    turn: 0,
    action_needed: needed,
    players: LINES.slice(0, players).map(([line, status, total], i) => {
      const cards = extra.lines?.[i] ?? line.split(' ');
      const state = extra.status?.[i] ?? status;
      return { cards, status: state, score: worth(cards, state), total, ...(i === 0 && state === 'active' && { odds: { cards: 48, busts: 37, saves: 0, flip_sevens: 11 } }) };
    }),
    stack: [],
    deck_size: 48,
    discard_size: 11,
    action_count: 40,
    ...extra.view,
  };
}

const MINE = { type: 'HitOrStay', player: 0, can_stay: true };
const over = (players) => ({ type: 'GameOver', result: round(14, 14, players), winners: [1, 3].filter((i) => i < players) });
const between = (players, what_ifs) => view(players, { type: 'RoundOver', result: round(14, 14, players) }, { view: { rules_name: 'Reshuffle', what_ifs } });
/** As long as they get: three Second Chances and every other card on the way. */
const run = (player, cards, status, extra) => ({
  player,
  banked: 47,
  status,
  total: status === 'busted' ? 0 : 128,
  best: null,
  steps: cards.split(' ').map((card, i) => ({ card, total: 57 + i * 6, saved: i === 4, forced: false, odds: { cards: 48 - i, busts: 9 + 3 * i, saves: 0, flip_sevens: 0 } })),
  ...extra,
});
const RUNS = [run(0, '10 +4 second flip3 11 x2 +8 5 12', 'busted', { best: 7 }), run(2, '10 +4 second flip3 11 x2 +8 5 12 1 0 freeze', 'frozen')];
const choose = (player, options, card = 'second') => ({ type: 'ChooseTarget', player, card, options });

function room(players, change = {}) {
  return {
    room_code: CODE,
    phase: 'in_game',
    host: 0,
    seats: LONG.slice(0, players).map((name, i) => ({
      member: BOTS[i] ? null : i + 1,
      name,
      player_type: BOTS[i] ? { kind: 'Bot', strategy: BOTS[i] } : { kind: 'Human' },
      connected: true,
    })),
    spectators: [],
    odds: true,
    rules: 'Reshuffle',
    turn_timer_secs: 60,
    last_replay_ref: 'none',
    ...change,
  };
}

/** What the server says to someone who connects. `me` is their member number. */
const table = (game, state, { me = 1, ready = [], count = 14, clock = true } = {}) => [
  { type: 'Welcome', member: me },
  { type: 'RoomState', state },
  { type: 'Sync', view: game, rounds: rounds(game.names.length, count), clock: clock ? { left_ms: 45_000, limit_ms: 60_000 } : null, ready },
];

const online = (messages, act, more = {}) => ({ url: `/rooms/${CODE}`, messages, act, table: true, ...more });
const asks = (page) => page.getByText('Add 3 finished games to your history?').waitFor();
const click = (role, name) => (page) => page.getByRole(role, { name }).first().click();
/** The bubble of a bot, opened again after each change of size. */
const bubble = (name) => async (page) => {
  const badge = page.getByRole('button', { name });
  // A slow browser may still be laying the table out again, with a new badge.
  await badge.scrollIntoViewIfNeeded().catch(() => badge.scrollIntoViewIfNeeded());
  await page.waitForTimeout(100);
  if ((await badge.getAttribute('aria-expanded')) !== 'true') await badge.tap();
  await page.locator('[data-bubble]').waitFor();
};
const away = (players, seat) => {
  const state = room(players);
  state.seats[seat].connected = false;
  return state;
};
const takenOver = (players, seat) => {
  const state = room(players);
  state.seats[seat].player_type = { kind: 'Bot', strategy: 'Accountant' };
  state.seats[seat].forfeited = true;
  return state;
};
const lobby = (change) => [{ type: 'Welcome', member: change.me ?? 1 }, { type: 'RoomState', state: room(8, { phase: 'lobby', last_replay_ref: undefined, ...change }) }];
const empty = (state, from) => {
  state.seats = state.seats.map((s, i) => (i < from ? s : { member: null, name: '', player_type: { kind: 'Empty' }, connected: false }));
  return state;
};

/** Seven cards in a row for the line that is about to bust, and what happens. */
function step(events, after, action = { type: 'Hit' }) {
  return { type: 'Step', action, seat: 0, by: 'player', events, view: { ...after, action_count: 41 }, clock: null };
}
const drew = (player, card, score = null, still_to_flip = 0) => ({ type: 'drew', player, card, reason: 'hit', still_to_flip, score });
const full = LINES[0][0].split(' ');
const six = full.filter((c) => c !== 'second');
const MOMENTS = {
  bust: [
    view(8, MINE, { lines: [six] }),
    step([drew(0, '12'), { type: 'busted', player: 0, number: 12, score: worth([], 'busted') }], view(8, { type: 'HitOrStay', player: 1, can_stay: true }, { lines: [[...six, '12']], status: ['busted'] })),
  ],
  seven: [
    view(4, MINE, { lines: [six] }),
    step([drew(0, '7', worth([...six, '7'], 'active')), { type: 'flipped_seven', player: 0, score: worth([...six, '7'], 'flipped_seven') }], view(4, { type: 'HitOrStay', player: 1, can_stay: true }, { lines: [[...six, '7']], status: ['flipped_seven'] })),
  ],
  save: [
    view(8, MINE),
    step([drew(0, '12'), { type: 'second_chance_used', player: 0, number: 12, score: worth(six, 'active') }], view(8, { type: 'HitOrStay', player: 1, can_stay: true }, { lines: [six] })),
  ],
  freeze: [
    view(8, choose(0, [1, 3, 5], 'freeze'), { status: ['active', 'active', 'busted', 'active'] }),
    step([{ type: 'played', by: 0, target: 3, card: 'freeze', score: worth(LINES[3][0].split(' '), 'frozen') }], view(8, { type: 'HitOrStay', player: 1, can_stay: true }, { lines: [undefined, undefined, undefined, [...LINES[3][0].split(' '), 'freeze']] }), { type: 'ChooseTarget', target: 3 }),
  ],
};
const moment = (name) => online(table(MOMENTS[name][0], room(MOMENTS[name][0].names.length), { clock: false }), undefined, { then: MOMENTS[name][1], moment: true });

const stored = (seats, id, over) => ({
  id,
  seats,
  odds: true,
  created: 1,
  updated: Date.UTC(2026, 11, 28),
  round: 9,
  totals: seats.map((_, i) => 150 + i * 9),
  winners: over ? [1] : [],
  record: { rules_rev: 1, rules_name: 'Standard', seed: 7, names: seats.map((s) => s.name), actions: [] },
});
const crowd = ['Maximiliana-Jo', 'Mia', 'Omar', 'Wolfgang-Amade', 'Theo', 'Lily', 'Ruby', 'WWWWWWWWWWWWWW'];
const STRATEGIES = [null, 'Racer', 'Strategist', 'Bully', 'Accountant', 'Three Card', 'Daredevil', 'Banker'];
const mixed = crowd.map((name, i) => ({ name, bot: [1, 2, 4, 5, 6].includes(i) ? STRATEGIES[i] : null }));
const alone = crowd.map((name, i) => ({ name: i ? name.replace('Wolfgang-Amade', 'Zoe').replace(/^W+$/, 'Max') : 'You', bot: STRATEGIES[i] }));
export const STORAGE = {
  'flip7:games': [stored(mixed, 'mixed'), stored(alone, 'eight'), stored(alone.slice(0, 2), 'two'), stored(mixed.slice(0, 4), 'done', true)],
  'flip7:seats': crowd.map((name, i) => ({ name: mixed[i].bot ? '' : name, bot: mixed[i].bot })),
};
const REPLAY = '/replay?bots=Strategist,Accountant,Three Card,Daredevil,Banker,Random,Worrier,Bully&seed=7&game=3';
const many = (page) => page.locator('[data-controls] button:enabled', { hasText: /^(Hit|Next round)$/ }).first().waitFor();

export const STATES = {
  // Pages
  home: { url: '/', scrolls: true },
  'home-settings': { url: '/', act: click('button', 'Settings') },
  'home-delete': { url: '/', act: click('button', /^Delete the game/) },
  'home-import-error': {
    url: '/',
    scrolls: true,
    act: async (page) => {
      await page.getByLabel('Game file to import').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
      await page.getByRole('alert').waitFor();
    },
  },
  rules: { url: '/rules', scrolls: true },
  'rules-answers': {
    url: '/rules',
    scrolls: true,
    act: async (page) => {
      await page.locator('#push').getByRole('button', { name: /^Stay/ }).click();
      await page.locator('#push [role=status]').waitFor({ timeout: 15_000 });
      await page.getByLabel('What is it worth?').fill('999');
      await page.getByRole('button', { name: 'Check' }).click();
    },
  },
  bots: { url: '/bots', scrolls: true },
  gallery: { url: '/gallery', scrolls: true },
  'gallery-table': { url: '/gallery/table?step=26', table: true },
  simulator: {
    url: '/simulator',
    scrolls: true,
    act: async (page) => {
      for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Add' }).click();
      await page.locator('select', { hasText: '20,000' }).selectOption('100');
      await page.getByRole('button', { name: 'Run' }).click();
      await page.getByText(/^100 of 100 in/).waitFor({ timeout: 60_000 });
      await page.locator('[inputmode=numeric]').fill('x1');
    },
  },
  online: { url: '/online', scrolls: true },
  'play-missing': { url: '/play/none', scrolls: true },
  'replay-missing': { url: '/replay/none', scrolls: true, act: (page) => page.getByText('cannot be opened').waitFor() },
  'room-missing': { url: '/rooms/ZZZZZZ', scrolls: true, act: (page) => page.getByText('no such table').waitFor() },
  door: { url: `/rooms/${CODE}`, scrolls: true, act: (page) => page.getByRole('button', { name: 'Watch' }).waitFor() },

  // Games on this device
  'play-two': { url: '/play/two', table: true, act: many },
  'play-eight': { url: '/play/eight', table: true, act: many },
  'play-menu': { url: '/play/eight', act: async (page) => (await many(page), page.getByRole('button', { name: 'Menu' }).click()) },
  'play-not-saved': {
    url: '/play/two',
    table: true,
    act: async (page) => {
      await many(page);
      await page.evaluate(() => (Storage.prototype.setItem = () => { throw new Error('full'); }));
      await page.locator('[data-controls] button:enabled').first().click();
      await page.getByText(/^Not saved/).waitFor();
    },
  },
  replay: { url: REPLAY, table: true, act: (page) => page.getByRole('slider').fill('90') },
  'replay-end': { url: REPLAY, table: true, act: (page) => page.getByRole('slider').press('End') },
  'replay-scores': { url: REPLAY, act: click('button', 'Scores') },

  party: { url: '/party/0b9d6c0e-7a44-4c3e-9d0a-5d1f6f3f2a10', scrolls: true, act: (page) => page.getByRole('button', { name: 'Join' }).waitFor() },
  'party-full': { url: '/party/full#name=Mom', scrolls: true, act: (page) => page.getByRole('button', { name: 'Watch' }).waitFor() },

  // Before a game online
  'lobby-host': { url: `/rooms/${CODE}`, scrolls: true, messages: lobby({ spectators: [{ member: 9, name: 'Guest-0123456789ab', connected: true }] }) },
  'lobby-error': { url: `/rooms/${CODE}`, scrolls: true, messages: [...lobby({}), { type: 'Error', code: 'refused', message: 'The server could not save that. Please try again.' }] },
  'lobby-guest': { url: `/rooms/${CODE}`, scrolls: true, messages: [{ type: 'Welcome', member: 2 }, { type: 'RoomState', state: { ...away(8, 3), phase: 'lobby', host: 3 } }] },
  'lobby-few': { url: `/rooms/${CODE}`, scrolls: true, messages: [{ type: 'Welcome', member: 1 }, { type: 'RoomState', state: empty(room(8, { phase: 'lobby' }), 1) }] },
  'lobby-matched': { url: `/rooms/${CODE}`, scrolls: true, messages: [{ type: 'Welcome', member: 1 }, { type: 'RoomState', state: { ...away(4, 2), phase: 'lobby', queue: 'waiting' } }] },

  // At the table online
  'turn-two': online(table(view(2, MINE), room(2))),
  'turn-four': online(table(view(4, MINE), room(4))),
  'turn-eight': online(table(view(8, MINE), room(8))),
  'first-card': online(table(view(8, { ...MINE, can_stay: false }, { lines: [[]] }), room(8))),
  'their-turn': online(table(view(8, { type: 'HitOrStay', player: 3, can_stay: true }), away(8, 1))),
  'their-turn-four': online(table(view(4, { type: 'HitOrStay', player: 3, can_stay: true }), away(4, 1))),
  'choose-eight': online(table(view(8, choose(0, [0, 1, 2, 3, 4, 5, 6, 7])), room(8))),
  'choose-four': online(table(view(4, choose(0, [0, 1, 2, 3], 'flip3')), room(4))),
  'choose-two': online(table(view(2, choose(0, [0, 1], 'freeze')), room(2))),
  'they-choose': online(table(view(8, choose(3, [0, 1]), { view: { stack: [{ type: 'flip_three', player: 3, remaining: 2, set_aside: ['freeze', 'flip3'] }] } }), room(8))),
  'round-over': online(table(view(8, { type: 'RoundOver', result: round(14, 14, 8) }), room(8))),
  'round-over-ready': online(table(view(4, { type: 'RoundOver', result: round(14, 14, 4) }), room(4), { ready: [0, 3] })),
  'round-over-ask': online(table(between(8, RUNS), room(8))),
  'what-if': online(table(between(4, RUNS.slice(0, 1)), room(4)), async (page) => (await click('button', /^What if/)(page), page.waitForTimeout(8000)), { table: false }),
  'what-if-two': online(table(between(8, RUNS), room(8)), async (page) => (await click('button', /^What if/)(page), await click('button', 'Turn over the cards')(page), page.waitForTimeout(10_000)), { table: false }),
  watching: online(table(view(8, { type: 'HitOrStay', player: 1, can_stay: true }), room(8, { spectators: [{ member: 9, name: 'Eve', connected: true }] }), { me: 9 })),
  replaced: online(table(view(4, { type: 'HitOrStay', player: 1, can_stay: true }), takenOver(4, 0))),
  'taken-over': online(table(view(8, MINE), takenOver(8, 3))),
  'taken-over-four': online(table(view(4, MINE), takenOver(4, 3))),
  'bubble-eight': online(table(view(8, MINE), takenOver(8, 3)), undefined, { each: bubble(/^MAXIMUM.* is a bot/) }),
  'bubble-four': online(table(view(4, MINE), takenOver(4, 1)), undefined, { each: bubble(/^Guest.* is a bot/) }),
  'bubble-last': online(table(view(8, MINE), room(8)), undefined, { each: bubble(/^Ruby is a bot/) }),
  'bubble-own': online(table(view(4, { type: 'HitOrStay', player: 1, can_stay: true }), takenOver(4, 0)), undefined, { each: bubble(/^A bot plays for you/) }),
  'bubble-choose': online(table(view(8, choose(0, [0, 1, 2, 3, 5, 7], 'freeze')), room(8)), undefined, { each: bubble(/^Omar is a bot/) }),
  'bubble-home': { url: '/', scrolls: true, each: bubble(/is a bot: Three Card$/) },
  'bubble-lobby': { url: `/rooms/${CODE}`, scrolls: true, messages: lobby({}), each: bubble(/^Omar is a bot/) },
  'bubble-lobby-guest': { url: `/rooms/${CODE}`, scrolls: true, messages: lobby({ me: 2 }), each: bubble(/^Omar is a bot/) },
  'bubble-scores': online(table(view(8, MINE), takenOver(8, 3)), click('button', /^Round/), { table: false, each: bubble(/^MAXIMUM.* is a bot/) }),
  error: online([...table(view(8, MINE), room(8)), { type: 'Error', code: 'refused', message: 'The server could not save that. Please try again.' }]),
  reconnecting: online(table(view(4, MINE), room(4)), (page) => page.getByText('Reconnecting…').waitFor(), { hangUp: true }),
  'game-over': online(table(view(8, over(8), { view: { what_ifs: RUNS } }), room(8, { phase: 'game_over' }), { clock: false }), (page) => page.getByRole('dialog').waitFor(), { table: false }),
  'game-over-guest': online(table(view(4, over(4)), room(4, { phase: 'game_over' }), { me: 2, clock: false }), (page) => page.getByRole('dialog').waitFor(), { table: false }),
  'online-menu': online(table(view(8, MINE), room(8, { ledger: 'rated' })), click('button', 'Menu'), { table: false }),
  'online-scores': online(table(view(8, MINE), room(8)), click('button', /^Round/), { table: false }),
  kicked: { url: `/rooms/${CODE}`, scrolls: true, messages: [{ type: 'Welcome', member: 1 }, { type: 'Kicked', reason: 'The host removed you from the table.' }], close: 4403, act: (page) => page.getByText('no longer at this table').waitFor() },

  // While things move
  bust: moment('bust'),
  seven: moment('seven'),
  save: moment('save'),
  freeze: moment('freeze'),

  // With an account, or where there could be one
  'account-none': { url: '/online', scrolls: true, account: 'none', act: (page) => page.getByText(/you need an account/).waitFor() },
  'account-seat': { url: `/rooms/${CODE}`, scrolls: true, account: 'none', seat: 'a1', messages: [], act: (page) => page.getByText('Sign in to get back').waitFor() },
  'account-other-seat': { url: `/rooms/${CODE}`, scrolls: true, account: 'full', seat: 'a2', messages: [], close: 4401, act: (page) => page.getByText(/belongs to another/).waitFor() },
  'account-guest': { url: '/online', scrolls: true, account: 'guest', act: async (page) => (await page.getByText('Rated', { exact: true }).click(), page.getByText(/need a saved account/).waitFor()) },
  'account-full': { url: '/online', scrolls: true, account: 'full', act: (page) => page.getByRole('link', { name: 'Return' }).waitFor() },
  'account-queued': { url: '/online', scrolls: true, account: 'full', queue: { state: 'queued', partition: { game: 'flip7', pool: 'flip7:casual' } }, act: (page) => page.getByText(/^Looking for/).waitFor() },
  'account-accept': { url: '/online', scrolls: true, account: 'full', queue: { state: 'reserved', request_id: 'r1' }, act: (page) => page.getByText('Opponents found!').waitFor() },
  'account-playing': { url: '/online', scrolls: true, account: 'full', queue: { state: 'playing', url: '/flip7/rooms/ABC234' }, act: (page) => page.getByText('Back to it').waitFor() },
  'account-ask': { url: '/', scrolls: true, account: 'full', unclaimed: 3, act: asks },
  'account-ask-replay': { url: REPLAY, account: 'full', unclaimed: 3, act: asks },
  'account-ask-two': { url: '/play/two', table: true, account: 'full', unclaimed: 3, act: async (page) => (await asks(page), many(page)) },
  'account-ask-eight': { url: '/play/eight', table: true, account: 'full', unclaimed: 3, act: async (page) => (await asks(page), many(page)) },
  'account-replay': { url: '/replay/none', scrolls: true, account: 'guest', act: (page) => page.getByText('cannot be opened').waitFor() },
};

/** The stand-ins for the game server and for accounts. Returns a way to say more. */
export async function mock(context, state) {
  const json = (route, body, status = 200) => route.fulfill({ status, json: body });
  const sockets = [];
  await context.addInitScript(([games, session, seat]) => {
    for (const [key, value] of Object.entries(games)) if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value));
    if (session) localStorage.setItem('flip7:tables', JSON.stringify([[session, { token: 'seat', account: seat }]]));
  }, [{ ...STORAGE, ...(state.unclaimed && { 'flip7:to-report': Array.from({ length: state.unclaimed }, (_, i) => ({ submission: { client_game_id: `${i}` }, account: null, tries: 0, next: 0 })) }) }, state.messages && CODE, state.seat ?? null]);
  await context.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname.replace(/^\/flip7/, '');
    if (pathname === '/api/meta') return json(route, { bots: [], accounts: { public_url: ACCOUNTS, rated_pool: 'flip7:ffa', casual_pool: 'flip7:casual', variant: 'standard', rules_version: '1' } });
    if (pathname === '/api/me/rooms') return json(route, [{ room_code: CODE, phase: 'in_game', names: LONG.slice(0, 5), your_turn: true }]);
    if (pathname === '/api/party/full' && route.request().method() === 'POST') return route.fulfill({ status: 400, body: 'Every seat is taken' });
    if (pathname === `/api/rooms/${CODE}` || pathname === '/api/party/full') return json(route, { room_code: CODE, phase: 'lobby', players: 3, seats: 8 });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.routeWebSocket(/\/api\/rooms\/\w+\/ws$/, (ws) => {
    if (state.hangUp && sockets.length) return ws.close({ code: 1012 });
    sockets.push(ws);
    ws.onMessage((text) => {
      if (JSON.parse(text).type !== 'Join') return;
      for (const message of state.messages) ws.send(JSON.stringify(message));
      if (state.close) ws.close({ code: state.close });
      if (state.hangUp) setTimeout(() => ws.close({ code: 1012 }), 300);
    });
  });
  const names = { guest: 'Guest-3f9a1c7be204', full: 'MAXIMUM_POWER_WIZARD' };
  const who = state.account && state.account !== 'none' ? { id: 'a1', name: names[state.account], kind: state.account } : null;
  await context.route('**/accounts/v1/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/session/ensure')) {
      return json(route, who ? { access_token: 't', expires_at: Math.floor(Date.now() / 1000) + 600, account: who } : { account: null });
    }
    if (pathname.endsWith('/matchmaking/state')) return json(route, state.queue ?? { state: 'none' });
    if (pathname.endsWith('/events')) return route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body: ': hello\n\n' });
    return json(route, []);
  });
  return (message) => sockets.at(-1).send(JSON.stringify(message));
}
