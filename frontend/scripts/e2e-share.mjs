// Shared replays, in Chromium and WebKit: a player makes a link, someone without
// an account opens it, and the player stops it. The server is the real one with
// accounts that exist only in memory (flip7-server/examples/share-server.rs), and
// the app is built with accounts turned on into a temporary folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { inspect } from './inspect.mjs';
import { cutOff, serveApp, startProgram } from './servers.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FRONTEND = path.join(ROOT, 'frontend');
const SHOTS = path.join(ROOT, 'docs/screenshots');
const TARGET = path.join(ROOT, 'target');
const API = 'http://127.0.0.1:3102';
const AXE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PHONE = { width: 390, height: 844 };

const out = await mkdtemp(path.join(tmpdir(), 'flip7-share-'));
await mkdir(SHOTS, { recursive: true });
execFileSync('cargo', ['build', '--package', 'flip7-server', '--example', 'share-server', '--target-dir', TARGET], { cwd: ROOT, stdio: 'inherit' });
execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', out, '--logLevel', 'error'], { cwd: FRONTEND, env: { ...process.env, VITE_ACCOUNTS_URL: 'on' }, stdio: 'inherit' });

async function check(browser, name, site) {
  const problems = [];
  const contexts = [];
  const done = (what) => console.log(`${name}: ${what}`);
  const visit = async (options) => {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'light', ...options });
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => cutOff(name, e, site) || problems.push(`${name}: ${e.message}`));
    return page;
  };
  /** Someone who played a finished game, signed in unless `who` says otherwise. */
  const player = async (options, who = 'full') => {
    const page = await visit(options);
    const game = await (await fetch(`${API}/api/test/game`, { method: 'POST' })).json();
    const session = { account: who && { id: game.account, name: 'Robin', kind: who }, token: game.token };
    await page.route('**/accounts/v1/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.includes('/session/')) {
        const { account, token } = session;
        return route.fulfill({ json: account ? { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 600, account } : { account: null } });
      }
      if (pathname.endsWith('/events')) return route.fulfill({ headers: { 'content-type': 'text/event-stream' }, body: ': hello\n\n' });
      return route.fulfill({ json: pathname.endsWith('/matchmaking/state') ? { state: 'none' } : [] });
    });
    return { page, game, session };
  };
  const button = (page, label) => page.getByRole('button', { name: label });
  const field = (page) => page.getByRole('textbox', { name: 'Link to this game' });
  const title = (page, text) => page.getByRole('heading', { level: 1, name: text }).waitFor();
  const focused = (page, text) => page.waitForFunction((text) => {
    let e = document.activeElement;
    if (e?.shadowRoot) e = e.shadowRoot.activeElement;
    return (e?.getAttribute('aria-label') ?? e?.textContent)?.trim() === text;
  }, text);
  const makeLink = async (page) => {
    await button(page, 'Share replay').click();
    await button(page, 'Make a link').click();
    await field(page).waitFor();
    const url = await field(page).inputValue();
    assert.match(url, new RegExp(`^${site}/shared/[0-9a-f]{40}$`));
    return url;
  };
  /** What a thumb or a screen reader would trip over, in both themes and at every size. */
  const fits = async (page, where, table) => {
    // Colors on their way from one theme to the other have too little contrast.
    const still = await page.addStyleTag({ content: '* { transition: none !important; }' });
    for (const [width, height, large] of [[320, 568], [390, 844], [568, 320], [320, 568, true]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((large) => (document.documentElement.style.fontSize = large ? '200%' : ''), large);
      await page.waitForTimeout(300);
      const at = `${name}, ${where} at ${width}x${height}${large ? ' 200%' : ''}`;
      const measure = () => page.evaluate(inspect, { table, large, scrolls: !table });
      let found = await measure();
      if (found.length) {
        // The table may still be finding its new size: only what stays counts.
        await page.waitForTimeout(1500);
        const still = await measure();
        found = found.filter((problem) => still.includes(problem));
      }
      const dialog = await page.evaluate(() => {
        const box = [...document.body.children].find((e) => e.shadowRoot?.querySelector('dialog'))?.shadowRoot.querySelector('dialog');
        if (!box) return null;
        const { left, right, top, bottom } = box.getBoundingClientRect();
        const wrong = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight ? ['the share dialog is off the screen'] : [];
        if (box.scrollWidth > box.clientWidth) wrong.push('the share dialog scrolls sideways');
        for (const e of box.querySelectorAll('button, input')) {
          const { width, height } = e.getBoundingClientRect();
          if (width && (width < 44 || height < 44)) wrong.push(`${e.textContent} is ${width}x${height}`);
        }
        return wrong;
      });
      // Under the dialog everything is covered, and measured without it.
      problems.push(...(dialog ?? found).map((problem) => `${at}: ${problem}`));
      if (large && name === 'webkit') await page.screenshot({ path: path.join(SHOTS, `share-${where}-large.png`) });
      for (const colorScheme of large ? [] : ['dark', 'light']) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(200);
        await page.evaluate(AXE);
        const rules = await page.evaluate(async () => (await window.axe.run(document, { rules: { 'label-content-name-mismatch': { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`));
        problems.push(...rules.map((rule) => `${at}, ${colorScheme}: ${rule}`));
        if (name === 'webkit') await page.screenshot({ path: path.join(SHOTS, `share-${where}-${width}-${colorScheme}.png`) });
      }
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));
    await still.evaluate((e) => e.remove());
    await page.setViewportSize(PHONE);
  };

  const { page, game, session } = await player();
  await page.goto(`${site}/replay/${game.id}`);
  await button(page, 'Share replay').waitFor();
  await fits(page, 'replay', true);
  const url = await makeLink(page);
  assert.ok(!url.includes(game.id));
  await page.getByText(/^Anyone with the link can watch this whole game/).waitFor();
  await fits(page, 'dialog', true);

  const watcher = await visit();
  const asked = [];
  watcher.on('request', (request) => asked.push(request.url()));
  await watcher.goto(url);
  await title(watcher, 'A game shared by Robin');
  assert.match(await watcher.title(), /^Shared replay/);
  assert.deepEqual(await watcher.getByLabel('Seat').locator('option').allTextContents().then((names) => names.slice(0, 2)), ['Robin', 'Player 2']);
  assert.ok(!(await watcher.content()).includes('Benedict'));
  assert.equal(await watcher.getByRole('alert').count(), 0);
  assert.equal(await button(watcher, 'Share replay').count(), 0);
  assert.match(await watcher.locator('meta[name=robots]').getAttribute('content'), /noindex/);
  assert.equal(await watcher.locator('meta[name=referrer]').getAttribute('content'), 'no-referrer');
  await fits(watcher, 'page', true);
  await watcher.getByRole('slider').press('End');
  await watcher.getByText(/ won$/).waitFor();
  await button(watcher, /^Review$/).click();
  await watcher.getByText('Draw luck').waitFor();
  assert.ok(!(await watcher.content()).includes('Benedict'));
  await button(watcher, /^Close$/).click();
  assert.ok(!asked.some((address) => address.includes('/accounts/')));
  await button(watcher, 'About this replay').click();
  await watcher.getByRole('link', { name: /as data/ }).waitFor();
  await fits(watcher, 'about', false);
  assert.equal(await watcher.getByRole('link', { name: /as data/ }).getAttribute('href'), new URL(url.replace('/shared/', '/api/shared/')).pathname);
  assert.deepEqual(asked.filter((address) => !address.startsWith(`${site}/`) && !/^(data|blob):/.test(address)), []);
  // Going on to the game is when accounts are asked who this is.
  const ensure = watcher.waitForRequest('**/accounts/v1/session/ensure');
  await watcher.getByRole('link', { name: 'Play Flip 7' }).click();
  await ensure;
  await button(watcher, 'Deal').waitFor();
  assert.equal(await watcher.locator('meta[name=robots]').count(), 0);
  done('shared a replay, and someone without an account watched it');

  // The link outlives the page. Everything works with the keyboard.
  await page.reload();
  await button(page, 'Share replay').press('Enter');
  await field(page).waitFor();
  assert.equal(await field(page).inputValue(), url);
  await button(page, 'Stop sharing').press('Enter');
  await page.getByText(/The old link no longer works/).waitFor();
  await focused(page, 'Make a link');
  await page.keyboard.press('Escape');
  await focused(page, 'Share replay');
  await watcher.goto(url);
  await title(watcher, 'This link does not work anymore');
  await fits(watcher, 'stopped', false);
  const renewed = await makeLink(page);
  assert.notEqual(renewed, url);
  await page.keyboard.press('Escape');
  done('stopped sharing for good, and made another link');

  // The session ends elsewhere, and so does the account.
  await button(page, 'Share replay').click();
  await field(page).waitFor();
  await fetch(`${API}/api/test/suspend/${game.account}`, { method: 'POST' });
  session.account = null;
  await button(page, 'Stop sharing').click();
  await page.getByText(/Sign in again to share this game/).waitFor();
  await watcher.goto(renewed);
  await title(watcher, 'This link does not work anymore');
  done('an account that is gone takes its links along');

  await watcher.route('**/api/shared/*', (route) => route.fulfill({ status: 422, body: 'Other version' }));
  await watcher.reload();
  await title(watcher, 'This replay cannot be played here');
  await watcher.unroute('**/api/shared/*');

  // At the table, where the result is a dialog too. The share sheet needs the tap itself.
  const end = await player();
  await end.page.addInitScript(([code, token, account]) => {
    localStorage.setItem('flip7:tables', JSON.stringify([[code, { token, account }]]));
    navigator.share = async (data) => void (window.sent = { ...data, active: navigator.userActivation?.isActive });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => void (window.copied = [text, navigator.userActivation?.isActive]) } });
  }, [end.game.code, end.game.session, end.game.account]);
  await end.page.goto(`${site}/rooms/${end.game.code}`);
  const result = end.page.getByRole('dialog', { name: / won!$/ });
  await result.getByRole('button', { name: 'Share replay' }).waitFor();
  await fits(end.page, 'result', false);
  const sent = await makeLink(end.page);
  await button(end.page, 'Send link').click();
  await end.page.waitForFunction(() => window.sent);
  assert.deepEqual(await end.page.evaluate(() => window.sent), { url: sent, title: 'Flip 7 replay', active: true });
  await button(end.page, 'Copy link').click();
  await end.page.getByText('Link copied.').waitFor();
  assert.deepEqual(await end.page.evaluate(() => window.copied), [sent, true]);
  await button(end.page, 'Close').click();
  await result.waitFor();
  await focused(end.page, 'Share replay');
  await button(end.page, 'Share replay').press('Enter');
  await field(end.page).waitFor();
  assert.equal(await field(end.page).inputValue(), sent);
  done('shared from the result of an online game');

  // Nobody else gets the button.
  for (const [who, token] of [[null, ''], ['full', 'not-a-player']]) {
    const other = await player({}, who);
    if (token) other.session.token = token;
    await other.page.goto(`${site}/replay/${other.game.id}`);
    await other.page.getByText('This replay cannot be opened').waitFor();
    assert.equal(await button(other.page, 'Share replay').count(), 0);
  }
  const guest = await player({}, 'guest');
  await guest.page.goto(`${site}/replay/${guest.game.id}`);
  const guests = await makeLink(guest.page);
  await guest.page.getByText(/You are a guest/).waitFor();
  done('offered it only to those who can share, guests included');

  // The service worker stays out of it.
  const app = await visit({ serviceWorkers: 'allow' });
  await app.goto(`${site}/`);
  await app.evaluate(() => navigator.serviceWorker.ready);
  await app.reload();
  await app.waitForFunction(() => navigator.serviceWorker.controller);
  const answer = await app.goto(guests);
  assert.equal(answer.fromServiceWorker(), false);
  await title(app, 'A game shared by Robin');
  const kept = await app.evaluate(async () => {
    const urls = [];
    for (const cache of await caches.keys()) urls.push(...(await (await caches.open(cache)).keys()).map(({ url }) => url));
    return urls;
  });
  assert.ok(kept.length > 0);
  assert.deepEqual(kept.filter((address) => /\/shared\/|\/api\//.test(address)), []);
  done('the service worker neither answered nor kept it');

  for (const context of contexts) await context.close();
  assert.deepEqual(problems, []);
}

let app;
let server;
try {
  app = await serveApp(out);
  server = await startProgram(path.join(TARGET, 'debug/examples/share-server'), { FLIP7_PORT: '3102', RUST_LOG: 'error' }, `${API}/api/meta`);
  for (const [name, type] of Object.entries({ webkit, chromium })) {
    const browser = await type.launch();
    try {
      await check(browser, name, app.url);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server?.kill();
  await app?.close();
  await rm(out, { recursive: true, force: true });
}
process.exit();
