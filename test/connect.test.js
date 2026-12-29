import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { FlowCore } from 'flowcore-connect';
import { ANSWER, flowcore, KEY } from './support.js';

const express = createRequire(import.meta.url)('express5');
const samples = JSON.parse(readFileSync(new URL('./connect.samples.json', import.meta.url), 'utf8'));
const app = express();
app.get('/clients/:id', (request, response) => response.end());

/** An SDK whose lines are kept. */
function sdk(url, options = {}) {
  const lines = [];
  const it = new FlowCore({ apiKey: KEY, url, log: (line) => lines.push(line), ...options });
  return { it, lines };
}
const refused =
  (status, error, headers = {}) =>
  (response) =>
    response.writeHead(status, headers).end(JSON.stringify({ error }));
const waitFor = async (done) => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
};

test('sends the message of the samples, once, with the key in the header only', async (context) => {
  const server = await flowcore(context);
  const { it, lines } = sdk(server.url, { environment: 'development' });
  assert.deepEqual(await it.connect(app), { ok: true, application: 'Salon Desk', ...ANSWER.data.manifest });
  assert.equal(server.requests.length, 1);
  const [{ method, url, headers, body }] = server.requests;
  assert.deepEqual(
    [method, url, headers.authorization],
    ['POST', '/api/v1/connect/register', `Bearer ${KEY}`],
  );
  assert.deepEqual(body, it.preview(app));
  assert.deepEqual(body.manifest.routes, [{ method: 'GET', path: '/clients/:id' }]);
  // The same fields as in the samples, in the same places.
  const shape = (value) =>
    Array.isArray(value)
      ? value.slice(0, 1).map(shape)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, shape(inner)]))
        : true;
  assert.deepEqual(shape(body), shape(samples.register));
  assert.ok(!JSON.stringify([body, lines]).includes(KEY));
  assert.deepEqual(lines, ['[flowcore] Connected as "Salon Desk" (development), version 1 is new.']);
});

test('reads the answer of the samples', async (context) => {
  const server = await flowcore(context, (response) => response.end(JSON.stringify(samples.answer)));
  assert.equal((await sdk(server.url).it.connect(app)).ok, true);
});

test('leaves the environment out when nobody named one', () => {
  assert.equal('environment' in sdk('https://flowcore.example').it.preview(app), false);
});

for (const [name, status, error, reason] of [
  ['an unknown key', 401, { message: 'Send a valid app key' }, /doesn't know this key/],
  [
    'a wrong field',
    400,
    {
      message: 'Some fields are not valid',
      details: [{ path: 'manifest.name', message: 'This looks like a secret' }],
    },
    /manifest\.name: This looks like a secret/,
  ],
  ['another environment', 409, { message: 'This key is for production' }, /for production/],
]) {
  test(`says why and doesn't try again after ${name}`, async (context) => {
    const server = await flowcore(context, refused(status, error));
    const { it, lines } = sdk(server.url);
    const result = await it.connect(app);
    assert.match(result.reason, reason);
    assert.deepEqual([result.ok, result.retries], [false, false]);
    assert.match(lines[0], /Your app isn't affected/);
    assert.ok(!lines.join().includes(KEY));
  });
}

test('tries again after a while when FlowCore is away, and says it once', async (context) => {
  const before = await flowcore(context);
  await before.close();
  const { port } = before;
  const { it, lines } = sdk(`http://127.0.0.1:${port}`);
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const result = await it.connect(app);
  assert.deepEqual([result.ok, result.retries], [false, true]);
  assert.match(result.reason, /can't be reached/);

  const server = await flowcore(
    context,
    (response, count) => {
      if (count === 1) refused(503, { message: 'Busy' })(response);
      else response.end(JSON.stringify(ANSWER));
    },
    port,
  );
  context.mock.timers.tick(9_999);
  await waitFor(() => server.requests.length > 0);
  assert.equal(server.requests.length, 0);
  context.mock.timers.tick(2_001);
  await waitFor(() => server.requests.length === 1);
  assert.equal(server.requests.length, 1);
  // Busy, so it waits for a minute now.
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 100 && lines.length < 2; i++) {
    context.mock.timers.tick(1_000);
    await waitFor(() => lines.length === 2);
  }
  assert.equal(server.requests.length, 2);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /Connected as/);
});

test('never sends the key to where an answer points', async (context) => {
  const other = await flowcore(context);
  const server = await flowcore(context, (response) =>
    response.writeHead(307, { Location: `${other.url}/api/v1/connect/register` }).end(),
  );
  const result = await sdk(server.url).it.connect(app);
  assert.match(result.reason, /status 307, not as FlowCore does/);
  assert.equal(other.requests.length, 0);
});

test('never throws, whatever is missing or wrong', async () => {
  for (const [options, reason] of [
    [{ apiKey: undefined }, /FLOWCORE_API_KEY is not set/],
    [{ apiKey: 'fc_an-api-token' }, /not an app key/],
    [{ url: undefined }, /FLOWCORE_URL is not set/],
    [{ url: 'flowcore' }, /not a web address/],
    [{ url: 'http://flowcore.example' }, /https:\/\//],
    [{ url: 'https://me:word@flowcore.example' }, /password/],
    [{ environment: 'live' }, /production, staging or development/],
  ]) {
    const result = await sdk('http://127.0.0.1:9', options).it.connect(app);
    assert.match(result.reason, reason);
    assert.equal(result.retries, false);
  }
  assert.match((await sdk('http://127.0.0.1:9').it.connect({})).reason, /not an Express app/);
  const broken = new FlowCore({
    log: () => {
      throw new Error('full');
    },
  });
  assert.equal((await broken.connect(app)).ok, false);
});
