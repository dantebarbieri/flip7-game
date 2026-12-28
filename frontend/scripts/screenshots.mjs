// Take the gallery screenshots in docs/screenshots. Start `pnpm dev` first.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:5184';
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
  const parts = {
    Hit: page.getByRole('button', { name: 'Hit' }),
    Stay: page.getByRole('button', { name: /^Stay/ }),
    deck: page.getByText(/^\d+ left$/),
    'my line': page.getByRole('region', { name: 'You' }),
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

await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Screenshots saved to ${OUT}`);
