// Look at every card's motion frame by frame, and at how smoothly it runs, in
// both browser engines. Start `pnpm dev` first. Writes to docs/screenshots.
import path from 'node:path';
import { chromium, webkit } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://localhost:5184';
const OUT = path.resolve(import.meta.dirname, '../../docs/screenshots');

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  const page = await browser.newPage({ viewport: { width: 940, height: 700 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/gallery`);
  await page.evaluate(() => document.fonts.ready);
  const section = page.locator('#motion');
  await section.scrollIntoViewIfNeeded();

  // All 22 at once is far more than a game ever shows.
  const gaps = await page.evaluate(async () => {
    [...document.querySelectorAll('#motion button')].find((b) => b.textContent === 'Play all').click();
    const times = [];
    const start = performance.now();
    while (performance.now() - start < 1100) times.push(await new Promise(requestAnimationFrame));
    return times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  });
  const at = (q) => gaps[Math.floor(q * (gaps.length - 1))].toFixed(1);
  console.log(`${name}: ${gaps.length} frames in 1.1 s, median ${at(0.5)} ms, 95% ${at(0.95)} ms, worst ${at(1)} ms`);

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
