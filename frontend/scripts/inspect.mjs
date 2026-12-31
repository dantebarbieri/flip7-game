// Runs in the page. Measures what a person with a thumb would trip over, and
// returns one line for each problem. Positions are those on the screen now.

/**
 * @param {{ table?: boolean, scrolls?: boolean, insets?: { top: number, bottom: number, left: number, right: number }, moving?: boolean, bubble?: boolean, large?: boolean }} want
 */
export function inspect(want) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const found = new Set();
  const dialog = document.querySelector('[role=dialog]');
  const root = dialog ?? document.body;
  const say = (kind, what) => found.add(`${kind}: ${what}`);
  const px = (n) => Math.round(n);

  const nameOf = (e) => {
    const text = (e.getAttribute('aria-label') || e.innerText || e.value || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 34);
    const seat = e.closest('[data-seat]');
    return `${e.tagName.toLowerCase()} "${text}"${seat ? ` in seat ${seat.dataset.seat === '0' ? 'mine' : 'theirs'}` : ''}`;
  };
  const hidden = (e) => {
    if (e.closest('.sr-only, [hidden]')) return true;
    const style = getComputedStyle(e);
    return style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0;
  };
  /** What is left of a box after everything around it that clips. `cut` if something is lost for good. */
  const clip = (e, box) => {
    let { left, right, top, bottom } = box;
    let cut = false;
    let far = false;
    for (let up = e; up && up !== document.documentElement; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const b = up.getBoundingClientRect();
      for (const [axis, low, high] of [[style.overflowX, b.left, b.right], [style.overflowY, b.top, b.bottom]]) {
        if (axis === 'visible') continue;
        const x = axis === style.overflowX && low === b.left && high === b.right;
        const [from, to] = x ? [left, right] : [top, bottom];
        const lost = Math.max(low - from, to - high);
        if (lost > 1.5) {
          if (axis === 'hidden' || axis === 'clip') cut = true;
          else far = true;
        }
        if (x) [left, right] = [Math.max(left, low), Math.min(right, high)];
        else [top, bottom] = [Math.max(top, low), Math.min(bottom, high)];
      }
      if (style.position === 'fixed') break;
    }
    return { left, right, top, bottom, cut, far, gone: right - left < 1 || bottom - top < 1 };
  };

  /** All of it that can be pressed. A small badge has a bigger area around it. */
  const area = (e) => (e.querySelector(':scope > [data-hit]') ?? e).getBoundingClientRect();
  const bubble = document.querySelector('[data-bubble]');

  // The page
  if (want.bubble && !bubble) say('no bubble', 'it did not open');
  if (bubble) {
    const b = bubble.getBoundingClientRect();
    if (b.left < 0 || b.right > W || b.top < 0 || b.bottom > H) say('bubble off the screen', `${px(b.left)} to ${px(b.right)}, ${px(b.top)} to ${px(b.bottom)}`);
    if (bubble.scrollHeight > bubble.clientHeight + 1 && !want.large) say('bubble does not fit', `${bubble.clientHeight}px high`);
    for (const e of document.querySelectorAll('[data-controls] button:enabled')) {
      const c = e.getBoundingClientRect();
      if (!want.large && !dialog && c.left < b.right && c.right > b.left && c.top < b.bottom && c.bottom > b.top) say('bubble over the buttons', nameOf(e));
    }
  }
  const wide = document.documentElement.scrollWidth - W;
  if (wide > 0) say('page scrolls sideways', `${wide}px`);
  if (want.table && !want.large && document.documentElement.scrollHeight > H + 1) say('page scrolls at the table', `${document.documentElement.scrollHeight - H}px`);

  // Words
  const words = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const e = node.parentElement;
    if (!node.data.trim() || !e || e.closest('svg, script, style, option, noscript') || hidden(e)) continue;
    const size = parseFloat(getComputedStyle(e).fontSize);
    const what = `"${node.data.trim().slice(0, 34)}"${e.closest('[data-seat]') ? ' (panel)' : ''}`;
    if (size < 11.99) say('text too small', `${size}px ${/^"\d+ left/.test(what) ? '"n left"' : e.closest('[data-seat]') ? 'in a panel' : what}`);
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.width < 1 || (e.offsetWidth === 1 && e.offsetHeight === 1)) continue;
      const seen = clip(e, box);
      const short = e.closest('.truncate');
      if (seen.cut && !short) say('text cut off', what);
      if (seen.gone) continue;
      if (seen.left < -1 || seen.right > W + 1) say('text off the side', what);
      if (want.table && !want.large && !seen.far && (seen.top < -1 || seen.bottom > H + 1)) say('text off the screen', what);
      words.push({ e, what, ...seen });
      // Out of the button or panel it belongs to.
      const home = e.closest('button, a[data-slot], label, [data-seat] > *');
      if (home && !want.moving) {
        const b = home.getBoundingClientRect();
        if (!e.closest('.absolute, .truncate') && (box.left < b.left - 1 || box.right > b.right + 1 || box.top < b.top - 7 || box.bottom > b.bottom + 7)) say('text sticks out', `${what} of ${nameOf(home).slice(0, 40)}`);
      }
    }
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === 'ellipsis' && e.clientWidth < 40) say('name shortened to nothing', `${what} ${e.clientWidth}px`);
  }
  const apart = (a, b) => a.e.contains(b.e) || b.e.contains(a.e);
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.max(7, 0.25 * Math.min(a.bottom - a.top, b.bottom - b.top));
  const layer = (e) => e.closest('[data-bubble], .sticky, [role=status].fixed, [role=alert].absolute, [role=status].absolute, [data-more], thead, th, td');
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      if (over(words[i], words[j]) && !words[i].e.closest('.pointer-events-none') && !words[j].e.closest('.pointer-events-none') && !apart(words[i], words[j]) && layer(words[i].e) === layer(words[j].e)) say('text over text', `${words[i].what} and ${words[j].what}`);
    }
  }
  const cards = [...root.querySelectorAll('.game-card')].map((e) => ({ e, ...clip(e, e.getBoundingClientRect()) })).filter((c) => !c.gone && !c.e.closest('.pointer-events-none'));
  if (!want.moving) {
    for (const word of words) for (const card of cards) if (over(word, card) && !word.e.closest('.absolute, .sticky, [data-bubble]') && !card.e.closest('button')?.contains(word.e)) say('card over text', word.what);
    for (const card of cards) if (card.left < -1 || card.right > W + 1 || card.cut) say('card cut off', card.e.closest('[data-seat]') ? 'in a panel' : card.e.closest('[data-table]') ? 'on the stage' : 'on the page');
    for (const panel of root.querySelectorAll('[data-seat] > *')) {
      const p = panel.getBoundingClientRect();
      for (const c of panel.querySelectorAll('.game-card')) {
        const b = c.getBoundingClientRect();
        if (b.right > p.right + 1 || b.bottom > p.bottom + 1 || b.left < p.left - 1 || b.top < p.top - 1) say('card outside its panel', panel.parentElement.dataset.seat === '0' ? 'mine' : 'theirs');
      }
    }
    const numbers = [...root.querySelectorAll('[data-seat] .game-card')].map((e) => e.getBoundingClientRect().width);
    if (Math.min(...numbers) < 17.5) say('cards too small', `${px(Math.min(...numbers))}px`);
  }

  // Things to press
  const controls = [...root.querySelectorAll('button, a[href], input, select, textarea, [role=button]')];
  for (const shadow of root.querySelectorAll('accounts-header')) controls.push(...shadow.shadowRoot.querySelectorAll('a, button'));
  const scroller = want.scrolls && !dialog ? document.documentElement : undefined;
  const at = scroller?.scrollTop;
  const targets = [];
  const layered = (e) => e.closest('.sticky, .absolute, .fixed:not([role=dialog])');
  // Before anything scrolls.
  for (const e of controls) {
    if (e.closest('.sr-only, [hidden]') || hidden(e)) continue;
    const seen = clip(e, area(e));
    if (!seen.gone) targets.push({ e, what: nameOf(e), ...seen });
  }
  for (const control of controls) {
    if (control.type === 'file' || control.closest('.sr-only:not(input), [hidden]')) continue;
    const e = control.matches('input.sr-only, input[type=radio], input[type=checkbox]') ? control.closest('label') : control;
    if (!e || hidden(e)) continue;
    let box = area(e);
    if (!box.width) continue;
    const what = nameOf(e);
    const kind = e.closest('p, dd, li') && getComputedStyle(e).display === 'inline';
    // Panels are targets too, but everyone is also on a button near the thumb.
    if (!kind && !e.closest('[data-opponents]') && (box.width < 43.5 || box.height < 43.5)) say('target too small', `${what.replace(/(seat|player|game) \d+/, '$1 n').replace(/(game with|Remove) .*/, '$1 …"')} ${box.height < 43.5 ? `${px(box.height)} high` : `${px(box.width)} wide`}`);
    if (control.matches('select, textarea, input:not([type=radio], [type=checkbox], [type=range])') && parseFloat(getComputedStyle(control).fontSize) < 16) say('input makes iOS zoom', `${getComputedStyle(control).fontSize} ${what}`);
    if (scroller || dialog) {
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      box = area(e);
    }
    if (e.scrollWidth > e.clientWidth + 1 && !want.moving && e.matches('button:not([data-bot-badge]), a[data-slot]') && !e.querySelector('.truncate')) say('label wider than its button', what);
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    if (x < 0 || x > W || y < 0 || y > H) {
      if (!clip(e, box).far) say('control off the screen', what);
      continue;
    }
    if (!clip(e, box).far && (box.left < -1 || box.right > W + 1 || (box.height < H && (box.top < -1 || box.bottom > H + 1)))) say('control partly off the screen', what);
    if (e.matches(':disabled')) continue;
    let hit = document.elementFromPoint(x, y);
    if (hit?.shadowRoot) hit = hit.shadowRoot.elementFromPoint(x, y);
    if (!hit || !(e.contains(hit) || hit.contains(e) && !hit.closest('.sticky, .fixed'))) {
      // A bubble goes at a tap anywhere else.
      if (hit?.closest('[data-bubble]')) continue;
      const above = hit?.closest('[role=alert], [role=status]');
      if (scroller && above) e.scrollIntoView({ block: 'start', behavior: 'instant' });
      const again = above && document.elementFromPoint(x, e.getBoundingClientRect().top + box.height / 2);
      // A notice may be in the way: it goes at a tap.
      if (!clip(e, box).far && !above?.matches('button') && !(want.large && hit?.closest('.sticky')) && !e.contains(again || null)) say('control covered', `${what} by ${hit ? nameOf(hit).slice(0, 50) : 'nothing'}`);
    }
    if (want.insets) {
      const { top, bottom, left, right } = want.insets;
      if (box.left < left - 1 || box.right > W - right + 1 || (!scroller && !clip(e, box).far && (box.bottom > H - bottom + 1 || box.top < top - 1))) say('control under the notch or home indicator', what);
    }
  }
  if (want.insets) {
    for (const w of words) if (w.left < want.insets.left - 1 || w.right > W - want.insets.right + 1) say('text under the notch', w.what);
  }
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const [a, b] = [targets[i], targets[j]];
      if (!a.e.isConnected || a.e.contains(b.e) || b.e.contains(a.e)) continue;
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2 && layered(a.e) === layered(b.e)) say('controls overlap', `${a.what} and ${b.what}`);
    }
  }
  if (scroller) scroller.scrollTop = at;

  if (dialog) {
    const b = dialog.getBoundingClientRect();
    if (b.top < -1 || b.bottom > H + 1 || b.left < -1 || b.right > W + 1) say('dialog off the screen', `${px(b.top)} to ${px(b.bottom)}`);
  }

  // Whoever is playing has to be in sight.
  const playing = root.querySelector('[data-opponents] [aria-current]');
  if (playing && !want.moving) {
    const [p, b] = [playing.getBoundingClientRect(), playing.closest('[data-opponents]').getBoundingClientRect()];
    if (p.top < b.top - 1 || p.bottom > b.bottom + 1) say('not fully on screen', 'whoever is playing');
  }
  // Whole rounds only, beside the names.
  const names = root.querySelector('th.sticky')?.getBoundingClientRect();
  for (const th of names ? root.querySelectorAll('th.snap-start') : []) {
    const b = th.getBoundingClientRect();
    if (b.left < names.right - 2 && b.right > names.right + 2) say('round cut in half', `${px(names.right - b.left)}px of ${th.innerText}`);
  }

  // The parts of a table that must never need scrolling.
  const board = root.querySelector('[data-table]');
  if (want.table && board && !want.large) {
    const parts = { 'my line': board.querySelector('[data-mine]') ?? [...board.querySelectorAll('[data-seat]')].at(-1), 'the stage': board.querySelector('[data-stage]'), 'the buttons': board.querySelector('[data-controls]') };
    const boxes = [];
    for (const [part, e] of Object.entries(parts)) {
      const b = e?.getBoundingClientRect();
      const bottom = H - (want.insets?.bottom ?? 0);
      if (!b || b.top < 0 || b.bottom > bottom + 1 || b.left < 0 || b.right > W + 1) say('not fully on screen', part);
      if (b) boxes.push([part, b]);
    }
    const list = board.querySelector('[data-opponents]') ?? board.querySelector('.overflow-y-auto');
    if (list) {
      const b = list.getBoundingClientRect();
      boxes.push(['the opponents', b]);
      if (b.height < 34) say('opponents squeezed out', `${px(b.height)}px left`);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const [[p, a], [q, b]] = [boxes[i], boxes[j]];
        const deep = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && deep > 1.5) say('parts of the table overlap', `${p} and ${q} by ${px(deep)}px`);
      }
    }
  }
  return [...found];
}
