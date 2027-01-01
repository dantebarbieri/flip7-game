// What the app does with accounts, against a stand-in for that service: who you
// are, your tables, finding opponents and handing in finished games. Builds the
// app with accounts turned on into a temporary folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { chromium, webkit } from 'playwright';
import { cutOff, serveApp } from './servers.mjs';

const FRONTEND = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(FRONTEND, '../docs/screenshots');
const out = await mkdtemp(path.join(tmpdir(), 'flip7-accounts-'));
execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', out, '--logLevel', 'error'], {
  cwd: FRONTEND,
  env: { ...process.env, VITE_ACCOUNTS_URL: 'on' },
  stdio: 'inherit',
});
const app = await serveApp(out);
const BASE = app.url;

const account = { id: 'account-1', name: 'Ada', kind: 'full' };
const json = (route, body, status = 200) => route.fulfill({ status, json: body });

/**
 * The stand-in for accounts, beside the app. `state.who` is who is signed in, or
 * `null`, and `state.down` breaks it. It keeps what it is asked about sessions,
 * and leaves what it does not know to `more`.
 */
async function standIn(context, state, more = () => false) {
  state.sessions = [];
  await context.route('**/accounts/v1/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/accounts', '');
    if (state.down) return route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' });
    const action = /^\/v1\/session\/(\w+)$/.exec(path)?.[1];
    if (action) {
      const { game, scope } = request.postDataJSON();
      assert.equal(game, 'flip7');
      state.sessions.push(action);
      if (action === 'guest') state.who ??= { id: 'guest-1', name: 'Guest-7Q2K', kind: 'guest' };
      if (action === 'logout') state.who = null;
      const { who } = state;
      return json(route, who ? { access_token: `${scope} ${who.id}`, expires_at: Math.floor(Date.now() / 1000) + 600, account: who } : { account: null });
    }
    if (!state.who || request.headers().authorization !== `Bearer accounts ${state.who.id}`) return json(route, { error: 'unauthorized' }, 401);
    if (path === '/v1/me/games') return json(route, []);
    if (path === '/v1/matchmaking/state') return json(route, state.queue ?? { state: 'none' });
    if (path === '/v1/events') return route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body: ': hello\n\n' });
    return more(route, path) || json(route, { error: 'not_found' }, 404);
  });
}

async function playUntil(page, done, problem) {
  const start = Date.now();
  while (!(await done())) {
    assert.ok(Date.now() - start < 120_000, problem);
    const button = page.locator('button:enabled', { hasText: /^(Next round|Hit)$/ });
    const target = page.getByRole('button', { name: /: choose / });
    if (await target.count()) await target.last().click({ timeout: 500 }).catch(() => {});
    else if (await button.count()) await button.first().click({ timeout: 500 }).catch(() => {});
    else await page.waitForTimeout(50);
  }
}

