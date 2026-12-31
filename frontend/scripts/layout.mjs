// Phones: every state at many sizes, in Chromium and WebKit, measured for what a
// thumb would trip over. Run `pnpm build` first. By default a few telling sizes,
// for CI; `--all` for every size, notches, large text and both themes.
// `--only=turn` picks states by name, and `--shots=folder` keeps pictures.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { inspect } from './inspect.mjs';
import { ACCOUNTS, STATES, mock } from './layout-states.mjs';
import { serveApp } from './servers.mjs';

const FRONTEND = path.resolve(import.meta.dirname, '..');
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}`))?.split('=')[1];
const all = process.argv.includes('--all');
const only = option('only');
const shots = option('shots');
const AXE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const SIZES = [
  [320, 568], [360, 640], [375, 667], [390, 844], [390, 664], [430, 932], [768, 1024],
  [568, 320], [667, 375], [844, 390],
].map(([width, height]) => ({ width, height }));
const NOTCHES = [
  { width: 390, height: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  { width: 844, height: 390, insets: { top: 0, bottom: 21, left: 47, right: 47 } },
];
const LARGE = [[390, 844], [320, 568], [667, 375]].map(([width, height]) => ({ width, height, large: true }));
/** One of each kind. The rest only differ in words and numbers. */
const BRIEF = /^(home|rules|simulator|online|play-two|play-not-saved|replay|lobby-host|turn-(two|four|eight)|their-turn|choose-(eight|four)|they-choose|round-over|round-over-ask|what-if-two|error|game-over|online-(menu|scores)|account-guest|account-ask|account-ask-eight|party|party-full|seven|bust|bubble-(eight|own|lobby|scores))$/;
const FEW = [SIZES[0], SIZES[4], SIZES[7]];
const VARIANTS = all ? [...SIZES, ...NOTCHES, ...LARGE] : FEW;
const label = ({ width, height, insets, large }) => `${width}x${height}${insets ? ' notch' : ''}${large ? ' 200%' : ''}`;

if (shots) await mkdir(shots, { recursive: true });
const temporary = await mkdtemp(path.join(tmpdir(), 'flip7-layout-'));
let withAccounts = process.env.ACCOUNTS_DIST;
if (!withAccounts) {
  withAccounts = temporary;
  execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', temporary, '--emptyOutDir', '--logLevel', 'error'], { cwd: FRONTEND, env: { ...process.env, VITE_ACCOUNTS_URL: ACCOUNTS }, stdio: 'inherit' });
}
const plain = await serveApp(process.env.DIST);
const signed = await serveApp(withAccounts, 5185);

/** problem -> state -> where */
const found = new Map();
const note = (problem, state, where) => {
  const states = found.get(problem) ?? found.set(problem, new Map()).get(problem);
  (states.get(state) ?? states.set(state, new Set()).get(state)).add(where);
};

async function contrast(page) {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    const { violations } = await window.axe.run(document, { runOnly: ['color-contrast'] });
    return violations.flatMap((v) => v.nodes.map((n) => `low contrast: ${n.any[0].data.contrastRatio} "${document.querySelector(n.target[0])?.textContent?.slice(0, 30)}"`));
  });
}

async function check(browser, engine, name, theme) {
  const state = STATES[name];
  const base = state.account ? signed.url : plain.url;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: theme, serviceWorkers: 'block' });
  const tell = await mock(context, state);
  const page = await context.newPage();
  page.on('pageerror', (e) => note(`page error: ${e.message}`, name, engine));
  try {
    await page.goto(base + state.url);
    await page.evaluate(() => document.fonts.ready);
    if (state.table) await page.locator('[data-table]').waitFor();
    await state.act?.(page);
    // Cards of the deal may still be landing.
    await page.waitForTimeout(state.table ? 1200 : 400);
    const cdp = engine === 'chromium' ? await context.newCDPSession(page) : undefined;
    for (const variant of state.moment ? VARIANTS.filter((v) => !v.insets && !v.large) : VARIANTS) {
      const { width, height, insets, large } = variant;
      if (insets && !cdp) continue;
      const where = `${engine} ${label(variant)}${theme === 'dark' ? ' dark' : ''}`;
      await page.setViewportSize({ width, height });
      await cdp?.send('Emulation.setSafeAreaInsetsOverride', { insets: insets ?? { top: 0, bottom: 0, left: 0, right: 0 } });
      await page.evaluate((big) => (document.documentElement.style.fontSize = big ? '200%' : ''), !!large);
      await page.waitForTimeout(250);
      await state.each?.(page);
      const look = async (moving, suffix = '') => {
        const measure = () => page.evaluate(inspect, { table: state.table, scrolls: state.scrolls, insets, large, moving, bubble: !!state.each });
        let problems = await measure();
        if (problems.length && !moving) {
          // A card may have been on its way: only what stays counts.
          await page.waitForTimeout(1500);
          const still = await measure();
          problems = problems.filter((p) => still.includes(p));
        }
        for (const problem of problems) note(problem, name, where);
        if (shots) await page.screenshot({ path: path.join(shots, `${name}${suffix}-${width}x${height}${insets ? '-notch' : ''}${large ? '-large' : ''}-${engine}-${theme}.png`), fullPage: !!state.scrolls });
      };
      if (state.moment) {
        tell(state.messages.at(-1));
        await page.waitForTimeout(150);
        tell(state.then);
        for (const [i, wait] of [120, 450, 450, 500, 700].entries()) {
          await page.waitForTimeout(wait);
          await look(true, `-${i}`);
        }
        await page.waitForTimeout(1600);
      }
      await look(false);
    }
    if (engine === 'chromium' && all) for (const problem of await contrast(page)) note(problem, name, theme);
  } catch (e) {
    note(`failed: ${e.message.split('\n')[0]}`, name, engine);
  }
  await context.close();
}

const jobs = [];
const browsers = [await chromium.launch(), await webkit.launch()];
for (const name of Object.keys(STATES)) {
  if (!(only ? new RegExp(only) : all ? /./ : BRIEF).test(name)) continue;
  for (const [i, engine] of ['chromium', 'webkit'].entries()) {
    for (const theme of all && !i ? ['light', 'dark'] : ['light']) jobs.push(() => check(browsers[i], engine, name, theme));
  }
}
const began = Date.now();
const count = jobs.length;
await Promise.all(Array.from({ length: all ? 6 : 4 }, async () => {
  while (jobs.length) await jobs.shift()();
}));
for (const browser of browsers) await browser.close();
await plain.close();
await signed.close();
await rm(temporary, { recursive: true, force: true });

for (const [problem, states] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
  const list = [...states].map(([state, places]) => `${state} (${[...places].slice(0, 4).join(', ')}${places.size > 4 ? `, ${places.size - 4} more` : ''})`);
  console.log(`${problem}\n    ${list.slice(0, 6).join('\n    ')}${list.length > 6 ? `\n    and ${list.length - 6} more states` : ''}`);
}
console.log(`${count} visits at ${VARIANTS.length} sizes in ${((Date.now() - began) / 1000).toFixed(0)} s: ${found.size} kinds of problem`);
process.exitCode = found.size ? 1 : 0;
