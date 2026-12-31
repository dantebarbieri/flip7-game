// Accessibility and slow devices: axe on every page in both themes, a whole game
// with the keyboard alone, text at twice the size, and a processor slowed down
// six times. Run `pnpm build` first.
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';
import { serveApp } from './servers.mjs';

const AXE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SHOTS = path.resolve(import.meta.dirname, '../../docs/screenshots');
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const PAGES = ['/', '/online', '/rules', '/bots', '/simulator', '/gallery', '/gallery/table?step=26', '/replay?bots=Racer,Banker&seed=7&game=3', '/replay/none', '/play/none'];
const PRESS = '[data-controls] button:enabled:not([data-minor] *), [data-seat] > button';
const problems = [];
await mkdir(SHOTS, { recursive: true });
const app = await serveApp();
const browser = await chromium.launch();

async function open(url, options, settings = {}) {
  const context = await browser.newContext(options);
  await context.addInitScript((s) => localStorage.getItem('flip7:settings') ?? localStorage.setItem('flip7:settings', JSON.stringify(s)), settings);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${url}: ${e.message}`));
  await page.goto(app.url + url);
  await page.locator('h1').first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => problems.push(`${url}: no heading`));
  await page.waitForTimeout(400);
  return page;
}

/**
 * Left out: what is printed on a card does not have to match its name in full
 * ("×2" is "Times two"), and the rules page has three tables, each with a You.
 */
async function axe(page, where) {
  await page.evaluate(AXE);
  const found = await page.evaluate(async () => {
    const { violations } = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'], rules: { 'label-content-name-mismatch': { enabled: false } } });
    return violations.filter((v) => v.id !== 'landmark-unique' || !location.pathname.endsWith('/rules')).map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 4).map((n) => `${n.target} ${n.any[0]?.message ?? ''}`).join(' | ')}`);
  });
  problems.push(...found.map((f) => `${where}: ${f}`));
}

/** What has the focus, as someone using a screen reader would hear it. */
const focused = (page) =>
  page.evaluate(() => {
    const e = document.activeElement;
    if (!e || e === document.body) return null;
    const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(e);
    const label = e.closest('label');
    const near = label && [label, ...label.querySelectorAll('*')].some((x) => getComputedStyle(x).boxShadow !== 'none');
    return {
      name: (e.getAttribute('aria-label') ?? e.labels?.[0]?.innerText ?? e.innerText ?? '').trim().replace(/\s+/g, ' '),
      visible: (outlineStyle !== 'none' && outlineWidth !== '0px') || boxShadow !== 'none' || !!near,
      page: e.id === 'page',
      inTable: !!e.closest('[data-table]'),
    };
  });

