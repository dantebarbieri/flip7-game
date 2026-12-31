import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BotBadge from '@/components/bot-badge';
import { botsNamed } from '@/lib/bots';
import { loadTestEngine } from '@/test-engine';

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  await loadTestEngine();
});

const badge = (name = 'Mia') => screen.getByRole('button', { name: new RegExp(`^${name} is a bot`) });
const bubble = () => screen.queryByRole('tooltip');
const mouse = (type: string, movementX = 0, element: Element = badge()) =>
  fireEvent(element, new PointerEvent(type, { bubbles: true, pointerType: 'mouse', movementX }));
/** What userEvent does here has no distance. */
const hover = (element: Element) => {
  mouse('pointerover', 0, element);
  mouse('pointermove', 1, element);
};
const touch = async (element: Element) => userEvent.pointer([{ keys: '[TouchA]', target: element }]);

test('a tap opens and closes it, and so does a tap elsewhere', async () => {
  render(
    <>
      <BotBadge name="Mia" bot="Banker" />
      <p>Elsewhere</p>
    </>,
  );
  expect(badge()).toHaveAttribute('aria-expanded', 'false');
  await touch(badge());
  expect(bubble()).toHaveTextContent('BankerMedium, 1500Has a number in mind and banks as soon as it gets there.');
  expect(badge()).toHaveAttribute('aria-expanded', 'true');
  expect(badge()).toHaveAttribute('aria-controls', bubble()!.id);
  await touch(badge());
  expect(bubble()).toBeNull();
  await touch(badge());
  await touch(screen.getByText('Elsewhere'));
  expect(bubble()).toBeNull();
});

test('a mouse opens it by passing over, and a click keeps it open', async () => {
  render(<BotBadge name="Mia" bot="Banker" />);
  hover(badge());
  expect(bubble()).toBeInTheDocument();
  mouse('pointerout');
  await vi.waitFor(() => expect(bubble()).toBeNull());
  await userEvent.click(badge());
  await userEvent.unhover(badge());
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(bubble()).toBeInTheDocument();
});

test('a still mouse does not open it, nor one that has just closed it', async () => {
  render(<BotBadge name="Mia" bot="Banker" />);
  mouse('pointerover');
  mouse('pointermove');
  expect(bubble()).toBeNull();
  mouse('pointermove', 1);
  expect(bubble()).toBeInTheDocument();
  fireEvent.click(badge());
  fireEvent.click(badge());
  mouse('pointermove', 1);
  expect(bubble()).toBeNull();
  mouse('pointerout');
  hover(badge());
  expect(bubble()).toBeInTheDocument();
});

test('the keyboard opens it, Escape closes it, and the focus stays', async () => {
  render(<BotBadge name="Mia" bot="Banker" />);
  await userEvent.tab();
  expect(bubble()).toBeNull();
  for (const key of ['{Enter}', ' ']) {
    await userEvent.keyboard(key);
    expect(bubble()).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(bubble()).toBeNull();
    expect(badge()).toHaveFocus();
  }
});

test('there is one at a time, and scrolling closes it', async () => {
  render(
    <div data-testid="list">
      <BotBadge name="Mia" bot="Banker" />
      <BotBadge name="Leo" bot="Racer" />
    </div>,
  );
  await userEvent.click(badge('Mia'));
  hover(badge('Leo'));
  expect(screen.getAllByRole('tooltip')).toHaveLength(1);
  expect(bubble()).toHaveTextContent(/^Racer/);
  fireEvent.scroll(screen.getByTestId('list'));
  expect(bubble()).toBeNull();
});

test('it says for whom a bot plays on', async () => {
  const { rerender } = render(<BotBadge name="Dana" bot="Accountant" left />);
  await userEvent.click(badge('Dana'));
  expect(bubble()).toHaveTextContent(/Playing for Dana, who left\.$/);
  rerender(<BotBadge name="You" bot="Accountant" left />);
  expect(screen.getByRole('button', { name: 'A bot plays for you: Accountant' })).toBeInTheDocument();
  expect(bubble()).toHaveTextContent(/Playing for you, because you left\.$/);
});

test('a bot this page does not know still has its name', async () => {
  render(<BotBadge name="Mia" bot="Newcomer" />);
  await userEvent.click(badge());
  expect(bubble()).toHaveTextContent(/^Newcomer$/);
});

test('simulated players are recognized by their names', () => {
  expect(botsNamed(['Racer', 'Three Card 2', 'Mia'])).toEqual(['Racer', 'Three Card', null]);
});
