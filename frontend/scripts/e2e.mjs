// Use the whole app like a person would, on a phone-sized page in Chromium and
// WebKit. Run `pnpm build` first.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { overlaps, strayCards, watchButtons } from './checks.mjs';
import { serveApp } from './servers.mjs';

const app = await serveApp();
const BASE = app.url;

async function check(name, engine) {
  const browser = await engine.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 660 }, hasTouch: true, acceptDownloads: true });
  await context.addInitScript(watchButtons);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const button = (label) => page.getByRole('button', { name: label });
  /** The buttons of a choice just made stay for a moment: one that goes before the click is no fault. */
  const choose = async (targets, which) => {
    try {
      await which.click({ timeout: 3000 });
    } catch (error) {
      if (await targets.count()) throw error;
    }
  };
  const done = (what) => console.log(`${name}: ${what}`);

  // A game against bots, played to the end by always stopping at 25.
  await page.goto(`${BASE}/`);
  await page.getByText('Instant').click();
  const compare = name === 'chromium';
  if (compare) {
    while (await button('Remove seat 3').count()) await button('Remove seat 3').click();
    await page.getByLabel(/^Bot in seat 2/).selectOption('Grandmaster');
  } else await page.getByText('Reshuffle', { exact: true }).click();
  await button('Deal').click();
  await page.waitForURL(/\/play\//);
  const url = page.url();
  let turns = 0;
  let reloaded = false;
  let wondered = 0;
  for (;;) {
    const next = button('Next round');
    const hit = page.locator('button:enabled', { hasText: /^Hit$/ });
    const target = page.getByRole('button', { name: /: choose / });
    const result = button('Play again');
    await next.or(hit).or(target).or(result).first().waitFor({ timeout: 20000 });
    if (await result.isVisible()) break;
    problems.push(...(await strayCards(page)));
    if (await next.isVisible()) {
      problems.push(...(await overlaps(page)));
      const wonder = button(/^What if/);
      if (await wonder.isVisible()) {
        await wonder.click();
        await page.getByText(/^(Bust on|Flip 7 on|Stopped by|The rest stays)/).first().waitFor();
        await button('Close').click();
        wondered++;
      }
      await next.click();
      continue;
    }
    if (await target.count()) {
      await choose(target, target.last());
      continue;
    }
    if (++turns === 6 && !reloaded) {
      const before = await page.getByRole('region', { name: 'You' }).innerText();
      await page.reload();
      await hit.waitFor();
      assert.equal(await page.getByRole('region', { name: 'You' }).innerText(), before);
      reloaded = true;
      done('a reload resumes the same position');
    }
    const stay = button(/^Stay/);
    const worth = Number((await stay.innerText()).match(/Bank (\d+)/)?.[1] ?? 0);
    await (worth >= 25 ? stay : hit).click();
    await page.waitForTimeout(30);
  }
  assert.ok(wondered > 0, 'nobody could ask what they would have drawn');
  problems.push(...(await overlaps(page)));
  done(`asked what if ${wondered} time(s)`);
  done(`played a game to the end in ${turns} decisions, with every card in its place`);

  const [download] = await Promise.all([page.waitForEvent('download'), button('Export').click()]);
  const file = await download.path();
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.format, 'flip7-game');

  // Replay it.
  const dialog = page.getByRole('dialog');
  const advice = dialog.getByText(/^Grandmaster would play:/);
  const checkAgreement = async () => {
    const rows = await advice.allTextContents();
    assert.ok(rows.length > 0);
    const matches = rows.filter(row => row.endsWith('Same choice')).length;
    assert.equal(rows.length, await button(/^See move /).count());
    assert.ok(await dialog.getByText(`Matched ${matches} of ${rows.length} eligible decisions.`).isVisible());
    assert.ok(await dialog.getByText(`Grandmaster agreement: ${(100 * (matches / rows.length)).toFixed(1)}%`).isVisible());
    assert.ok(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth));
    return rows;
  };
  let original;
  if (compare) {
    await page.getByRole('link', { name: 'Review decisions' }).click();
    await advice.first().waitFor({state: 'attached'});
    original = await checkAgreement();
    await page.getByLabel('Review seat').selectOption('1');
    assert.ok((await checkAgreement()).every(row => row.endsWith('Same choice')));
    await page.getByLabel('Review seat').selectOption('0');
    await button(/^Close$/).click();
    await page.setViewportSize({ width: 1280, height: 800 });
  } else await page.getByRole('link', { name: 'Watch replay' }).click();
  await page.getByRole('slider').waitFor();
  await button('Forward one move').click();
  await page.getByText(/^Move 1 of/).waitFor();
  await page.getByRole('slider').press('End');
  await page.getByText(/ won$/).waitFor();
  done('replayed it');
  await button(/^Review$/).click();
  await page.getByText('Draw luck').waitFor();
  if (compare) assert.deepEqual(await checkAgreement(), original);
  else assert.equal(await dialog.getByText(/Grandmaster/).count(), 0);
  await button(/^See move /).first().click();
  await page.setViewportSize({ width: 390, height: 660 });
  assert.equal(await page.getByRole('dialog').count(), 0);
  const insights = page.getByRole('region', { name: 'Replay insights' });
  const before = Number(await page.getByRole('slider').inputValue());
  await insights.getByRole('button', { name: 'Next insight' }).click();
  assert.ok(Number(await page.getByRole('slider').inputValue()) > before);
  await insights.getByRole('button', { name: 'Previous insight' }).click();
  assert.equal(Number(await page.getByRole('slider').inputValue()), before);
  await button('Hide insights').click();
  done('reviewed the decisions and returned to a move');

  // Import the file into an empty browser.
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await page.getByText('Games are saved here').waitFor();
  await page.getByLabel('Game file to import').setInputFiles(file);
  await page.waitForURL(/\/replay\//);
  await page.goto(`${BASE}/`);
  saved.record.rules_rev = 99;
  const tampered = { name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) };
  await page.getByLabel('Game file to import').setInputFiles(tampered);
  await page.getByText(/different version of the rules engine/).waitFor();
  await button('Cancel').click();
  done('imported it, and warned about a file from other rules');
  assert.notEqual(url, page.url());

  // Simulate, pause, resume, watch one.
  await page.goto(`${BASE}/simulator`);
  await button('Run').click();
  await page.getByRole('heading', { name: 'Results' }).waitFor();
  await button('Pause').click();
  await button('Resume').click();
  await page.getByText(/1,000 of 1,000 in/).waitFor({ timeout: 120000 });
  done(`simulated ${await page.getByText(/1,000 of 1,000 in/).innerText()} with one Strategist`);
  await page.getByRole('link', { name: 'Watch game 1', exact: true }).click();
  await page.getByRole('slider').waitFor();
  await page.goBack();
  await page.getByRole('heading', { name: 'Results' }).waitFor();

  // Rules: bust on purpose, then answer a scoring question.
  await page.goto(`${BASE}/rules`);
  const push = page.locator('#push');
  for (let i = 0; i < 6; i++) await push.locator('button:enabled', { hasText: /^Hit$/ }).click({ timeout: 15000 });
  await push.getByText(/^Bust! A second 12/).waitFor();
  await page.getByLabel('What is it worth?').fill('48');
  await button('Check').click();
  await page.getByText('Right!').waitFor();
  done('the rules page teaches a bust and marks a score');

  // Two people and a bot on one device: the table turns to whoever decides.
  await page.goto(`${BASE}/`);
  await page.getByText('Normal', { exact: true }).click();
  while (await button('Remove seat 3').count()) await button('Remove seat 3').click();
  await page.getByRole('button', { name: 'Person', exact: true }).click();
  await page.getByLabel('Name of the person in seat 1').fill('Sam');
  await page.getByLabel('Name of the person in seat 3').fill('Lee');
  await button('Deal').click();
  const enabled = (label) => page.locator('button:enabled', { hasText: label });
  const deciding = new Set();
  const ends = button('Next round');
  const skip = page.getByRole('button', { name: /^(Skip to the next person|Finish the round)$/ });
  let skips = 0;
  // The bot can be out before there is a turn of its to skip: then deal again.
  for (let round = 0; round < 6 && !skips; round++) {
    if (round) {
      await ends.click();
      await ends.waitFor({ state: 'hidden' });
    }
    for (let i = 0; i < 40 && !(await ends.isVisible()); i++) {
      const target = page.getByRole('button', { name: /: choose / });
      await ends.or(enabled(/^Hit$/)).or(target).or(skip).first().waitFor({ timeout: 20000 });
      if (await skip.isVisible()) {
        await skip.click();
        skips++;
        await skip.waitFor({ state: 'hidden' });
      } else if (await target.count()) await choose(target, target.first());
      else if (await enabled(/^Stay/).count()) {
        deciding.add(await page.locator('[data-seat]').last().getAttribute('data-seat'));
        await enabled(/^Stay/).click();
      } else if (await enabled(/^Hit$/).count()) await enabled(/^Hit$/).click();
      await page.waitForTimeout(50);
    }
    await ends.waitFor();
  }
  await page.waitForTimeout(700);
  problems.push(...(await strayCards(page)), ...(await overlaps(page)));
  assert.ok(deciding.size > 0 && !deciding.has('1'), `decided by ${[...deciding]}`);
  assert.ok(skips > 0, 'the skip button was offered');
  done(`shared a device between two people, skipping bot turns ${skips} time(s)`);

  // Offline, from the service worker.
  if (name === 'chromium') {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await context.setOffline(true);
    await page.goto(`${BASE}/bots`);
    await page.getByRole('heading', { name: 'Strategist' }).waitFor();
    done('works offline');
  }
  await browser.close();
  assert.deepEqual(problems, []);
}

