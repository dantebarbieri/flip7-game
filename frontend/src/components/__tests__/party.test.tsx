import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { rememberName, rememberSession, sessionFor } from '@/lib/online';
import PartyRoute from '@/routes/party';

const ID = '0b9d6c0e-7a44-4c3e-9d0a-5d1f6f3f2a10';

type Answer = [status: number, body: unknown];
const INFO: Answer = [200, { room_code: 'ABC234', phase: 'lobby', players: 1, seats: 8 }];
const NONE: Answer = [404, 'Room not found'];
const SEAT: Answer = [200, { room_code: 'ABC234', session_token: 'seat', created: true }];

/** What was asked, as "POST /api/party/… Mom". */
let asked: string[];

/** Each request gets the next answer for it, and the last one from then on. */
function serve(answers: Record<string, Answer[]>) {
  asked = [];
  vi.stubGlobal('fetch', async (url: string, { method, body }: { method: string; body?: string }) => {
    asked.push([method, url, ...(body ? [JSON.parse(body).player_name] : [])].join(' '));
    const left = answers[`${method} ${url}`]!;
    const [status, answer] = left.length > 1 ? left.shift()! : left[0]!;
    return typeof answer === 'string' ? new Response(answer, { status }) : Response.json(answer, { status });
  });
}

const LINK = `/api/party/${ID}`;
const posts = () => asked.filter((what) => what.startsWith('POST'));

function Room() {
  return <p>At table {useParams().code}</p>;
}

function follow(hash = '') {
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/party/${ID}${hash}`]}>
        <Routes>
          <Route path="party/:id" element={<PartyRoute />} />
          <Route path="rooms/:code" element={<Room />} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('the name in the link comes before the last one used, and one seat is taken', async () => {
  rememberName('Old');
  serve({ [`GET ${LINK}`]: [NONE], [`POST ${LINK}`]: [SEAT] });
  follow('#name=%20Zo%C3%AB%20%26%20a%20very%20long%20name%20');
  await screen.findByText('At table ABC234');
  expect(posts()).toEqual([`POST ${LINK} Zoë & a very long na`]);
  expect(sessionFor('ABC234')).toEqual({ token: 'seat', account: null });
});

test('a seat in this browser is used again', async () => {
  rememberSession('ABC234', { token: 'mine', account: null });
  serve({ [`GET ${LINK}`]: [INFO] });
  follow('#name=Mom');
  await screen.findByText('At table ABC234');
  expect(posts()).toEqual([]);
  expect(sessionFor('ABC234')?.token).toBe('mine');
});

test('someone new is asked for a name once', async () => {
  serve({ [`GET ${LINK}`]: [INFO], [`POST ${LINK}`]: [SEAT] });
  follow();
  const join = await screen.findByRole('button', { name: 'Join' });
  expect(join).toBeDisabled();
  await userEvent.type(screen.getByLabelText('Your name'), 'Dad{Enter}');
  await screen.findByText('At table ABC234');
  expect(posts()).toEqual([`POST ${LINK} Dad`]);
});

test('a full or started table can be watched', async () => {
  rememberName('Late');
  serve({
    [`GET ${LINK}`]: [INFO],
    [`POST ${LINK}`]: [[400, 'This game has already started']],
    'POST /api/rooms/ABC234/spectate': [[200, { session_token: 'eyes' }]],
  });
  follow();
  await screen.findByText('This game has already started');
  expect(screen.getByRole('link', { name: 'All games' })).toHaveAttribute('href', 'https://accounts.danteb.com/');
  await userEvent.click(screen.getByRole('button', { name: 'Watch' }));
  await screen.findByText('At table ABC234');
  expect(sessionFor('ABC234')?.token).toBe('eyes');
});

test('after an error one can try again', async () => {
  rememberName('Mom');
  serve({ [`GET ${LINK}`]: [NONE], [`POST ${LINK}`]: [[503, 'updating'], SEAT] });
  follow();
  await screen.findByText(/being updated/);
  expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.getByText('At table ABC234')).toBeVisible());
  expect(posts()).toHaveLength(2);
});
