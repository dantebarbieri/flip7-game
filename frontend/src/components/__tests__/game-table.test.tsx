import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GameCard from '@/components/game-card';
import GameTable from '@/components/game-table';
import ScenePlayer, { type Scene } from '@/components/scene-player';
import scenes from '@/fixtures/scenes.json';
import { MotionProvider } from '@/hooks/use-reduced-motion';
import { fromView } from '@/lib/table-state';
import { loadTestEngine } from '@/test-engine';

const all = scenes as unknown as Scene[];
const scene = (id: string) => all.find((s) => s.id === id)!;

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

test('cards announce their face and state, and a hidden card does not', () => {
  const { rerender } = render(<GameCard card="12" />);
  expect(screen.getByRole('img', { name: '12' })).toBeInTheDocument();
  rerender(<GameCard card="12" mark="cracked" />);
  expect(screen.getByRole('img', { name: '12, duplicate' })).toBeInTheDocument();
  rerender(<GameCard />);
  expect(screen.getByRole('img', { name: 'Face-down card' })).toBeInTheDocument();
});

test('a card can lose its motion halfway, as when the table is sent again', () => {
  const { rerender } = render(<GameCard card="12" motion={{ ms: 900 }} />);
  expect(screen.getByRole('img', { name: '12' }).closest('.game-card')).toHaveClass('art-play');
  rerender(<GameCard card="8" />);
  expect(screen.getByRole('img', { name: '8' }).closest('.game-card')).not.toHaveClass('art-play');
});

test('hit and stay are offered on my turn only', async () => {
  const onAction = vi.fn();
  const mine = fromView(scene('near-miss').start);
  const { rerender } = render(<GameTable state={mine} me={0} showOdds onAction={onAction} />);
  await userEvent.click(screen.getByRole('button', { name: 'Hit' }));
  await userEvent.click(screen.getByRole('button', { name: /^Stay/ }));
  expect(onAction.mock.calls).toEqual([[{ type: 'Hit' }], [{ type: 'Stay' }]]);
  expect(screen.getByRole('meter', { name: 'Chance of busting' })).toHaveAttribute('aria-valuenow', '35');

  rerender(<GameTable state={{ ...mine, needed: { type: 'HitOrStay', player: 1, can_stay: true } }} me={0} />);
  expect(screen.getByRole('button', { name: 'Hit' })).toBeDisabled();
  expect(screen.queryByRole('meter')).not.toBeInTheDocument();
});

test('a player without cards is told why they cannot stay', () => {
  const state = fromView(scene('near-miss').start);
  render(<GameTable state={{ ...state, needed: { type: 'HitOrStay', player: 0, can_stay: false } }} me={0} onAction={() => {}} />);
  expect(screen.getByRole('button', { name: /You need a card first/ })).toBeDisabled();
});

test('targets are buttons that can be chosen from the keyboard', async () => {
  const onAction = vi.fn();
  render(<GameTable state={fromView(scene('freeze').steps[0]!.view)} me={0} onAction={onAction} />);
  const targets = screen.getAllByRole('button', { name: /^Freeze: choose/ });
  // Each on their panel and again near the thumb.
  expect(targets).toHaveLength(6);
  screen.getByRole('button', { name: /choose Mo, 23 points this round/ }).focus();
  await userEvent.keyboard('{Enter}');
  expect(onAction).toHaveBeenCalledWith({ type: 'ChooseTarget', target: 1 });
});

test('which bot someone is can be seen, and heard when choosing', async () => {
  await loadTestEngine();
  const state = fromView(scene('freeze').steps[0]!.view);
  const { rerender } = render(<GameTable state={{ ...state, needed: null }} me={0} bots={[null, 'Bully', null]} />);
  expect(within(screen.getByRole('region', { name: 'Mo' })).getByRole('button', { name: 'Mo is a bot: Bully' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /is a bot/ })).toHaveLength(1);
  rerender(<GameTable state={state} me={0} bots={[null, 'Bully', null]} />);
  expect(screen.getByRole('button', { name: /choose Mo \(Bully bot\), 23 points this round/ })).toBeInTheDocument();
  // No button in a button.
  expect(screen.queryByRole('button', { name: /is a bot/ })).toBeNull();
});

test('eight players all show their cards, points and status', () => {
  const last = scene('table').steps.at(-1)!.view;
  render(<GameTable state={fromView(last)} me={0} />);
  last.names.forEach((name, i) => {
    const panel = screen.getByRole('region', { name });
    const cards = within(panel).getAllByRole('img').filter((el) => el.tagName === 'svg');
    expect(cards.length).toBeGreaterThanOrEqual(last.players[i]!.cards.length);
    expect(within(panel).getByText(`${last.players[i]!.total} pts`)).toBeInTheDocument();
  });
  expect(screen.getAllByText('Bust')).toHaveLength(2);
});

test('a scene plays to the end with motion turned off', async () => {
  vi.useFakeTimers();
  render(
    <MotionProvider force>
      <ScenePlayer scene={scene('bust')} start={1} />
    </MotionProvider>,
  );
  act(() => screen.getByRole('button', { name: 'Step' }).click());
  expect(screen.getByRole('img', { name: '12, duplicate' })).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(within(screen.getByRole('region', { name: 'You' })).getByText('Bust')).toBeInTheDocument();
  vi.useRealTimers();
});
