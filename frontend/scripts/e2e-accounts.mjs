// What the app does with accounts, against a stand-in for that service: who you
// are, your tables, finding opponents and handing in finished games. Builds the
// app with accounts turned on into a temporary folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { serveApp } from './servers.mjs';

const FRONTEND = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(FRONTEND, '../docs/screenshots');
const ACCOUNTS = 'https://accounts.example';
const out = await mkdtemp(path.join(tmpdir(), 'flip7-accounts-'));
execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', out, '--logLevel', 'error'], {
  cwd: FRONTEND,
  env: { ...process.env, VITE_ACCOUNTS_URL: ACCOUNTS },
  stdio: 'inherit',
});
const app = await serveApp(out);
const BASE = app.url;

const account = { id: 'account-1', name: 'Ada', kind: 'full' };
const frame = (who) => `<script>addEventListener('message', (e) => {
  const { protocol, id, scope } = e.data;
  const result = { access_token: scope + '-token', expires_at: Date.now() / 1000 + 600, account: ${JSON.stringify(who)} };
  e.source.postMessage({ protocol, id, type: 'token', result }, e.origin);
})</script>`;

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
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  let queue = { state: 'none' };
  let rooms = [];
  let who = { ...account, kind: 'guest' };
  let refuse = false;
  const asked = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const json = (route, body, status = 200) => route.fulfill({ status, headers: cors, json: body });

  await context.route(`${ACCOUNTS}/**`, (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: frame(who) });
    assert.equal(request.headers().authorization, 'Bearer accounts-token');
    if (pathname === '/v1/me/games') return json(route, []);
    if (pathname === '/v1/matchmaking/state') return json(route, queue);
    if (pathname === '/v1/events') return route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': hello\n\n' });
    if (pathname === '/v1/matchmaking/queue') {
      if (refuse) return json(route, { error: 'forbidden' }, 403);
      asked.push([request.method(), request.postDataJSON()]);
      const wanted = request.postDataJSON();
      queue = wanted ? { state: 'queued', partition: { game: 'flip7', pool: wanted.pool } } : { state: 'none' };
      return json(route, {});
    }
    if (pathname === '/v1/matchmaking/requests/r1/accept') {
      asked.push(['ACCEPT']);
      return json(route, {});
    }
    return json(route, {}, 404);
  });
  await context.route('**/api/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/meta') {
      return json(route, {
        bots: [],
        accounts: { public_url: ACCOUNTS, rated_pool: 'flip7:ffa', casual_pool: 'flip7:casual', variant: 'standard', rules_version: '1' },
      });
    }
    if (pathname.startsWith('/api/me/') || pathname.startsWith('/api/history')) {
      assert.equal(request.headers().authorization, 'Bearer game-token');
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
  const become = async (state) => {
    queue = state;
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
  assert.equal(await matching.getByRole('link', { name: 'Save account' }).getAttribute('href'), `${ACCOUNTS}/login?op=upgrade&return_to=${encodeURIComponent(BASE)}`);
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

  who = account;
  await page.reload();
  await page.getByText('Playing as Ada').waitFor();
  assert.equal(await page.getByLabel('Your name').count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Return' }).getAttribute('href'), '/rooms/ABC234');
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
    ['JOIN', 'Bearer game-token'],
    ['SAID', { type: 'Join', session_token: 'seat' }],
    ['SAID', { type: 'Hello', token: 'game-token' }],
  ]);

  // A finished game against a bot goes into the history.
  await become({ state: 'none' });
  await context.addInitScript(() => localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' })));
  await page.goto(BASE);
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

/** Games that end while the account is not connected, as happens in Safari. */
async function waiting(browser, name, options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  await context.addInitScript(() => localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' })));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const json = (route, body, status = 200) => route.fulfill({ status, headers: cors, json: body });
  /** Who is signed in, or `null` when the browser keeps it from the app. */
  let who = null;
  const sent = [];
  await context.route(`${ACCOUNTS}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (pathname === '/who') return json(route, who);
    if (pathname === '/frame') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<script>addEventListener('message', async (e) => {
          const { protocol, id, scope } = e.data;
          const account = await (await fetch('/who')).json();
          const result = account && { access_token: scope + ' ' + account.id, expires_at: Date.now() / 1000 + 600, account };
          e.source.postMessage({ protocol, id, ...(result ? { type: 'token', result } : { type: 'error', code: 'unauthorized' }) }, e.origin);
        })</script>`,
      });
    }
    if (!who) return json(route, { error: 'unauthorized' }, 401);
    if (pathname === '/v1/matchmaking/state') return json(route, { state: 'none' });
    if (pathname === '/v1/events') return route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: ': hello\n\n' });
    return json(route, []);
  });
  await context.route('**/api/**', (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname !== '/api/history/local') return json(route, {}, 404);
    sent.push([request.headers().authorization, request.postDataJSON().client_game_id]);
    return json(route, {});
  });
  const connect = async (account) => {
    who = account;
    const ready = account && page.waitForResponse(`${ACCOUNTS}/v1/matchmaking/state`);
    await page.goto(BASE);
    await ready;
    await page.waitForTimeout(500);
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
    }, `/play/${id}`);
    await page.locator('[data-table]').waitFor();
    return id;
  };
  const result = page.getByRole('dialog', { name: /won!$/ });
  const note = page.getByRole('status').filter({ hasText: 'waiting to be added to your history' }).getByText(/^This game is waiting/);
  const question = page.getByRole('status').filter({ hasText: 'Add this game to your history?' });
  const ada = 'Bearer game account-1';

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
  await page.getByRole('button', { name: 'Add', exact: true }).press('Enter');
  await question.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'page');
  await page.waitForTimeout(500);
  assert.deepEqual(sent.splice(0), [[ada, first]]);
  assert.equal((await page.locator('main').boundingBox()).height, 844);

  // The connection is lost before a game ends, and comes back on the same page.
  // It goes first: the bots may need no time at all for the last moves.
  // The page is new, so it has no token for the game left over.
  await connect(account);
  who = null;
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
  who = account;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await note.waitFor({ state: 'hidden', timeout: 10_000 });
  assert.deepEqual(sent.splice(0), [[ada, second]]);
  assert.deepEqual(await again.boundingBox(), place, 'the buttons moved');

  // Somebody else's account leaves it alone.
  await connect(account);
  who = null;
  const third = await nearlyOver();
  await playUntil(page, () => result.isVisible(), 'the third game did not end');
  await note.waitFor();
  await connect({ ...account, id: 'account-2', name: 'Grace' });
  assert.deepEqual(sent, []);
  await connect(account);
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
    silent: (route) => route.fulfill({ contentType: 'text/html', body: '' }),
    blocked: (route) => route.abort(),
    hanging: () => {},
  };
  for (const [how, answer] of Object.entries(answers)) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    let asked;
    await context.route(`${ACCOUNTS}/**`, answer);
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

try {
  for (const [name, type] of Object.entries({ webkit, chromium })) {
    const browser = await type.launch();
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, colorScheme: 'light' };
    try {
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