try {
  for (const theme of ['light', 'dark']) {
    for (const url of PAGES) {
      const page = await open(url, { viewport: theme === 'light' ? PHONE : DESKTOP, colorScheme: theme });
      await axe(page, `${theme} ${url}`);
      await page.context().close();
    }
  }
  console.log(`axe: ${PAGES.length} pages in two themes`);

  // One game, from the first page to the replay, with Tab, Enter and arrows.
  const page = await open('/', { viewport: DESKTOP, colorScheme: 'light' }, { speed: 'instant' });
  const tabTo = async (what, most = 60) => {
    for (let i = 0; i < most; i++) {
      const now = await focused(page);
      if (now && !now.visible && !now.page) problems.push(`no visible focus on "${now.name}"`);
      if (now && what.test(now.name)) return now;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never got to ${what}`);
  };
  const order = [];
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press('Tab');
    order.push((await focused(page))?.name);
  }
  console.log(`focus order: ${order.join(' > ')}`);
  await page.reload();
  await page.getByRole('button', { name: 'Deal' }).waitFor();
  await tabTo(/^Deal$/);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/play\//);
  await page.locator(PRESS).first().waitFor();
  await tabTo(/^(Hit|Next round|.*: choose)/);
  assert.match(await page.title(), /^Your game/);
  let presses = 0;
  let checked = false;
  let lost = 0;
  const heard = new Set();
  for (;;) {
    const heading = page.getByRole('heading', { name: / won!$/ });
    if (await heading.count()) break;
    const now = await focused(page);
    heard.add(await page.locator('[data-table] [aria-live]').innerText());
    if (!now?.inTable) {
      // Nothing to press while the others play.
      if (await page.locator(PRESS).count()) lost++;
      assert.ok(lost < 10, `the focus is lost: ${JSON.stringify(now)}`);
      await page.waitForTimeout(50);
      continue;
    }
    lost = 0;
    if (!checked && presses > 8) {
      checked = true;
      // Buttons and marks fade in.
      await page.waitForTimeout(600);
      await page.locator(PRESS).first().waitFor();
      await page.waitForTimeout(400);
      await axe(page, 'a game');
      await page.locator(PRESS).first().waitFor();
      await page.keyboard.press('Shift+Tab');
      await tabTo(/^(Hit|Next round|.*: choose)/);
      continue;
    }
    if (/^Hit$/.test(now.name)) {
      const worth = Number((await page.getByRole('button', { name: /^Stay/ }).innerText()).match(/Bank (\d+)/)?.[1] ?? 0);
      if (worth >= 25) await tabTo(/^Stay/);
    }
    await page.keyboard.press('Enter');
    presses++;
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(300);
  await axe(page, 'the result');
  await tabTo(/^Watch replay$/);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/replay\//);
  await page.getByRole('slider').waitFor();
  await tabTo(/^Position in the game$/);
  await page.keyboard.press('End');
  await page.getByText(/ won$/).waitFor();
  console.log(`keyboard: a whole game in ${presses} presses of Enter, and its replay`);
  console.log(`said along the way, for example: ${[...heard].filter(Boolean).slice(0, 6).join(' / ')}`);
  await page.context().close();

  // Twice the text size on a phone.
  for (const url of [...PAGES.slice(0, 5), '/play']) {
    const big = await open(url === '/play' ? '/' : url, { viewport: PHONE, colorScheme: 'light' }, { speed: 'instant' });
    if (url === '/play') {
      await big.getByRole('button', { name: 'Deal' }).click();
      await big.waitForURL(/\/play\//);
    }
    await big.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await big.waitForTimeout(400);
    const name = url === '/' ? 'home' : url.slice(1);
    const { over, cut } = await big.evaluate(() => ({
      over: document.documentElement.scrollWidth - window.innerWidth,
      cut: [...document.querySelectorAll('button, a, label, h1, h2, p')]
        .filter((e) => e.offsetWidth && !e.closest('.sr-only') && e.getBoundingClientRect().right > window.innerWidth + 1)
        .map((e) => e.innerText.slice(0, 30) || e.getAttribute('aria-label')),
    }));
    if (over > 0 || cut.length) problems.push(`200% text on ${url}: ${over}px too wide, cut: ${cut.join(', ')}`);
    if (url === '/play') {
      const hit = await big.locator('[data-controls] button').first().boundingBox();
      if (!hit || hit.y + hit.height > PHONE.height) problems.push('200% text: Hit is off the screen');
    }
    await big.screenshot({ path: path.join(SHOTS, `large-text-${name}.png`), fullPage: url !== '/play' });
    await big.context().close();
  }
  console.log('200% text: six pages on a phone');

  // A phone six times slower than this machine.
  const slow = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true });
  const tired = await slow.newPage();
  const cdp = await slow.newCDPSession(tired);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await tired.addInitScript(() => {
    window.long = [];
    new PerformanceObserver((list) => window.long.push(...list.getEntries().map((e) => Math.round(e.duration)))).observe({ type: 'longtask', buffered: true });
  });
  const start = Date.now();
  await tired.goto(`${app.url}/`);
  await tired.getByRole('button', { name: 'Deal' }).waitFor();
  const ready = Date.now() - start;
  const loading = await tired.evaluate(() => window.long.splice(0));
  await tired.getByRole('button', { name: 'Deal' }).click();
  await tired.waitForURL(/\/play\//);
  const waits = [];
  for (let i = 0; i < 6; i++) {
    const button = tired.locator('button:enabled', { hasText: /^(Hit|Next round)$/ }).or(tired.getByRole('button', { name: /: choose / })).last();
    await button.waitFor({ timeout: 60_000 });
    waits.push(
      await button.evaluate(async (b) => {
        const pressed = performance.now();
        b.click();
        await new Promise(requestAnimationFrame);
        await new Promise((r) => setTimeout(r));
        return Math.round(performance.now() - pressed);
      }),
    );
  }
  const playing = await tired.evaluate(() => window.long);
  console.log(`6x slower: ready after ${ready} ms (long tasks ${loading.join(', ') || 'none'} ms); a press shows after ${waits.join(', ')} ms; long tasks while playing: ${playing.join(', ') || 'none'} ms`);
} catch (e) {
  problems.push(e.stack);
} finally {
  await browser.close();
  await app.close();
}
console.log(problems.join('\n'));
process.exitCode = problems.length ? 1 : 0;
