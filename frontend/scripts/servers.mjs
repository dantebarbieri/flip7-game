// The servers the browser tests talk to. A test must never talk to one that was
// left running by something else, as it may serve another build.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import path from 'node:path';
import { preview } from 'vite';

const FRONTEND = path.resolve(import.meta.dirname, '..');
const PORT = 5184;

const listens = (port, host) =>
  new Promise((resolve) => {
    const socket = connect({ port, host });
    const answer = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => answer(true)).once('error', () => answer(false));
  });

async function mustBeFree(port) {
  for (const host of ['127.0.0.1', '::1']) {
    if (await listens(port, host)) throw new Error(`Port ${port} is taken. Stop what is running there first (lsof -i :${port}).`);
  }
}

/**
 * Serve a build of the app from this process, so that it ends with it. With
 * BASE_URL set, use the app that runs there. The address has no slash at its end.
 */
export async function serveApp(outDir = 'dist', port = PORT) {
  if (process.env.BASE_URL) return { url: process.env.BASE_URL, close: async () => {} };
  await mustBeFree(port);
  const server = await preview({ root: FRONTEND, logLevel: 'silent', build: { outDir }, preview: { port, strictPort: true } });
  return { url: `http://localhost:${port}/flip7`, close: () => server.close() };
}

/** Run a program until it answers at `url`. Fails at once if it stops before that. */
export async function startProgram(file, env, url) {
  await mustBeFree(new URL(url).port);
  const program = spawn(file, [], { env: { ...process.env, ...env }, stdio: 'inherit' });
  let ended;
  const gone = new Promise((resolve) => {
    program.once('error', (e) => resolve((ended = e.message)));
    program.once('exit', (code, signal) => resolve((ended = `it ended with ${signal ?? code}`)));
  });
  const kill = async () => {
    program.kill('SIGKILL');
    await gone;
  };
  const end = Date.now() + 20_000;
  while (!(await fetch(url).then((r) => r.ok, () => false))) {
    if (!ended && Date.now() > end) {
      await kill();
      ended = 'it does not answer';
    }
    if (ended) throw new Error(`${path.basename(file)} did not start: ${ended}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return { kill };
}

/**
 * Whether an error is only WebKit's word for a request to this host that began
 * while the page was being left. It says so even where the page catches it, and
 * never otherwise. The message has the address without `http:/`.
 */
export function cutOff(browser, error, url) {
  const [address, ...rest] = error.message.split(' due to access control checks.');
  return browser === 'webkit' && rest.length === 1 && !rest[0] && !address.includes(' ') && address.startsWith(`/${new URL(url).host}/`);
}
