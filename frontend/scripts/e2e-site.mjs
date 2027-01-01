// The app as it runs in production: on a host it shares with other games, behind a
// proxy that removes /flip7 from every request, with a real game server. Beside
// it are a page at /, another game at /skyjo/, and accounts where nobody is signed
// in. In Chromium and WebKit. Builds the app with accounts turned on.
//
//   pnpm e2e:site [--server=path/to/flip7-server] [--frontend=http://127.0.0.1:8080]
//
// `--frontend` takes the app from a running nginx with docker/nginx.conf.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { cutOff, startProgram } from './servers.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FRONTEND = path.join(ROOT, 'frontend');
const BASE = '/flip7';
const API = 'http://127.0.0.1:3102';
const TARGET = path.join(ROOT, 'target/e2e');
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const frontend = option('frontend');
const TYPES = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };

const temporary = await mkdtemp(path.join(tmpdir(), 'flip7-site-'));
const build = path.join(temporary, 'dist');
if (!frontend) {
  execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', build, '--logLevel', 'error'], { cwd: FRONTEND, env: { ...process.env, VITE_ACCOUNTS_URL: 'on' }, stdio: 'inherit' });
}
// The same as for `pnpm e2e:online`, but not told what to deal.
const program = option('server') ?? path.join(TARGET, 'release/flip7-server');
if (!option('server')) {
  execFileSync('cargo', ['build', '--release', '--package', 'flip7-server', '--bin', 'flip7-server', '--features', 'chosen-seed', '--target-dir', TARGET], { cwd: ROOT, stdio: 'inherit' });
}

