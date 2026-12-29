// Two people play online, one in Chromium and one in WebKit, against a real
// server that is killed in the middle of a Flip Three. Run against a build:
// `cargo build --release -p flip7-server && pnpm build`, then `pnpm e2e:online`.
// It starts the server and the preview itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { overlaps, strayCards, watchButtons } from './checks.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SHOTS = path.join(ROOT, 'docs/screenshots');
const BASE = 'http://localhost:5184';
const SERVER = 'http://127.0.0.1:3102';
const PHONE = { width: 390, height: 844 };
const SHORT = { width: 390, height: 660 };
const DESKTOP = { width: 1440, height: 900 };
const state = await mkdtemp(path.join(tmpdir(), 'flip7-e2e-'));
const problems = [];
const began = Date.now();
const done = (what) => console.log(`${((Date.now() - began) / 1000).toFixed(0)} s: ${what}`);

async function until(what, test, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await test();
    if (result) return result;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
const answers = (url) => fetch(url).then((r) => r.ok, () => false);

let server;
async function startServer() {
  server = spawn(path.join(ROOT, 'target/release/flip7-server'), [], {
    env: { ...process.env, FLIP7_PORT: '3102', ADMIN_ADDR: '127.0.0.1:9192', STATE_DIR: state, RUST_LOG: 'warn' },
    stdio: 'inherit',
  });
  await until('the server starts', () => answers(`${SERVER}/api/meta`));
}
async function killServer() {
  const gone = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGKILL');
  await gone;
}

const preview = spawn('pnpm', ['exec', 'vite', 'preview'], { cwd: path.join(ROOT, 'frontend'), stdio: 'ignore' });

/** A person with a browser, who remembers the last table the server sent. */
async function person(name, browser, options, settings) {
  const context = await browser.newContext(options);
  await context.addInitScript(watchButtons);
  await context.addInitScript((s) => {
    if (!localStorage.getItem('flip7:settings')) localStorage.setItem('flip7:settings', JSON.stringify(s));
  }, settings);
  const me = { name, context, view: undefined, frames: 0 };
  await openPage(me);
  return me;
}

async function openPage(me) {
  const page = await me.context.newPage();
  me.page = page;
  page.on('pageerror', (e) => problems.push(`${me.name}: ${e.message}`));
  page.on('websocket', (ws) => {
    ws.on('framereceived', ({ payload }) => {
      const message = JSON.parse(payload);
      me.frames++;
      if (message.view) me.view = message.view;
      if (/"seed"|state_hash/.test(payload)) problems.push(`${me.name} was sent a secret`);
    });
  });
  me.button = (name, options) => page.getByRole('button', { name, ...options });
}

/** Do whatever the page asks of this person, if anything. They stay with `enough` points. */
async function act(me, enough) {
  const { page } = me;
  const next = page.locator('button:enabled', { hasText: /^Next round$/ });
  const hit = page.locator('button:enabled', { hasText: /^Hit$/ });
  const target = page.getByRole('button', { name: /: choose / });
  const click = async (locator) => {
    // It may be gone by the time it is clicked.
    await locator.click({ timeout: 1000 }).catch(() => {});
    return true;
  };
  if (await next.count()) return click(next);
  if (await target.count()) return click(target.last());
  if (!(await hit.count())) return false;
  const stay = me.button(/^Stay/);
  const worth = Number((await stay.innerText({ timeout: 1000 }).catch(() => '')).match(/Bank (\d+)/)?.[1] ?? 0);
  return click(worth >= enough && (await stay.isEnabled()) ? stay : hit);
}

/** Someone has to give away a card they drew during a Flip Three. */
const midFlipThree = (view) =>
  view?.action_needed.type === 'ChooseTarget' &&
  view.stack.some((f) => (f.type === 'flip_three' && f.remaining > 0) || f.type === 'resolve');

const shot = (me, name) => me.page.screenshot({ path: path.join(SHOTS, `online-${name}.png`) });

const browsers = [];
try {
  await mkdir(SHOTS, { recursive: true });
  await startServer();
  await until('the preview starts', () => answers(BASE));
  browsers.push(await chromium.launch(), await webkit.launch());
  const touch = { viewport: PHONE, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' };
  const alice = await person('Alice', browsers[0], touch, { speed: 'fast' });
  const bob = await person('Bob', browsers[1], { viewport: DESKTOP, colorScheme: 'dark' }, { speed: 'fast' });

  // Alice opens a table and Bob follows her link.
  await alice.page.goto(BASE);
  await alice.page.getByRole('link', { name: 'Tables' }).click();
  await alice.page.getByLabel('Your name').fill('Alice');
  await shot(alice, 'menu-phone');
  await alice.button('Open a table').click();
  await alice.page.waitForURL(/\/rooms\/[A-Z2-9]{6}$/);
  const table = alice.page.url();
  await bob.page.goto(table);
  await bob.page.getByLabel('Your name').fill('Bob');
  await shot(bob, 'door-desktop');
  await bob.button('Take a seat').click();
  await bob.page.getByText('Waiting for Alice to deal.').waitFor();
  await alice.button('Bot', { exact: true }).click();
  await alice.page.getByLabel('Bot in seat 3').selectOption('Banker');
  await alice.page.getByText('Bust odds', { exact: true }).click();
  await bob.page.getByText('Bust odds are shown.').waitFor();
  await shot(alice, 'lobby-phone');
  await shot(bob, 'lobby-desktop');
  await alice.page.setViewportSize(SHORT);
  await shot(alice, 'lobby-short-phone');
  await alice.page.setViewportSize(PHONE);

  // Someone who watches gets no buttons.
  const eve = await person('Eve', browsers[0], { viewport: PHONE, deviceScaleFactor: 2, colorScheme: 'dark' }, { speed: 'fast' });
  await eve.page.goto(table);
  await eve.page.getByLabel('Your name').fill('Eve');
  await eve.button('Watch').click();
  await eve.page.getByText('Watching: Eve').waitFor();
  await alice.button('Deal').click();
  await eve.page.getByText('You are watching.').waitFor();
  assert.equal(await eve.button('Hit').count(), 0);
  done('opened a table, joined it by link, and one more is watching');

  let games = 1;
  let killed = false;
  let dropped = false;
  let shots = 0;
  let checks = 0;
  const people = [alice, bob];
  const start = Date.now();
  for (;;) {
    assert.deepEqual(problems, []);
    assert.ok(Date.now() - start < 1_800_000, 'it took too long');
    if (!killed && midFlipThree(alice.view) && alice.view.action_count === bob.view.action_count) {
      const before = structuredClone(alice.view);
      const frames = [alice.frames, bob.frames];
      // Bots may move on by themselves.
      const waitingFor = before.action_needed.player;
      if (waitingFor < 2) {
        await killServer();
        await alice.page.getByText('Reconnecting…').waitFor();
        await shot(alice, 'reconnecting-phone');
        await startServer();
        await until('both are back', () => alice.frames > frames[0] && bob.frames > frames[1]);
        await alice.page.getByText('Reconnecting…').waitFor({ state: 'hidden' });
        assert.deepEqual(alice.view, before);
        assert.deepEqual(bob.view.players, before.players);
        assert.deepEqual(bob.view.action_needed, before.action_needed);
        killed = true;
        done(`killed the server during a Flip Three in round ${before.round_number}; both came back to the same table`);
        continue;
      }
    }
    if (!dropped && alice.view?.round_number === 2 && alice.view.turn !== null) {
      // Bob closes the page. Alice sees it, and he gets his seat back.
      await bob.page.close();
      await alice.page.getByLabel('Not connected').first().waitFor();
      await shot(alice, 'away-phone');
      await openPage(bob);
      await bob.page.goto(table);
      await bob.page.getByRole('region', { name: 'You' }).or(bob.button(/: choose You,/)).first().waitFor();
      assert.equal(await bob.page.locator('[data-seat]').last().getAttribute('data-seat'), '1');
      await alice.page.getByLabel('Not connected').first().waitFor({ state: 'hidden' });
      dropped = true;
      done('Bob closed the page and came back to his own seat');
      continue;
    }
    const over = alice.view?.action_needed.type === 'GameOver';
    if (over) {
      for (const me of people) await me.page.getByRole('heading', { name: / won!$/ }).waitFor({ timeout: 30_000 });
      if (killed && dropped) break;
      done(`game ${games} is over after ${alice.view.round_number} rounds`);
      assert.ok(++games < 12, 'nobody was asked anything during a Flip Three');
      await alice.button('Play again').click();
      await alice.button('Deal').click();
      await until('the next game starts', () => alice.view.action_needed.type !== 'GameOver');
      await until('Bob has it too', () => bob.view.action_needed.type !== 'GameOver');
      continue;
    }
    let busy = false;
    for (const me of people) {
      const can = me === alice && (await me.page.locator('button:enabled', { hasText: /^Hit$/ }).count());
      if (can && shots === 0 && me.view.round_number > 1) {
        shots++;
        await shot(alice, 'turn-phone');
        await alice.page.setViewportSize(SHORT);
        await alice.page.waitForTimeout(400);
        await shot(alice, 'turn-short-phone');
        await alice.page.setViewportSize(PHONE);
        await until('Bob has caught up', () => bob.page.getByText(/^Alice/).count());
        await bob.page.waitForTimeout(1500);
        await shot(bob, 'waiting-desktop');
        await shot(eve, 'watching-phone');
        problems.push(...(await strayCards(bob.page)));
      }
      // Taking more cards makes the Flip Three this waits for more likely.
      if (await act(me, killed ? 25 : 45)) busy = true;
      if (shots === 1 && me === alice && (await me.page.getByText(/^Waiting for /).count())) {
        shots++;
        await shot(alice, 'round-over-phone');
      }
    }
    if (++checks % 40 === 0) problems.push(...(await strayCards(alice.page)));
    if (!busy) await alice.page.waitForTimeout(80);
  }
  done(`finished ${games} game(s) with ${alice.view.names.length} at the table`);
  for (const me of people) {
    await me.page.getByRole('link', { name: 'Watch replay' }).waitFor();
    await me.page.waitForTimeout(400);
  }
  await shot(alice, 'result-phone');
  await shot(bob, 'result-desktop');
  for (const me of [alice, bob, eve]) problems.push(...(await overlaps(me.page)));

  // The replay, from the server.
  const winner = await bob.page.getByRole('heading', { name: / won!$/ }).innerText();
  await bob.page.getByRole('link', { name: 'Watch replay' }).click();
  await bob.page.getByRole('slider').press('End');
  await bob.page.getByText(/ won$/).waitFor();
  await bob.page.waitForTimeout(800);
  assert.equal(await bob.page.getByRole('alert').count(), 0, 'the replay does not match the game');
  await shot(bob, 'replay-desktop');
  done(`replayed the server's record (${winner})`);

  // Two windows, one seat.
  const second = await alice.context.newPage();
  await second.goto(table);
  await alice.page.getByRole('heading', { name: 'Open somewhere else' }).waitFor();
  await second.close();
  await alice.button('Play here').click();
  await alice.page.getByRole('heading', { name: 'Open somewhere else' }).waitFor({ state: 'hidden' });
  await alice.page.goto(`${BASE}/rooms/AAAAAA`);
  await alice.page.getByRole('heading', { name: 'There is no such table' }).waitFor();
  done('one seat in two windows, and a table that does not exist');
} finally {
  for (const browser of browsers) await browser.close();
  server?.kill('SIGKILL');
  preview.kill();
  await rm(state, { recursive: true, force: true });
}
assert.deepEqual(problems, []);
