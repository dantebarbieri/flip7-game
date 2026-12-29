// Draw public/social.png, the picture shown with links to the app, from the
// cards themselves. Run `pnpm build` first, and again afterward.
import path from 'node:path';
import { chromium } from 'playwright';
import { serveApp } from './servers.mjs';

const app = await serveApp();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'dark' });
await page.goto(`${app.url}/gallery`);
await page.getByRole('img', { name: '11', exact: true }).first().waitFor();
await page.evaluate(async () => {
  const card = (name) => {
    const all = [...document.querySelectorAll(`.game-card svg[aria-label="${name}"], .game-card [aria-label="${name}"]`)];
    const best = all.map((el) => el.closest('.game-card')).sort((a, b) => b.clientWidth - a.clientWidth)[0];
    return best.outerHTML;
  };
  const cards = ['7', '9', '11'].map((name, i) => {
    const x = (i - 1) * 145;
    return `<div class="fan" style="transform: translate(${x}px, ${i === 1 ? -26 : 14}px) rotate(${(i - 1) * 11}deg)">${card(name)}</div>`;
  });
  document.body.innerHTML = `
    <style>
      body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #171329; color: #f6efe0; position: relative; }
      .words { position: absolute; left: 72px; top: 50%; translate: 0 -50%; width: 520px; }
      .fan { position: absolute; left: 800px; top: 155px; }
      .fan .game-card { width: 222px !important; }
    </style>
    <div class="words">
      <div style="font: 400 108px/1 'Bowlby One'; color: #ffc83d">Flip 7</div>
      <div style="font: 400 44px/1.2 'Bowlby One'; margin-top: 28px">One more card?</div>
      <div style="font: 500 28px/1.4 'Figtree Variable'; margin-top: 24px; color: #b8adc9">Play online, against bots, or around one device. An unofficial fan project.</div>
    </div>${cards.join('')}`;
  await document.fonts.ready;
});
await page.waitForTimeout(300);
await page.screenshot({ path: path.resolve(import.meta.dirname, '../public/social.png') });
await browser.close();
await app.close();