async function visit(browser, name, options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => cutOff(name, e, BASE) || problems.push(`${name}: ${e.message}`));
  const state = { who: { ...account, kind: 'guest' } };
  let rooms = [];
  let refuse = false;
  const asked = [];
  await standIn(context, state, (route, pathname) => {
    const request = route.request();
    if (pathname === '/v1/matchmaking/queue') {
      if (refuse) return json(route, { error: 'forbidden' }, 403);
      asked.push([request.method(), request.postDataJSON()]);
      const wanted = request.postDataJSON();
      state.queue = wanted ? { state: 'queued', partition: { game: 'flip7', pool: wanted.pool } } : { state: 'none' };
      return json(route, {});
    }
    if (pathname === '/v1/matchmaking/requests/r1/accept') {
      asked.push(['ACCEPT']);
      return json(route, {});
    }
  });
  await context.route('**/api/**', (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname.replace('/flip7/', '/');
    if (pathname === '/api/meta') {
      return json(route, {
        bots: [],
        accounts: { public_url: 'https://games.invalid', rated_pool: 'flip7:ffa', casual_pool: 'flip7:casual', variant: 'standard', rules_version: '1' },
      });
    }
    if (pathname.startsWith('/api/me/') || pathname.startsWith('/api/history')) {
      assert.equal(request.headers().authorization, 'Bearer game account-1');
    }
    if (pathname === '/api/me/rooms') return json(route, rooms);
    if (pathname === '/api/rooms/MATCH2') return json(route, { room_code: 'MATCH2', phase: 'lobby', players: 2, seats: 2 });
    if (pathname === '/api/rooms/MATCH2/join') {
      asked.push(['JOIN', request.headers().authorization]);
      return json(route, { session_token: 'seat' });
    }
    if (pathname === '/api/history/local') {
      asked.push(['HISTORY', request.postDataJSON()]);
      return json(route, {});
    }
    return json(route, {}, 404);
  });
  await context.routeWebSocket(/\/api\/rooms\/MATCH2\/ws$/, (ws) => {
    ws.onMessage((text) => asked.push(['SAID', JSON.parse(text)]));
  });

  const shot = (what) => name === 'webkit' && page.screenshot({ path: path.join(SHOTS, `accounts-${what}.png`) });
  const become = async (queue) => {
    state.queue = queue;
    // The service would tell it. Looking at the page again asks, too.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };

  rooms = [{ room_code: 'ABC234', phase: 'in_game', names: ['Ada', 'Grace', 'Edsger'], your_turn: true }];
  await page.goto(`${BASE}/online`);
  await page.getByText('Playing as Ada').waitFor();

  // A guest hears about it before trying, and can still play for fun.
  const find = page.getByRole('button', { name: 'Find opponents' });
  const matching = page.getByRole('region', { name: 'Find opponents' });
  await find.waitFor();
  await page.getByText('Rated', { exact: true }).click();
  await page.getByText(/Rated games need a saved account/).waitFor();
  assert.equal(await matching.getByRole('link', { name: 'Save account' }).getAttribute('href'), `${new URL(BASE).origin}/accounts/login?op=upgrade&return_to=${encodeURIComponent('/flip7/online')}`);
  assert.equal(await find.count(), 0);
  await page.waitForTimeout(300);
  await shot('guest-rated-phone');
  await page.getByText('Casual', { exact: true }).click();
  await find.click();
  await page.getByText(/Looking for a casual game/).waitFor();
  assert.equal(asked.shift()[1].rated, false);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await find.waitFor();
  assert.equal(asked.shift()[0], 'DELETE');

  state.who = account;
  await page.reload();
  await page.getByText('Playing as Ada').waitFor();
  assert.equal(await page.getByLabel('Your name').count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Return' }).getAttribute('href'), '/flip7/rooms/ABC234');
  await page.getByText('Rated', { exact: true }).click();
  await page.getByText(/No bust odds/).waitFor();
  await page.waitForTimeout(300);
  await shot('find-phone');
  refuse = true;
  await find.click();
  await page.getByText('This account may not look for opponents at the moment.').waitFor();
  refuse = false;
  await find.click();
  await page.getByText(/Looking for a rated game/).waitFor();
  assert.deepEqual(asked.shift(), ['POST', { game: 'flip7', variant: 'standard', pool: 'flip7:ffa', rated: true, rules_version: '1' }]);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Find opponents' }).waitFor();
  assert.equal(asked.shift()[0], 'DELETE');

  await become({ state: 'reserved', request_id: 'r1' });
  await page.getByText('Opponents found!').waitFor();
  await shot('found-phone');
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByText('Waiting for the others to accept.').waitFor();
  assert.deepEqual(asked.shift(), ['ACCEPT']);

  // The seat is taken by itself, with proof of who is asking in the messages.
  rooms = [{ room_code: 'MATCH2', phase: 'lobby', names: ['Ada', 'Grace'], your_turn: false }];
  await become({ state: 'assigned', url: `${BASE}/rooms/MATCH2` });
  await page.waitForURL(`${BASE}/rooms/MATCH2`);
  await page.getByText('Taking your seat…').waitFor();
  for (let i = 0; i < 100 && asked.length < 3; i++) await page.waitForTimeout(50);
  assert.deepEqual(asked.splice(0, 3), [
    ['JOIN', 'Bearer game account-1'],
    ['SAID', { type: 'Join', session_token: 'seat' }],
    ['SAID', { type: 'Hello', token: 'game account-1' }],
  ]);

  // A finished game against a bot goes into the history.
  await become({ state: 'none' });
  await context.addInitScript(() => localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' })));
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: 'Deal' }).click();
  await playUntil(page, () => asked.some(([what]) => what === 'HISTORY'), 'the game was not handed in');
  const [, submission] = asked.find(([what]) => what === 'HISTORY');
  assert.equal(submission.schema, 1);
  assert.ok(submission.record.actions.length > 10);
  assert.equal(submission.record.seats.filter((s) => !s.bot).length, 1);
  await context.close();
  assert.deepEqual(problems, []);
  console.log(`${name}: signed in, matched, seated and handed in a game`);
}

