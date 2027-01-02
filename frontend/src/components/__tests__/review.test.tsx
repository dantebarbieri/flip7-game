import { fireEvent, render, screen } from '@testing-library/react';
import ReviewDialog, { insightAt, saveReview } from '@/components/review';
import type { SeatReview } from '@/lib/engine';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/accounts', () => ({ accounts: { api, getState: () => ({ account: { kind: 'full', id: 'a' } }) } }));

test('agreement counts target seats and includes close calls independently of the grade', () => {
  const record = { names: ['Alex', 'Blair'], rules_name: 'Standard', rules_rev: 1, seed: 1, actions: [] };
  const self = { type: 'ChooseTarget', target: 0 } as const;
  const other = { type: 'ChooseTarget', target: 1 } as const;
  const choice: SeatReview['choices'][number] = {
    step: 1, grade: 'Great', round: 1, points: 12, risk: 0, card: 'freeze', played: self, grandmaster: other,
    alternatives: [[self, 0.6], [other, 0.4]], gap: -0.2, clear: true,
  };
  const seat: SeatReview = {
    choices: [choice, { ...choice, step: 5, grade: 'Close', grandmaster: self, clear: false }],
    hits: 0, busts: 0, expected_busts: 0, estimate: null,
  };
  vi.stubGlobal('Worker', class {
    onmessage!: (event: { data: SeatReview[] }) => void;
    postMessage() { this.onmessage({ data: [seat] }); }
    terminate() {}
  });
  try {
    const onJump = vi.fn();
    render(<ReviewDialog record={record} seat={0} onSeat={vi.fn()} onJump={onJump} onClose={vi.fn()} />);
    expect(screen.getByText('Grandmaster agreement: 50.0%')).toBeVisible();
    expect(screen.getByText(/Matched 1 of 2 eligible decisions/)).toBeVisible();
    expect(screen.getByText('Grandmaster would play: Freeze → Blair · Different choice')).not.toBeVisible();
    fireEvent.click(screen.getAllByText(/Round 1 · Freeze/)[0]!);
    expect(screen.getByText('Grandmaster would play: Freeze → Blair · Different choice')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'Close 1'}));
    expect(screen.queryByText('See move 1')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Review: Close'}));
    expect(onJump).toHaveBeenCalledWith(5);
    expect(insightAt(seat.choices,0)).toMatchObject({current:{step:1},next:{step:5}});
    expect(insightAt(seat.choices,2)).toMatchObject({previous:{step:1},next:{step:5},current:undefined});
    expect(insightAt(seat.choices,4)).toMatchObject({previous:{step:1},current:{step:5},next:undefined});
  } finally {
    vi.unstubAllGlobals();
  }
});

test('sends only a signed-in owner’s summary and tolerates an unavailable history service', async () => {
  const owner = { owner: 'a', ref: '01234567-89ab-cdef-0123-456789abcdef', seat: 2 };
  const review: SeatReview = { choices: Array(20), hits: 3, busts: 1, expected_busts: 0.6, estimate: [1450, 1250, 1650] };
  await saveReview({ ...owner, owner: 'b' }, review);
  await saveReview({ ...owner, ref: 'missing' }, review);
  await saveReview(owner, { ...review, estimate: null });
  expect(api).not.toHaveBeenCalled();
  api.mockRejectedValueOnce(new Error('offline'));
  await saveReview(owner, review);
  expect(api).toHaveBeenCalledWith(`/v1/me/reviews/flip7/${owner.ref}`, {
    method: 'PUT', body: JSON.stringify({ seat: 2, version: 'flip7-1', decisions: 20, rating: 1450, lower: 1250, upper: 1650 }),
  });
});
