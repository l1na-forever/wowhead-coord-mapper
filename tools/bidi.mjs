// Minimal WebDriver BiDi client for headless Firefox, using Node's built-in WebSocket.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const KEYS = { enter: '', escape: '' };

const STARTUP_TIMEOUT_MS = 30000;
const COMMAND_TIMEOUT_MS = 60000;
const POLL_MS = 250;

// For several seconds after a Wowhead page loads, its timers intermittently run seconds late. This is true
// once ten 50 ms timers in a row fire roughly on time.
const TIMERS_ON_TIME = `(async () => {
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    await new Promise((r) => setTimeout(r, 50));
    if (performance.now() - start > 200) return false;
  }
  return true;
})()`;

export async function launchFirefox() {
  const profile = mkdtempSync(join(tmpdir(), 'whcm-profile-'));
  const proc = spawn(process.env.FIREFOX || 'firefox', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exited = new Promise((resolve) => {
    proc.on('exit', resolve);
    proc.on('error', resolve);
  });
  process.on('exit', () => proc.kill());
  const shutDown = async () => {
    proc.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true });
  };

  try {
    const browser = await connect(await bidiUrl(proc));
    return {
      ...browser,
      async close() {
        browser.disconnect();
        await shutDown();
      },
    };
  } catch (error) {
    await shutDown();
    throw error;
  }
}

// Firefox prints the WebDriver BiDi address on stderr once it's listening.
function bidiUrl(proc) {
  return new Promise((resolve, reject) => {
    let log = '';
    const fail = (error) => {
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error(`Firefox didn't start within ${STARTUP_TIMEOUT_MS} ms:\n${log.slice(-1000)}`)), STARTUP_TIMEOUT_MS);
    const onData = (chunk) => {
      log += chunk;
      const match = log.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
      if (!match) return;
      clearTimeout(timer);
      proc.stderr.off('data', onData).resume(); // keep draining, so Firefox never blocks on a full pipe
      resolve(match[1]);
    };
    proc.stderr.on('data', onData);
    proc.on('error', fail);
    proc.on('exit', (code) => fail(new Error(`Firefox exited with ${code}:\n${log.slice(-1000)}`)));
  });
}

async function connect(wsUrl) {
  const ws = new WebSocket(`${wsUrl}/session`);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`Could not connect to ${wsUrl}`));
  });

  let nextId = 1;
  let lost = null;
  const pending = new Map();
  const settle = (id, settleWith) => {
    const command = pending.get(id);
    if (!command) return;
    pending.delete(id);
    clearTimeout(command.timer);
    settleWith(command);
  };
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    settle(message.id, ({ resolve, reject }) =>
      message.type === 'error' ? reject(new Error(`${message.error}: ${message.message}`)) : resolve(message.result),
    );
  };
  // If Firefox crashes or quits, everything waiting on it fails instead of hanging.
  ws.onclose = () => {
    lost = new Error('Lost the connection to Firefox');
    for (const id of pending.keys()) settle(id, ({ reject }) => reject(lost));
  };

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (lost) return reject(lost);
      const id = nextId++;
      const timer = setTimeout(() => settle(id, () => reject(new Error(`No reply to ${method} within ${COMMAND_TIMEOUT_MS} ms`))), COMMAND_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('session.new', { capabilities: {} });
  const { context } = await send('browsingContext.create', { type: 'tab' });
  await send('browsingContext.activate', { context });
  await send('browsingContext.setViewport', { context, viewport: { width: 1400, height: 1000 } });

  return {
    disconnect: () => ws.close(),

    // Wowhead serves a bot check first, which reloads into the real page (aborting a normal navigation
    // wait), so this waits for `ready` instead. Starting from about:blank keeps the previous page from matching.
    async navigate(url, ready = 'window.WH?.getPageData?.("menu.def.zones")') {
      await send('browsingContext.navigate', { context, url: 'about:blank', wait: 'complete' });
      await send('browsingContext.navigate', { context, url, wait: 'none' });
      await this.waitFor(ready, { timeout: 30000 });
    },

    waitForTimers() {
      return this.waitFor(TIMERS_ON_TIME, { timeout: 30000 });
    },

    // Evaluates an expression in the page and returns its JSON-serialisable value.
    async evaluate(expression) {
      const result = await send('script.evaluate', {
        expression: `(async () => JSON.stringify(await (${expression})))()`,
        target: { context },
        awaitPromise: true,
      });
      if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
      const json = result.result.value;
      return json === undefined ? undefined : JSON.parse(json);
    },

    // Runs a script's source as-is, like a userscript manager with @grant none.
    async run(source) {
      const result = await send('script.evaluate', { expression: source, target: { context }, awaitPromise: false });
      if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
    },

    async waitFor(expression, { timeout = 15000 } = {}) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = await this.evaluate(expression).catch((error) => {
          if (error === lost) throw error;
        });
        if (value) return value;
        await sleep(POLL_MS);
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    },

    click: (x, y) =>
      send('input.performActions', {
        context,
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            actions: [
              { type: 'pointerMove', x: Math.round(x), y: Math.round(y) },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      }),

    // `key` is a character, or a WebDriver key code such as KEYS.escape.
    press: (key) =>
      send('input.performActions', {
        context,
        actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: key }, { type: 'keyUp', value: key }] }],
      }),

    async screenshot(box) {
      const { data } = await send('browsingContext.captureScreenshot', { context, clip: { type: 'box', ...box } });
      return Buffer.from(data, 'base64');
    },
  };
}