/** Games that end while accounts do not answer. */
async function waiting(browser, name, options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await context.addInitScript(() => localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' })));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => cutOff(name, e, BASE) || problems.push(`${name}: ${e.message}`));
  const state = { who: null };
  const sent = [];
  await standIn(context, state);
  await context.route('**/api/**', (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname !== '/flip7/api/history/local') return json(route, {}, 404);
    sent.push([request.headers().authorization, request.postDataJSON().client_game_id]);
    return json(route, {});
  });
  const connect = async (account) => {
    Object.assign(state, { who: account, down: false });
    const ready = account && page.waitForResponse('**/accounts/v1/matchmaking/state');
    await page.goto(`${BASE}/`);
    await ready;
    await page.waitForTimeout(500);
  };
  /** Accounts stop answering, which looking at the page again brings to light. */
  const lose = async () => {
    state.down = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  const deal = async () => {
    await page.getByRole('button', { name: 'Deal' }).click();
    await page.waitForURL(/\/play\//);
    await page.locator('[data-table]').waitFor();
    return page.url().split('/').at(-1);
  };
  /** The game that just ended, a few moves before its end: a whole one takes a minute. */
  const nearlyOver = async () => {
    const id = await page.evaluate(() => {
      const games = JSON.parse(localStorage.getItem('flip7:games'));
      const { record, ...game } = games.find((g) => g.winners.length);
      const { state_hash: _, ...start } = record;
      const id = crypto.randomUUID();
      const copy = { ...game, id, winners: [], record: { ...start, actions: record.actions.slice(0, -3) } };
      localStorage.setItem('flip7:games', JSON.stringify([copy, ...games]));
      return id;
    });
    // As from the list of games, without loading the page again.
    await page.evaluate((to) => {
      history.pushState(null, '', to);
      dispatchEvent(new PopStateEvent('popstate'));
    }, `/flip7/play/${id}`);
    await page.locator('[data-table]').waitFor();
    return id;
  };
  const result = page.getByRole('dialog', { name: /won!$/ });
  const note = page.getByRole('status').filter({ hasText: 'waiting to be added to your history' }).getByText(/^This game is waiting/);
  const question = page.getByRole('status').filter({ hasText: 'Add this game to your history?' });
  const ada = 'Bearer game account-1';
  // The notice hides as soon as reconnecting starts. Wait for the upload
  // itself before checking which game and account the stand-in received.
  const upload = () => page.waitForResponse('**/flip7/api/history/local', { timeout: 10_000 });

  // Nobody ever signed in here: the game waits, without a word about it.
  await connect(null);
  const first = await deal();
  await playUntil(page, () => result.isVisible(), 'the first game did not end');
  assert.equal(await note.count(), 0);
  await connect({ ...account, id: 'guest-1', kind: 'guest' });
  assert.equal(await question.count(), 0);
  await connect(account);
  await question.waitFor();
  assert.deepEqual(sent, []);
  // It asks again on the next page, also at a table, where nothing may be pushed off the screen.
  await page.reload();
  await question.waitFor();
  await deal();
  await question.waitFor();
  const table = await page.locator('main').boundingBox();
  assert.ok(table.y > 0 && Math.abs(table.y + table.height - 844) < 1, 'the table does not fit below the question');
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    if (name === 'webkit') await page.screenshot({ path: path.join(SHOTS, `accounts-unclaimed-${colorScheme}.png`) });
  }
  assert.deepEqual(sent, []);
  const claimed = upload();
  await page.getByRole('button', { name: 'Add', exact: true }).press('Enter');
  await question.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'page');
  await claimed;
  assert.deepEqual(sent.splice(0), [[ada, first]]);
  assert.equal((await page.locator('main').boundingBox()).height, 844);

  // The connection is lost before a game ends, and comes back on the same page.
  // It goes first: the bots may need no time at all for the last moves.
  // The page is new, so it has no token for the game left over.
  await connect(account);
  await lose();
  const second = await nearlyOver();
  await playUntil(page, () => result.isVisible(), 'the second game did not end');
  await note.waitFor();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    if (name === 'webkit') await page.screenshot({ path: path.join(SHOTS, `accounts-waiting-${colorScheme}.png`) });
  }
  const again = result.getByRole('button', { name: 'Play again' });
  const place = await again.boundingBox();
  assert.deepEqual(sent, []);
  state.down = false;
  const reconnected = upload();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await note.waitFor({ state: 'hidden', timeout: 10_000 });
  await reconnected;
  assert.deepEqual(sent.splice(0), [[ada, second]]);
  assert.deepEqual(await again.boundingBox(), place, 'the buttons moved');

  // Somebody else's account leaves it alone.
  await connect(account);
  await lose();
  const third = await nearlyOver();
  await playUntil(page, () => result.isVisible(), 'the third game did not end');
  await note.waitFor();
  await connect({ ...account, id: 'account-2', name: 'Grace' });
  assert.deepEqual(sent, []);
  const returned = upload();
  await connect(account);
  await returned;
  assert.equal(await question.count(), 0);
  assert.deepEqual(sent.splice(0), [[ada, third]]);

  // A game that is turned down is gone.
  await connect({ ...account, id: 'guest-1', kind: 'guest' });
  await connect(null);
  await nearlyOver();
  await playUntil(page, () => result.isVisible(), 'the fourth game did not end');
  await connect(account);
  await page.getByRole('button', { name: "Don't add" }).click();
  await connect(account);
  assert.equal(await question.count(), 0);
  assert.deepEqual(sent, []);
  await context.close();
  assert.deepEqual(problems, []);
  console.log(`${name}: games waited for their account`);
}

