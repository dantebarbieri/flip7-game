import type { Step } from '@/types';
import { BRISK, NONE, NORMAL, STILL, planStep } from '@/lib/choreography';
import { engine } from '@/lib/engine';
import { beforeDeal, type TableState } from '@/lib/table-state';
import { loadTestEngine } from '@/test-engine';

beforeAll(loadTestEngine);

const BOTS = ['Racer', 'Daredevil', 'Bully', 'Accountant'];
const GAMES = 120;
let awaitingBonus = 0;

/** What everyone sees: the number beside each line is what those cards are worth. */
function check(state: TableState, where: string) {
  for (const player of state.players) {
    const cards = player.cards.map((c) => c.card);
    const worth = engine.score({ cards, status: player.status });
    // The seventh number counts first, and its bonus when Flip 7 is announced.
    const expected = worth.bonus && player.status === 'active' ? { ...worth, bonus: 0, total: worth.total - worth.bonus } : worth;
    if (expected !== worth) awaitingBonus++;
    expect(player.score, `${where}: ${player.name} with ${cards.join(' ')} (${player.status})`).toEqual(expected);
  }
}

test('in random games the displayed score always belongs to the displayed cards', () => {
  const tempos = [NORMAL, BRISK, STILL, NONE];
  const seen = new Set<string>();
  let beats = 0;
  let sevens = 0;
  for (let seed = 1; seed <= GAMES; seed++) {
    const players = 2 + (seed % 7);
    const names = Array.from({ length: players }, (_, i) => `P${i}`);
    const { id, ...deal } = engine.createGame({ names, seed });
    let state = beforeDeal(deal.view);
    let step: Step = deal;
    for (let move = 0; ; move++) {
      for (const event of step.events) {
        seen.add(event.type);
        if (event.type === 'flipped_seven') sevens++;
      }
      for (const beat of planStep(state, step, tempos[seed % tempos.length])) {
        beats++;
        state = beat.state;
        check(state, `game ${seed}, move ${move}`);
      }
      const { action_needed: needed } = step.view;
      if (needed.type === 'GameOver') break;
      const bot = 'player' in needed ? BOTS[(seed + needed.player) % BOTS.length]! : BOTS[0]!;
      step = engine.applyAction(id, engine.botAction(id, bot), false);
    }
    engine.freeGame(id);
  }
  // Only for a beat, once per Flip 7.
  expect(awaitingBonus).toBe(sevens);
  // The games were worth looking at.
  expect(beats).toBeGreaterThan(20_000);
  for (const event of ['busted', 'second_chance_used', 'second_chance_given', 'set_aside', 'played', 'discarded', 'flipped_seven', 'reshuffled']) {
    expect(seen, event).toContain(event);
  }
}, 60_000);
