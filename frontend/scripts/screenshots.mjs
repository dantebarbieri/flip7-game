// Take the gallery screenshots in docs/screenshots. Run `pnpm build` first.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { overlaps, strayCards, watchButtons } from './checks.mjs';
import { serveApp } from './servers.mjs';

const server = await serveApp();
const BASE = server.url;
const OUT = path.resolve(import.meta.dirname, '../../docs/screenshots');
const PHONE = { width: 390, height: 844 };
/** The same phone with Safari's toolbars showing. */
const SHORT = { width: 390, height: 660 };
const DESKTOP = { width: 1440, height: 900 };

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const problems = [];

async function open(url, viewport, colorScheme, reducedMotion = 'no-preference') {
  const context = await browser.newContext({
    viewport,
    colorScheme,
    reducedMotion,
    deviceScaleFactor: viewport === DESKTOP ? 1 : 2,
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`${url}: ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && problems.push(`${url}: ${message.text()}`));
  await page.goto(BASE + url);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) problems.push(`${url} at ${viewport.width}px scrolls sideways by ${overflow}px`);
  return page;
}

const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });

/** Hit, Stay, the deck and my own line must never need scrolling. */
async function checkVisible(page, name) {
  const { height } = page.viewportSize();
  const choices = page.getByRole('group', { name: /^Who gets/ });
  const parts = {
    ...((await choices.count())
      ? { choices }
      : { Hit: page.getByRole('button', { name: 'Hit' }), Stay: page.getByRole('button', { name: /^Stay/ }) }),
    deck: page.getByText(/^\d+ left$/),
    'my line': page.locator('[data-seat="0"]'),
  };
  for (const [part, locator] of Object.entries(parts)) {
    const box = await locator.boundingBox();
    if (!box || box.y < 0 || box.y + box.height > height) problems.push(`${name}: ${part} is not fully on screen`);
  }
}

async function still(name, url, viewport, theme, fullPage) {
  const page = await open(url, viewport, theme);
  if (!fullPage) await checkVisible(page, name);
  await shot(page, name, fullPage);
  await page.context().close();
}

await still('gallery-desktop-light', '/gallery', DESKTOP, 'light', true);
await still('gallery-desktop-dark', '/gallery', DESKTOP, 'dark', true);
await still('gallery-phone-light', '/gallery', PHONE, 'light', true);
for (const [theme, step] of [['light', 26], ['dark', 17]]) {
  await still(`table-desktop-${theme}`, `/gallery/table?step=${step}`, DESKTOP, theme);
  await still(`table-phone-${theme}`, `/gallery/table?step=${step}`, PHONE, theme);
  await still(`table-short-phone-${theme}`, `/gallery/table?step=${step}`, SHORT, theme);
}
await still('table-three-phone', '/gallery/table?scene=flip-three&step=0', PHONE, 'light');
await still('table-three-desktop', '/gallery/table?scene=flip-three&step=0', DESKTOP, 'light');

/** Press Step and catch the animation `delay` ms later. */
async function moment(name, scene, step, delay, viewport, theme, reducedMotion) {
  const page = await open(`/gallery/table?scene=${scene}&step=${step}`, viewport, theme, reducedMotion);
  await page.getByRole('button', { name: 'Step' }).click();
  await page.waitForTimeout(delay);
  await shot(page, name);
  // Whatever was moving has now arrived.
  await page.waitForTimeout(3000);
  problems.push(...(await strayCards(page)).map((p) => `${name}: ${p}`));
  await page.context().close();
}

await moment('moment-suspense-phone', 'near-miss', 1, 450, PHONE, 'light');
await moment('moment-near-miss-phone', 'near-miss', 1, 1250, PHONE, 'light');
await moment('moment-bust-phone', 'bust', 1, 1100, PHONE, 'dark');
await moment('moment-bust-landed-desktop', 'bust', 1, 2400, DESKTOP, 'light');
await moment('moment-save-phone', 'save', 0, 900, PHONE, 'light');
await moment('moment-choose-target-desktop', 'freeze', 0, 1500, DESKTOP, 'dark');
await moment('moment-frozen-phone', 'freeze', 1, 1200, PHONE, 'light');
await moment('moment-flip-three-desktop', 'flip-three', 1, 2000, DESKTOP, 'light');
await moment('moment-flip-seven-desktop', 'flip-seven', 1, 2450, DESKTOP, 'dark');
await moment('moment-flip-seven-phone', 'flip-seven', 1, 2450, PHONE, 'light');

await moment('moment-bust-reduced-motion-phone', 'bust', 1, 150, PHONE, 'light', 'reduce');

// Cards at work: caught partway through a real draw or play.
await moment('motion-flip-three-flight-phone', 'flip-three', 1, 170, PHONE, 'light');
await moment('motion-freeze-flight-phone', 'freeze', 1, 200, PHONE, 'dark');
await moment('motion-freeze-draw-desktop', 'freeze', 0, 620, DESKTOP, 'light');
await moment('motion-second-chance-catch-phone', 'save', 0, 700, PHONE, 'dark');

// The app, starting from fixed games.
const LONG = '/replay?bots=Random,Daredevil,Worrier,Random&seed=7&game=6';
const names = (n) => ['You', 'Mia', 'Leo', 'Zoe', 'Max', 'Eva', 'Sam', 'Ivy'].slice(0, n);
const BOTS = [null, 'Racer', 'Banker', 'Bully', 'Strategist', 'Accountant', 'Worrier', 'Daredevil'];
const stored = (n, id = `shot-${n}`) => ({
  id,
  seats: names(n).map((name, i) => ({ name, bot: BOTS[i] })),
  odds: true,
  created: 1,
  updated: Date.now(),
  round: 1,
  totals: Array(n).fill(0),
  winners: [],
  record: { rules_rev: 1, rules_name: 'Standard', seed: 7, names: names(n), actions: [] },
});
async function app(name, url, viewport, theme, act, fullPage) {
  const context = await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: viewport === DESKTOP ? 1 : 2 });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && !name.includes('missing') && problems.push(`${name}: ${message.text()}`));
  await page.addInitScript(watchButtons);
  await page.addInitScript((games) => {
    if (!localStorage.getItem('flip7:games')) localStorage.setItem('flip7:games', JSON.stringify(games));
    if (!localStorage.getItem('flip7:settings')) localStorage.setItem('flip7:settings', JSON.stringify({ speed: 'instant' }));
  }, [stored(4), stored(8)]);
  await page.goto(BASE + url);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  await act?.(page);
  problems.push(...(await strayCards(page)), ...(await overlaps(page)).map((p) => `${name}: ${p}`));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) problems.push(`${name} scrolls sideways by ${overflow}px`);
  await shot(page, name, fullPage);
  await context.close();
}

/** Play until `rounds` rounds are over, then into the middle of the next. */
async function play(page, rounds) {
  let seen = 0;
  for (let i = 0; i < 200; i++) {
    const next = page.getByRole('button', { name: 'Next round' });
    const hit = page.locator('button:enabled', { hasText: /^Hit$/ });
    const target = page.getByRole('button', { name: /: choose / });
    await next.or(hit).or(target).first().waitFor({ timeout: 20000 });
    if (await next.isVisible()) {
      if (++seen >= rounds) return;
      await next.click();
    } else if (await target.count()) await target.first().click();
    else {
      const stay = page.getByRole('button', { name: /^Stay/ });
      const worth = Number((await stay.innerText()).match(/\d+/)?.[0] ?? 0);
      await (worth >= 22 ? stay : hit).click();
    }
    await page.waitForTimeout(30);
  }
}
const turn = (page) => page.locator('button:enabled', { hasText: /^Hit$/ }).waitFor({ timeout: 20000 });

for (const [size, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  const theme = size === 'phone' ? 'light' : 'dark';
  await app(`home-${size}`, '/', viewport, theme, undefined, true);
  await app(`play-${size}`, '/play/shot-4', viewport, theme, async (page) => {
    await play(page, 2);
    await page.getByRole('button', { name: 'Next round' }).click();
    await turn(page);
    await page.locator('button:enabled', { hasText: /^Hit$/ }).click();
    await page.waitForTimeout(2500);
  });
  await app(`play-round-over-${size}`, '/play/shot-4', viewport, theme, async (page) => {
    await play(page, 1);
    await page.waitForTimeout(600);
  });
  await app(`replay-${size}`, '/replay?bots=Strategist,Racer,Banker,Daredevil&seed=7&game=3', viewport, theme, async (page) => {
    await page.getByRole('slider').fill('60');
    await page.waitForTimeout(500);
  });
  await app(`simulator-${size}`, '/simulator', viewport, theme, async (page) => {
    await page.getByRole('button', { name: 'Run' }).click();
    await page.getByText(/1,000 of 1,000 in/).waitFor({ timeout: 120000 });
  }, true);
  await app(`rules-${size}`, '/rules', viewport, theme, undefined, true);
  await app(`bots-${size}`, '/bots', viewport, theme, undefined, true);
  // More rounds than fit on a phone. All of them have to fit on a wide screen.
  await app(`scores-long-${size}`, LONG, viewport, theme, async (page) => {
    await page.getByRole('button', { name: 'Scores' }).click();
    await page.getByRole('columnheader', { name: 'R14' }).waitFor();
    await page.waitForTimeout(300);
    const box = page.getByRole('region', { name: /scrolls sideways/ });
    const scrolled = (await box.count()) ? await box.evaluate((e) => e.scrollLeft) : 0;
    if (size === 'phone' ? !scrolled : await box.count()) problems.push(`the scores of a long game do not fit ${size}`);
  });
}
await app('play-eight-short-phone', '/play/shot-8', SHORT, 'light', async (page) => {
  await turn(page);
  await page.locator('button:enabled', { hasText: /^Hit$/ }).click();
  await page.waitForTimeout(3000);
  await checkVisible(page, 'play-eight-short-phone');
});
// Eight players and a short screen: everyone who can be chosen is in reach.
await app('play-eight-choose-short-phone', '/play/shot-8', SHORT, 'dark', async (page) => {
  const target = page.getByRole('group', { name: /^Who gets/ });
  const next = page.getByRole('button', { name: 'Next round' });
  const hit = page.locator('button:enabled', { hasText: /^Hit$/ });
  for (let i = 0; i < 200; i++) {
    await target.or(hit).or(next).first().waitFor({ timeout: 20000 });
    if (await target.isVisible()) break;
    await (await next.isVisible() ? next : hit).click();
    await page.waitForTimeout(30);
  }
  for (const choice of await target.getByRole('button').all()) {
    const box = await choice.boundingBox();
    if (box.y + box.height > SHORT.height || box.height < 44) problems.push('a target is out of reach');
  }
});
await app('replay-missing-phone', '/replay/none', PHONE, 'dark', (page) => page.getByText('This replay cannot be opened').waitFor());
await app('play-menu-phone', '/play/shot-4', PHONE, 'light', async (page) => {
  await turn(page);
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.waitForTimeout(300);
});

await browser.close();
await server.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Screenshots saved to ${OUT}`);