/** Someone without an account, or whose browser keeps it from the app. */
async function party(browser, name) {
  const answers = {
    'signed out': (route) => json(route, { account: null }),
    silent: (route) => route.fulfill({ contentType: 'text/html', body: '' }),
    blocked: (route) => route.abort(),
    hanging: () => {},
  };
  for (const [how, answer] of Object.entries(answers)) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    let asked;
    await context.route('**/accounts/v1/**', answer);
    await context.route('**/api/**', (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fulfill({ status: 404, body: '' });
      asked = [request.headers().authorization, request.postDataJSON()];
      return route.fulfill({ json: { room_code: 'PARTY2', session_token: 'seat', created: true } });
    });
    const said = new Promise((resolve) => void context.routeWebSocket(/\/ws$/, (ws) => ws.onMessage((text) => resolve(JSON.parse(text)))));
    const start = Date.now();
    await page.goto(`${BASE}/party/0b9d6c0e-7a44-4c3e-9d0a-5d1f6f3f2a10#name=Mom`, { waitUntil: 'commit' });
    await page.waitForURL(`${BASE}/rooms/PARTY2`, { waitUntil: 'commit' });
    assert.ok(Date.now() - start < 4000, `${name}, ${how}: it took ${Date.now() - start} ms`);
    assert.deepEqual(asked, [undefined, { player_name: 'Mom' }]);
    assert.deepEqual(await said, { type: 'Join', session_token: 'seat' });
    await context.close();
  }
  console.log(`${name}: joined a party without an account`);
}

