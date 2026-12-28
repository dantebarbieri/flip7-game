import type { Scene } from '@/components/scene-player';
import scenes from '@/fixtures/scenes.json';
import { BRISK, NORMAL, STILL, duration, planStep, scaleTempo } from '@/lib/choreography';
import { motionDelay } from '@/lib/card-motion';
import { fromView, settle, type TableState } from '@/lib/table-state';

const all = scenes as unknown as Scene[];

/** Everything the engine also knows, without the card identities. */
function visible(state: TableState) {
  return {
    lines: state.players.map((p) => ({ cards: p.cards.map((c) => c.card), status: p.status, score: p.score, total: p.total })),
    // A card set aside moves to the stage when its owner has to choose a target.
    pending: [...state.aside, ...(state.staged ? [state.staged] : [])].map((c) => [c.player, c.card]),
    deck: state.deckSize,
    discards: state.discardSize,
  };
}

function eachStep(run: (state: TableState, scene: Scene, index: number) => TableState) {
  for (const scene of all) {
    let state = fromView(scene.start);
    scene.steps.forEach((_, i) => {
      state = run(state, scene, i);
    });
  }
}

test('playing the events back arrives at the engine’s own view', () => {
  eachStep((state, scene, i) => {
    const step = scene.steps[i]!;
    const beats = planStep(state, step);
    const settled = beats.at(-1)!.state;
    const played = beats.length > 1 ? beats.at(-2)!.state : state;
    expect(visible(played), `${scene.id} step ${i}`).toEqual(visible(settled));
    expect(visible(settled)).toEqual(visible(fromView(step.view)));
    return settled;
  });
});

test('a card keeps its identity from the stage to the line', () => {
  eachStep((state, scene, i) => {
    const beats = planStep(state, scene.steps[i]!);
    for (const beat of beats) {
      const ids = [
        ...beat.state.players.flatMap((p) => p.cards),
        ...beat.state.aside,
        ...(beat.state.staged ? [beat.state.staged] : []),
      ].map((c) => c.id);
      expect(new Set(ids).size, `${scene.id} step ${i}`).toBe(ids.length);
    }
    return beats.at(-1)!.state;
  });
  const bust = all.find((s) => s.id === 'bust')!;
  const beats = planStep(fromView(bust.steps[0]!.view), bust.steps[1]!);
  const staged = beats[0]!.state.staged!;
  expect(staged).toMatchObject({ card: '12', faceUp: false, outcome: 'bust' });
  expect(beats.at(-1)!.state.players[0]!.cards.at(-1)).toMatchObject({ id: staged.id, card: '12' });
});

test('a face-down card says nothing about what it is', () => {
  eachStep((state, scene, i) => {
    const beats = planStep(state, scene.steps[i]!);
    for (const beat of beats) {
      if (beat.state.staged && !beat.state.staged.faceUp) expect(beat.say).toBeUndefined();
    }
    return beats.at(-1)!.state;
  });
});

test('suspense grows with the number of cards at stake', () => {
  const nearMiss = all.find((s) => s.id === 'near-miss')!;
  const first = planStep(fromView(nearMiss.start), nearMiss.steps[0]!);
  const second = planStep(first.at(-1)!.state, nearMiss.steps[1]!);
  expect(first[0]!.state.staged!.tension).toBe(1);
  expect(second[0]!.state.staged!.tension).toBe(2);
  expect(second[0]!.ms).toBeGreaterThan(first[0]!.ms);
  expect(second[1]!.state.staged!.outcome).toBe('close');
});

test('one card never takes long, and reduced motion is quickest', () => {
  eachStep((state, scene, i) => {
    const step = scene.steps[i]!;
    const cards = step.events.filter((e) => e.type === 'drew').length;
    const beats = planStep(state, step, NORMAL);
    if (cards === 1) {
      expect(duration(beats), `${scene.id} step ${i}`).toBeLessThanOrEqual(3000);
      expect(duration(planStep(state, step, BRISK))).toBeLessThanOrEqual(duration(beats));
      expect(duration(planStep(state, step, STILL))).toBeLessThanOrEqual(duration(beats));
    }
    const still = planStep(state, step, STILL);
    expect(still.every((beat) => !beat.state.staged || beat.state.staged.faceUp)).toBe(true);
    return beats.at(-1)!.state;
  });
});

test('settling on the same view changes nothing', () => {
  for (const scene of all) {
    const state = fromView(scene.start);
    expect(settle(state, scene.start)).toEqual(state);
  }
});

/** Every number seat 0 shows while a scene's step plays, without repeats. */
function shownScores(id: string, step: number, seat = 0) {
  const scene = all.find((s) => s.id === id)!;
  const from = fromView(step ? scene.steps[step - 1]!.view : scene.start);
  const totals = [from, ...planStep(from, scene.steps[step]!).map((b) => b.state)].map((s) => s.players[seat]!.score.total);
  return totals.filter((total, i) => total !== totals[i - 1]);
}

test('a Flip 7 counts the last card first and then the bonus', () => {
  expect(shownScores('flip-seven', 1)).toEqual([41, 45, 60]);
});

test('a bust takes the points as the card lands', () => {
  expect(shownScores('bust', 1)).toEqual([44, 0]);
  const scene = all.find((s) => s.id === 'bust')!;
  for (const { state } of planStep(fromView(scene.steps[0]!.view), scene.steps[1]!)) {
    const player = state.players[0]!;
    expect(player.score.total === 0).toBe(player.cards.filter((c) => c.card === '12').length === 2);
  }
});

test('the score climbs with every card of a Flip Three', () => {
  expect(shownScores('flip-three', 1, 1)).toEqual([23, 28, 37]);
});

test('pictures move without making anything take longer', () => {
  for (const scene of all) {
    let from = scene.start;
    for (const step of scene.steps) {
      const lively = planStep(fromView(from), step, NORMAL);
      const plain = planStep(fromView(from), step, { ...NORMAL, art: 0 });
      expect(lively.map((b) => b.ms)).toEqual(plain.map((b) => b.ms));
      expect(plain.some((b) => b.state.flight || b.state.staged?.motion)).toBe(false);
      from = step.view;
    }
  }
});

test('the motion is the same whether or not the card busts', () => {
  const safe = all.find((s) => s.id === 'near-miss')!;
  const bust = all.find((s) => s.id === 'bust')!;
  const motions = [safe, bust].map((s) => planStep(fromView(s.steps[0]!.view), s.steps[1]!)[0]!.state.staged!.motion);
  expect(motions[0]).toEqual(motions[1]);
});

test('fast play drops the pictures and reduced motion never has them', () => {
  expect(scaleTempo(BRISK, 0.7).art).toBeGreaterThan(0);
  expect(scaleTempo(BRISK, 0.4).art).toBe(0);
  expect(STILL.art).toBe(0);
});

test('action cards fly to whoever they are played on', () => {
  const scene = all.find((s) => s.id === 'freeze')!;
  const flights = planStep(fromView(scene.steps[0]!.view), scene.steps[1]!).map((b) => b.state.flight);
  expect(flights.find(Boolean)).toMatchObject({ card: 'freeze', target: 1 });
});

test('a motion joins where it left off and ends', () => {
  const motion = { ms: 900 };
  const wait = motionDelay(motion, 1000)!;
  expect(wait).toBeGreaterThan(0);
  expect(motionDelay(motion, 1600)).toBe(wait - 600);
  expect(motionDelay(motion, 1000 + wait + 900)).toBeUndefined();
});
