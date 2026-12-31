import { readFileSync, readdirSync } from 'node:fs';
import { tablePath } from '@/components/online/find-match';
import { BASE } from '@/lib/paths';

/**
 * The host is shared with other games, so an address that starts at its root
 * belongs to someone else. Only the router adds the path of the game by itself.
 */
const ROOTED = [
  /\b(?:fetch|assign|open|register|Worker|WebSocket|EventSource)\(\s*['"`]\//,
  /\b(?:href|src|action|poster)=(?:\{\s*)?['"`]\//,
  /\$\{(?:[\w.]*\.)?(?:origin|host)\}\//,
  /\burl\(\s*['"]?\//,
  /\blocation\.(?:href|pathname)\s*={1,3}\s*['"`]\//,
];
const rooted = (text: string) => text.split('\n').filter((line) => ROOTED.some((pattern) => pattern.test(line)));

test('nothing asks for an address outside the game', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((name) => /\.(tsx?|css)$/.test(name) && !name.includes('__tests__'));
  expect(files.length).toBeGreaterThan(50);
  expect(files.flatMap((name) => rooted(readFileSync(`src/${name}`, 'utf8')).map((line) => `${name}: ${line.trim()}`))).toEqual([]);
});

test('such an address would be found', () => {
  const wrong = ['fetch(`/api${path}`)', "<a href='/rules'>", '<img src={`/x.svg`} />', '`${window.location.origin}/rooms/${code}`', '`wss://${host}/api`', 'url(/font.woff2)', "location.pathname === '/play'"];
  for (const line of wrong) expect(rooted(line)).toEqual([line]);
  for (const line of ['<Link to="/rules">', '`${origin}${BASE}/rooms`', 'fetch(`${BASE}/api`)', '<a href={ALL_GAMES}>']) expect(rooted(line)).toEqual([]);
});

test('storage is named after the game', () => {
  const keys = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('__tests__'))
    .flatMap((name) => Array.from(readFileSync(`src/${name}`, 'utf8').matchAll(/^const \w*(?:KEY|SESSIONS|NAME) = '([^']*)'/gm), (match) => match[1]!));
  expect(keys.length).toBeGreaterThan(5);
  expect(keys.filter((key) => !key.startsWith('flip7:'))).toEqual([]);
});

test('only a table of this game is opened in the app', () => {
  expect(BASE).toBe('/flip7');
  const { origin } = window.location;
  expect(tablePath(`${origin}/flip7/rooms/ABC234`)).toBe('/rooms/ABC234');
  for (const other of [`${origin}/rooms/ABC234`, `${origin}/skyjo/rooms/ABC234`, 'https://example.com/flip7/rooms/ABC234', 'nonsense://']) expect(tablePath(other)).toBeNull();
});