/** How long the Strategist thinks, on the page and in the worker. */
async function time(name, engine) {
  const browser = await engine.launch();
  const page = await browser.newPage();
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: 'Deal' }).waitFor();
  const asset = await page.evaluate(async () => {
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    return entries.find((e) => e.includes('flip7_wasm') && e.endsWith('.wasm'));
  });
  const glue = await readFile(new URL('../pkg/flip7_wasm.js', import.meta.url), 'utf8');
  const measure = async ({ glue, asset }) => {
    const wasm = await import(URL.createObjectURL(new Blob([glue], { type: 'text/javascript' })));
    await wasm.default({ module_or_path: asset });
    const report = [];
    for (const players of [4, 8]) {
      const times = [];
      for (let seed = 0; seed < 5; seed++) {
        let { id, view } = JSON.parse(wasm.create_game(JSON.stringify({ names: Array(players).fill('Strategist'), seed })));
        while (view.action_needed.type !== 'GameOver') {
          const start = performance.now();
          const action = wasm.bot_action(id, 'Strategist');
          if ('player' in view.action_needed) times.push(performance.now() - start);
          view = JSON.parse(wasm.apply_action(id, action, false)).view;
        }
        wasm.free_game(id);
      }
      times.sort((a, b) => a - b);
      const average = times.reduce((a, b) => a + b, 0) / times.length;
      report.push(`${players} players: average ${average.toFixed(2)} ms, 95% ${times[Math.floor(times.length * 0.95)].toFixed(1)} ms, worst ${times.at(-1).toFixed(1)} ms over ${times.length} decisions`);
    }
    return report;
  };
  for (const line of await page.evaluate(measure, { glue, asset })) console.log(`${name}, page, ${line}`);
  const inWorker = await page.evaluate(
    ({ source, args }) =>
      new Promise((resolve, reject) => {
        const code = `onmessage = async ({ data }) => postMessage(await (${source})(data));`;
        const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })), { type: 'module' });
        worker.onmessage = (e) => resolve(e.data);
        worker.onerror = (e) => reject(new Error(e.message));
        worker.postMessage(args);
      }),
    { source: measure.toString(), args: { glue, asset } },
  );
  for (const line of inWorker) console.log(`${name}, worker, ${line}`);
  await browser.close();
}

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  await check(name, engine);
  await time(name, engine);
}
await app.close();
