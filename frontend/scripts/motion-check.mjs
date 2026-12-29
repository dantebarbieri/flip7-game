// Look at every card's motion frame by frame, and at how smoothly it runs, in
// both browser engines. Run `pnpm build` first. Writes to docs/screenshots.
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { serveApp } from './servers.mjs';

const app = await serveApp();
const BASE = app.url;
const OUT = path.resolve(import.meta.dirname, '../../docs/screenshots');

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  const page = await browser.newPage({ viewport: { width: 940, height: 700 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/gallery`);
  await page.evaluate(() => document.fonts.ready);
  const section = page.locator('#motion');
  await section.scrollIntoViewIfNeeded();

  // A real draw, with the flip, the picture and the card flying to its line.
  const game = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await game.goto(`${BASE}/gallery/table?scene=near-miss&step=0`);
  await game.waitForTimeout(500);
  // Headless Chromium may not reach 60 frames a second even on an empty page,
  // so its frame times say little. How busy the page is does not depend on that.
  const session = name === 'chromium' && (await game.context().newCDPSession(game));
  await session?.send?.('Performance.enable');
  const busy = async () => (await session.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
  const before = session && (await busy());
  const draw = await game.evaluate(async () => {
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Step').click();
    const times = [];
    const start = performance.now();
    while (performance.now() - start < 1800) times.push(await new Promise(requestAnimationFrame));
    return times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  });
  const of = (list, q) => list[Math.floor(q * (list.length - 1))].toFixed(1);
  console.log(`${name}, one draw: ${draw.length} frames in 1.8 s, median ${of(draw, 0.5)} ms, 95% ${of(draw, 0.95)} ms, worst ${of(draw, 1)} ms`);
  if (session) console.log(`${name}, one draw: main thread busy for ${Math.round(1000 * ((await busy()) - before))} ms of 1800 ms`);
  await game.close();

  // All 22 at once is far more than a game ever shows.
  const gaps = await page.evaluate(async () => {
    [...document.querySelectorAll('#motion button')].find((b) => b.textContent === 'Play all').click();
    const times = [];
    const start = performance.now();
    while (performance.now() - start < 1100) times.push(await new Promise(requestAnimationFrame));
    return times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  });
  console.log(`${name}, all 22 cards: ${gaps.length} frames in 1.1 s, median ${of(gaps, 0.5)} ms, 95% ${of(gaps, 0.95)} ms, worst ${of(gaps, 1)} ms`);

  // Freeze every animation at the same point for a still picture.
  for (const share of [0.3, 0.6]) {
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Play all' }).click();
    await page.evaluate((share) => {
      for (const animation of document.getAnimations()) {
        if (!animation.animationName?.startsWith('art-')) continue;
        animation.pause();
        animation.currentTime = 130 + 1000 * share;
      }
    }, share);
    await section.screenshot({ path: path.join(OUT, `motion-${share * 100}-percent-${name}.png`) });
  }
  await browser.close();
}
await app.close();