/** As docker/nginx.conf does: the file, 404 for a missing asset, or else the app. */
function serveFile(pathname, response) {
  const file = path.join(build, path.normalize(decodeURIComponent(pathname)));
  const found = existsSync(file) && statSync(file).isFile();
  if (!found && pathname.startsWith('/assets/')) return response.writeHead(404).end();
  const served = found ? file : path.join(build, 'index.html');
  response.writeHead(200, { 'content-type': TYPES[path.extname(served)], 'cache-control': pathname.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache' }).end(readFileSync(served));
}

/** The host. `down` cuts it off, and `asked` is every path anyone asked it for. */
async function startHost() {
  const host = { down: false, asked: [], sessions: [] };
  const server = http.createServer((request, response) => {
    const { pathname, search } = new URL(request.url, 'http://host.invalid');
    if (host.down) return request.socket.destroy();
    host.asked.push(pathname);
    if (pathname === '/' || pathname === '/skyjo/') {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Other</title><h1>${pathname}</h1>`);
    }
    if (pathname.startsWith('/accounts/v1/session/')) {
      host.sessions.push(pathname.split('/').at(-1));
      return response.writeHead(200, { 'content-type': 'application/json' }).end('{"account":null}');
    }
    if (pathname === BASE) return response.writeHead(308, { location: `${BASE}/` }).end();
    if (!pathname.startsWith(`${BASE}/`)) return response.writeHead(404).end();
    const inner = pathname.slice(BASE.length);
    if (!inner.startsWith('/api/') && !frontend) return serveFile(inner, response);
    const upstream = http.request(new URL(inner + search, inner.startsWith('/api/') ? API : frontend), { method: request.method, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  server.on('upgrade', (request, socket, head) => {
    host.asked.push(request.url);
    socket.on('error', () => {});
    if (host.down || !request.url.startsWith(`${BASE}/api/`)) return socket.destroy();
    const { hostname, port } = new URL(API);
    const upstream = net.connect(port, hostname, () => {
      const headers = request.rawHeaders.map((part, i) => (i % 2 ? `${part}\r\n` : `${part}: `)).join('');
      upstream.write(`GET ${request.url.slice(BASE.length)} HTTP/1.1\r\n${headers}\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  host.origin = `http://localhost:${server.address().port}`;
  host.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return host;
}

const inside = (pathname) => pathname === '/' || pathname.startsWith(`${BASE}/`);

async function check(browser, name) {
  const host = await startHost();
  const site = host.origin + BASE;
  const problems = [];
  const done = (what) => console.log(`${name}: ${what}`);
  const person = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => {
      if (location.pathname.startsWith('/flip7')) localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' }));
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void (window.copied = text) } });
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => cutOff(name, e, host.origin) || problems.push(`${name}: ${e.message}`));
    return page;
  };
  const button = (page, label, exact = false) => page.getByRole('button', { name: label, exact });
  const linksStayInside = async (page) => {
    const paths = await page.$$eval('a[href]', (links) => links.filter((link) => link.origin === location.origin && !link.pathname.startsWith('/accounts/')).map((link) => link.pathname));
    assert.deepEqual(paths.filter((p) => !inside(p)), [], page.url());
  };
  /** Do what the page asks for, if anything: bank early and give cards to the last who may have them. */
  const act = async (page) => {
    const target = page.getByRole('button', { name: /: choose / });
    const stay = page.locator('button:enabled', { hasText: /^Stay/ });
    const go = page.locator('button:enabled', { hasText: /^(Next round|Hit)$/ });
    for (const locator of [target.last(), stay, go.first()]) {
      if (!(await locator.count())) continue;
      if (locator === stay && Number((await stay.innerText({ timeout: 500 }).catch(() => '')).match(/Bank (\d+)/)?.[1] ?? 0) < 20) continue;
      await locator.click({ timeout: 500 }).catch(() => {});
      return;
    }
    await page.waitForTimeout(40);
  };
  /** Their place at the table is a button while they have a card to give away. */
  const seated = (page) => page.getByRole('region', { name: 'You' }).or(page.getByRole('button', { name: /: choose You,/ })).first().waitFor();
  const localGame = async (page) => {
    await button(page, 'Deal').click();
    await page.waitForURL(/\/flip7\/play\//);
    // The next round only comes once every bot has had its turns.
    const end = Date.now() + 60_000;
    while (!(await button(page, 'Next round').isVisible())) {
      assert.ok(Date.now() < end, 'the bots did not finish a round');
      await act(page);
    }
  };

  // What other games have in the same browser.
  const ann = await person();
  // Their page stays open: WebKit under Playwright empties caches that no page uses.
  const other = await ann.context().newPage();
  await other.goto(`${host.origin}/skyjo/`);
  await other.evaluate(async () => {
    for (const cache of ['skyjo-precache-v2-/skyjo/', 'old-assets', 'knows-parties']) await (await caches.open(cache)).put('/skyjo/x', new Response('kept'));
    localStorage.setItem('skyjo:settings', 'kept');
  });
  await ann.goto(site);
  await button(ann, 'Deal').waitFor();
  assert.equal(ann.url(), `${site}/`);
  assert.equal(await ann.getByRole('link', { name: 'All games' }).getAttribute('href'), '/');
  await linksStayInside(ann);
  await ann.evaluate(() => navigator.serviceWorker.ready);
  assert.deepEqual(await ann.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope)), [`${site}/`]);
  const manifest = await ann.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  for (const where of [manifest.id, manifest.start_url, manifest.scope]) assert.equal(where, `${BASE}/`);
  for (const { src } of manifest.icons) assert.equal((await fetch(host.origin + src)).headers.get('content-type')?.startsWith('image/'), true, src);
  done('home, manifest and worker are under /flip7/');

  await localGame(ann);
  const before = await ann.getByRole('region', { name: 'You' }).innerText();
  await ann.reload();
  await button(ann, 'Next round').waitFor();
  assert.equal(await ann.getByRole('region', { name: 'You' }).innerText(), before);
  // The router's own way home ends in a slash too, or the worker would not cover it.
  await ann.goto(`${site}/rules`);
  await ann.getByRole('link', { name: 'Flip 7', exact: true }).click();
  await button(ann, 'Deal').waitFor();
  assert.equal(ann.url(), `${site}/`);
  done('a game against bots, and a reload in the middle');

  // Online, with nothing but names.
  await ann.goto(`${site}/online`);
  await ann.getByLabel('Your name').fill('Ann');
  await button(ann, 'Open a table').click();
  await button(ann, 'Invite').click();
  const invite = await ann.waitForFunction(() => window.copied).then((copied) => copied.jsonValue());
  assert.match(invite, new RegExp(`^${site}/rooms/[A-Z2-9]{6}$`));
  const bob = await person();
  await bob.goto(invite);
  await bob.getByLabel('Your name').fill('Bob');
  await button(bob, 'Take a seat').click();
  await bob.getByText('Waiting for Ann to deal.').waitFor();
  await button(ann, 'Deal').click();
  await seated(bob);
  let reloaded = false;
  const end = Date.now() + 240_000;
  while (!(await bob.getByRole('heading', { name: / won!$/ }).count())) {
    assert.ok(Date.now() < end, 'the online game took too long');
    if (!reloaded && (await bob.getByText(/^Round 2/).count())) {
      await bob.reload();
      await seated(bob);
      reloaded = true;
    }
    for (const page of [ann, bob]) await act(page);
  }
  assert.ok(reloaded);
  assert.ok(host.asked.some((p) => /^\/flip7\/api\/rooms\/\w+\/ws$/.test(p)));
  done('an online game by invitation, with a reload in the middle');

  await bob.getByRole('link', { name: 'Watch replay' }).click();
  await bob.waitForURL(/\/flip7\/replay\/[\w-]+$/);
  const cy = await person();
  await cy.goto(bob.url());
  await cy.getByRole('slider').press('End');
  await cy.getByText(/ won$/).waitFor();
  done('a replay link in another browser');

  const party = `${site}/party/${randomUUID()}`;
  await cy.goto(`${party}#name=Cy`);
  await cy.getByText('Cy (you)').waitFor();
  const di = await person();
  await di.goto(party);
  await di.getByLabel('Your name').fill('Di');
  await button(di, 'Join').click();
  await di.getByText('2 of 8').waitFor();
  assert.equal(di.url(), cy.url());
  done('a party link');

  // A scorecard for real cards, by someone who has never been here: no sign-in, no guest.
  const ed = await person();
  const asked = host.sessions.length;
  await ed.goto(`${site}/scorecard`);
  await ed.getByLabel('Name of player 1').fill('Ed');
  await ed.getByLabel('Name of player 2').fill('Flo');
  await button(ed, 'Start scoring').click();
  await ed.waitForURL(new RegExp(`^${site}/scorecard/[\\w-]+$`));
  const card = ed.url();
  await ed.getByLabel('Round 1, Ed', { exact: true }).fill('150');
  await ed.keyboard.press('Enter');
  await ed.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Round 1, Flo');
  await ed.keyboard.type('20');
  await ed.keyboard.press('Enter');
  await ed.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Round 2, Ed');
  await ed.keyboard.type('60');
  await ed.getByLabel('Round 2, Ed', { exact: true }).and(ed.locator('[value="60"]')).waitFor();
  await ed.getByLabel('Round 2, Flo: bust').click();
  await ed.getByRole('heading', { name: 'Ed wins!' }).waitFor();
  await ed.reload();
  await ed.getByRole('heading', { name: 'Final standings' }).waitFor();
  // Signing in is only offered, to save the finished game, never asked for.
  assert.equal(await ed.getByRole('link', { name: /sign in/i }).count(), 1);
  await ed.getByRole('region', { name: 'Save to an account' }).getByRole('link', { name: 'Sign in' }).waitFor();
  assert.ok(host.sessions.slice(asked).every((action) => action === 'ensure'), 'the scorecard made a guest');
  await linksStayInside(ed);
  done('a scorecard for a table game, without an account');

  for (const deep of ['/scorecard', '/online', '/rules', '/bots', '/simulator', '/gallery', '/replay?bots=Racer,Banker&seed=7&game=3']) {
    await di.goto(site + deep);
    await di.reload();
    await di.locator('h1').first().waitFor({ state: 'attached' });
    assert.equal(di.url(), site + deep);
    await linksStayInside(di);
  }
  done('every page opens by its address');

  for (const path of ['/', '/skyjo/']) {
    await ann.goto(host.origin + path);
    assert.equal(await ann.evaluate(() => navigator.serviceWorker.controller), null, path);
  }
  const left = await ann.evaluate(async () => {
    const urls = {};
    for (const name of await caches.keys()) urls[name] = (await (await caches.open(name)).keys()).map(({ url }) => new URL(url).pathname);
    return { urls, storage: Object.keys(localStorage) };
  });
  for (const cache of ['skyjo-precache-v2-/skyjo/', 'old-assets', 'knows-parties']) assert.deepEqual(left.urls[cache], ['/skyjo/x'], cache);
  const own = Object.entries(left.urls).filter(([, urls]) => !urls.includes('/skyjo/x'));
  assert.ok(own.length > 0);
  for (const [cache, urls] of own) {
    assert.match(cache, /^flip7-/);
    assert.deepEqual(urls.filter((url) => !url.startsWith(`${BASE}/`) || url.startsWith(`${BASE}${BASE}`)), []);
  }
  assert.deepEqual(left.storage.filter((key) => !key.startsWith('flip7:')), ['skyjo:settings']);
  done('other games keep their pages, caches and storage');

  await ann.goto(`${site}/`);
  await ann.waitForFunction(() => navigator.serviceWorker.controller);
  host.down = true;
  await ann.reload();
  await localGame(ann);
  await ann.goto(`${site}/bots`);
  await ann.getByRole('heading', { name: 'Strategist' }).waitFor();
  await ed.goto(card).catch(() => {});
  await ed.waitForFunction(() => navigator.serviceWorker.controller);
  await ed.reload();
  await ed.getByRole('heading', { name: 'Final standings' }).waitFor();
  await ed.goto(`${site}/scorecard`);
  await ed.getByRole('heading', { name: 'Your scorecards' }).waitFor();
  host.down = false;
  done('offline: a reload, a game against bots, a scorecard and a page by its address');

  const strays = host.asked.filter((p) => !p.startsWith(`${BASE}/`) && !p.startsWith('/accounts/v1/') && !['/', '/skyjo/', BASE, '/favicon.ico'].includes(p));
  assert.deepEqual([...new Set(strays)], []);
  assert.ok(host.sessions.length > 0 && host.sessions.every((action) => action === 'ensure'), 'it made a guest');
  for (const page of [ann, bob, cy, di, ed]) await page.context().close();
  host.close();
  assert.deepEqual(problems, []);
  done('asked for nothing outside, and made no guests');
}

let server;
try {
  const env = { FLIP7_PORT: '3102', ADMIN_ADDR: '', STATE_DIR: path.join(temporary, 'state'), RUST_LOG: 'error' };
  server = await startProgram(program, env, `${API}/api/meta`);
  for (const [name, type] of Object.entries({ chromium, webkit })) {
    const browser = await type.launch();
    try {
      await check(browser, name);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.kill();
  await rm(temporary, { recursive: true, force: true });
}
process.exit();