/** Everyone who may open the app: signed out, a guest, someone whose session ends, and with accounts gone. */
async function states(browser, name) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => cutOff(name, e, BASE) || problems.push(`${name}: ${e.message}`));
  const state = { who: null };
  await standIn(context, state);
  /** The seats at table SEAT22, by account, and what was asked for. */
  const seats = { 'account-1': 'seat of Ada' };
  const asked = [];
  await context.route('**/flip7/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/flip7/api', '');
    const who = request.headers().authorization?.replace('Bearer game ', '');
    if (path === '/meta') return json(route, { bots: [], accounts: { public_url: 'https://games.invalid', rated_pool: 'r', casual_pool: 'c', variant: 'standard', rules_version: '1' } });
    if (who && state.unchecked) return route.fulfill({ status: 503, body: 'accounts' });
    if (who && who !== state.who?.id) return route.fulfill({ status: 401, body: 'token revoked' });
    if (path === '/me/rooms') return json(route, seats[who] ? [{ room_code: 'SEAT22', phase: 'in_game', names: ['Ada'], your_turn: true }] : []);
    if (path === '/rooms/SEAT22') return json(route, { room_code: 'SEAT22', phase: 'in_game', players: 2, seats: 8 });
    if (request.method() !== 'POST') return json(route, {}, 404);
    asked.push([path, who, request.postDataJSON().player_name]);
    return json(route, { room_code: 'TABLE2', session_token: seats[who] ?? 'seat of a name' });
  });
  const said = [];
  await context.routeWebSocket(/\/flip7\/api\/rooms\/\w+\/ws$/, (ws) =>
    ws.onMessage((text) => {
      const message = JSON.parse(text);
      said.push(message);
      if (message.type !== 'Hello') return;
      if (state.unchecked) void ws.close({ code: 1013 });
      else ws.send(JSON.stringify({ type: 'Welcome', member: 1 }));
    }),
  );
  const bar = page.locator('accounts-header');
  const main = page.getByRole('main');
  const heard = async (...messages) => {
    // Tries that failed before may have left some too.
    const latest = () => said.slice(-messages.length);
    for (let i = 0; i < 200 && !isDeepStrictEqual(latest(), messages); i++) await page.waitForTimeout(50);
    assert.deepEqual(latest(), messages);
    said.length = 0;
  };
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  /** What the sign-in page does in another tab. */
  const signIn = async (who) => {
    state.who = who;
    const tab = await context.newPage();
    await context.route('**/accounts/login', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await tab.goto(`${new URL(BASE).origin}/accounts/login`);
    await tab.evaluate(() => new BroadcastChannel('accounts-session-invalidated').postMessage({ type: 'clear' }));
    await tab.waitForTimeout(200);
    await tab.close();
  };
  /** At the new table. It only reads the saved seats once it is there, so they may not change sooner. */
  const seated = async () => {
    await page.waitForURL(`${BASE}/rooms/TABLE2`);
    for (let i = 0; i < 200 && !said.length; i++) await page.waitForTimeout(50);
    assert.equal(said[0]?.type, 'Join');
    said.length = 0;
  };
  const open = async () => {
    asked.length = said.length = 0;
    await page.getByRole('button', { name: 'Open a table' }).click();
    await seated();
    return asked.splice(0);
  };
  const saved = (code) => page.evaluate((code) => JSON.parse(localStorage.getItem('flip7:tables') ?? '[]').find(([c]) => c === code)?.[1], code);
  const save = (code, session) => page.evaluate((entry) => localStorage.setItem('flip7:tables', JSON.stringify([entry])), [code, session]);
  const done = (what) => console.log(`${name}: ${what}`);

  // Signed out. Looking around makes no guest.
  for (const path of ['/', '/rules', '/bots', '/simulator', '/replay/none', '/rooms/SEAT22', '/online']) {
    await page.goto(BASE + path);
    await page.locator('h1').first().waitFor({ state: 'attached' });
    await page.waitForTimeout(100);
  }
  await bar.getByText('Not signed in').waitFor();
  assert.ok(state.sessions.length > 0 && state.sessions.every((action) => action === 'ensure'), `${state.sessions}`);
  const link = new URL(await main.getByRole('region', { name: 'Find opponents' }).getByRole('link', { name: 'Sign in' }).getAttribute('href'));
  assert.deepEqual([link.pathname, link.searchParams.get('return_to')], ['/accounts/login', '/flip7/online']);
  await page.getByLabel('Your name').fill('Ann');
  assert.deepEqual(await open(), [['/rooms', undefined, 'Ann']]);
  assert.ok(!state.sessions.includes('guest'));
  done('signed out, looked around and opened a table by name');

  // A guest, only when asked for.
  await page.goto(`${BASE}/online`);
  await bar.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByText('Playing as Guest-7Q2K').waitFor();
  assert.deepEqual(await open(), [['/rooms', 'guest-1', 'Ann']]);
  await page.goto(`${BASE}/online`);
  await bar.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Your name').waitFor();
  await page.reload();
  await bar.getByText('Not signed in').waitFor();
  assert.equal(state.sessions.filter((action) => action === 'guest').length, 1);
  done('became a guest by choice, and signing out made no other');

  // The session ends while the page is open: nobody plays on as a name unasked.
  await signIn(account);
  await page.getByText('Playing as Ada').waitFor();
  state.who = null;
  await page.getByRole('button', { name: 'Open a table' }).click();
  await page.getByRole('alert').getByText(/not signed in anymore/).waitFor();
  assert.deepEqual(asked, []);
  await page.getByLabel('Your name').waitFor();
  done('an ended session was noticed');

  // Accounts are gone: a known account stays, and a new page plays by name.
  await signIn(account);
  await page.getByText('Playing as Ada').waitFor();
  state.down = true;
  await focus();
  await bar.getByText(/Accounts is unavailable/).waitFor();
  await page.getByText('Playing as Ada').waitFor();
  await page.reload();
  await bar.getByText(/Accounts is unavailable/).waitFor();
  await page.getByLabel('Your name').fill('Ann');
  assert.deepEqual(await open(), [['/rooms', undefined, 'Ann']]);
  await save('SEAT22', { token: 'seat of Ada', account: account.id });
  await page.goto(`${BASE}/rooms/SEAT22`);
  await page.getByText(/Your account cannot be checked right now/).waitFor();
  state.down = false;
  await heard({ type: 'Join', session_token: 'seat of Ada' }, { type: 'Hello', token: 'game account-1' });
  done('did without accounts for a while');

  // Only the game server cannot reach accounts: everything waits, and nobody is sent to sign in.
  state.unchecked = true;
  await page.reload();
  await page.getByText(/Your account cannot be checked right now/).waitFor();
  await page.waitForTimeout(6000);
  assert.equal(await page.getByRole('heading', { name: /Sign in|not connected/ }).count(), 0);
  assert.equal((await saved('SEAT22')).token, 'seat of Ada');
  said.length = 0;
  state.unchecked = false;
  await page.getByText(/Your account cannot be checked right now/).waitFor({ state: 'hidden' });
  await page.goto(`${BASE}/online`);
  await page.getByText('Playing as Ada').waitFor();
  state.unchecked = true;
  asked.length = said.length = 0;
  await page.getByRole('button', { name: 'Open a table' }).click();
  await page.waitForTimeout(500);
  assert.equal(await page.getByRole('alert').count(), 0);
  state.unchecked = false;
  await seated();
  assert.deepEqual(asked.splice(0), [['/rooms', 'account-1', 'Ann']]);
  done('waited for the game server to reach accounts');

  // A turn alert opens the table. On a new device the account's seat is found.
  await save('OTHER2', { token: 'x', account: null });
  await page.goto(`${BASE}/rooms/SEAT22`);
  await heard({ type: 'Join', session_token: 'seat of Ada' }, { type: 'Hello', token: 'game account-1' });
  assert.deepEqual(asked.splice(0), [['/rooms/SEAT22/join', 'account-1', '']]);

  // Signed out there, one is asked to sign in, comes back to the page and has the seat.
  state.who = null;
  await save('OTHER2', { token: 'x', account: null });
  await page.goto(`${BASE}/rooms/SEAT22`);
  const back = new URL(await main.getByRole('link', { name: 'Sign in to get back to it' }).getAttribute('href'));
  assert.equal(back.searchParams.get('return_to'), '/flip7/rooms/SEAT22');
  assert.deepEqual(asked, []);
  state.who = account;
  await page.goto(back.origin + back.searchParams.get('return_to'));
  await heard({ type: 'Join', session_token: 'seat of Ada' }, { type: 'Hello', token: 'game account-1' });

  // The same with the seat saved here: it is kept, and signing in anywhere is enough.
  state.who = null;
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in to get back to your seat' }).waitFor();
  assert.equal(new URL(await main.getByRole('link', { name: 'Sign in', exact: true }).getAttribute('href')).searchParams.get('return_to'), '/flip7/rooms/SEAT22');
  assert.equal((await saved('SEAT22')).token, 'seat of Ada');
  said.length = 0;
  await signIn(account);
  await heard({ type: 'Join', session_token: 'seat of Ada' }, { type: 'Hello', token: 'game account-1' });
  done('got back to a seat from an alert, signed in or not');

  // A seat taken by name is not given up unasked.
  const nameless = { token: 'seat of a name', account: null };
  await save('SEAT22', nameless);
  asked.length = 0;
  await page.goto(`${BASE}/rooms/SEAT22`);
  await page.getByRole('heading', { name: 'Which seat do you want?' }).waitFor();
  assert.deepEqual([asked, await saved('SEAT22')], [[], nameless]);
  said.length = 0;
  await page.getByRole('button', { name: 'Keep the other seat' }).click();
  await heard({ type: 'Join', session_token: 'seat of a name' });
  assert.deepEqual(await saved('SEAT22'), nameless);
  await page.reload();
  await page.getByRole('button', { name: 'Play as Ada' }).click();
  await page.waitForFunction(() => localStorage.getItem('flip7:tables').includes('seat of Ada'));
  // One saved by another account is no use to this one.
  await save('SEAT22', { token: 'seat of Grace', account: 'account-2' });
  await page.goto(`${BASE}/rooms/SEAT22`);
  await page.waitForFunction(() => localStorage.getItem('flip7:tables').includes('seat of Ada'));
  done('was asked which of two seats to take');

  await context.close();
  assert.deepEqual(problems, []);
}

try {
  for (const [name, type] of Object.entries({ webkit, chromium })) {
    const browser = await type.launch();
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, colorScheme: 'light' };
    try {
      await states(browser, name);
      await party(browser, name);
      await waiting(browser, name, phone);
      await visit(browser, name, phone);
    } finally {
      await browser.close();
    }
  }
} finally {
  await app.close();
  await rm(out, { recursive: true, force: true });
}
