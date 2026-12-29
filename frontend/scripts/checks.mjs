// Checks on where things are, shared by the screenshots and the end-to-end run.

/** Cards that are not inside their own player's panel. Only for a table at rest. */
export async function strayCards(page) {
  const find = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-seat]')].flatMap((seat) => {
        const panel = seat.firstElementChild.getBoundingClientRect();
        return [...seat.querySelectorAll('.game-card')]
          .map((card) => card.getBoundingClientRect())
          .filter((c) => c.left < panel.left - 1 || c.right > panel.right + 1 || c.top < panel.top - 1 || c.bottom > panel.bottom + 1)
          .map((c) => `a card of seat ${seat.dataset.seat} is outside its panel by ${Math.round(Math.max(c.bottom - panel.bottom, panel.top - c.top, c.right - panel.right, panel.left - c.left))}px`);
      }),
    );
  // A card may still be on its way.
  for (let i = 0; i < 20; i++) {
    if (!(await find()).length) return [];
    await page.waitForTimeout(50);
  }
  return find();
}

/** Runs in the page from the start: notes any frame where a card covers a main button. */
export function watchButtons() {
  window.covered = new Set();
  const look = () => {
    const buttons = [...document.querySelectorAll('[data-controls] button')].map((b) => [b, b.getBoundingClientRect()]);
    for (const card of document.querySelectorAll('[data-seat] .game-card, [data-stage] .game-card')) {
      const c = card.getBoundingClientRect();
      for (const [button, b] of buttons) {
        if (c.bottom > b.top + 1 && c.top < b.bottom - 1 && c.right > b.left + 1 && c.left < b.right - 1) {
          window.covered.add(`a card passed over "${button.textContent}"`);
        }
      }
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

export const overlaps = (page) => page.evaluate(() => [...window.covered]);
