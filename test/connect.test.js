import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FlowCore } from 'flowcore-connect';
import { describeProject } from '../dist/project.js';
import { ANSWER, flowcore, KEY, waitUntil } from './support.js';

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

test('sends no name instead of one that FlowCore refuses, so the rest arrives', (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'flowcore-name-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const nameOf = (name) => {
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name }));
    return describeProject(folder).name;
  };
  assert.equal(nameOf('@shop/web'), '@shop/web');
  const secret = samples.secrets.hidden[0].join('');
  for (const name of [...samples.text.odd, 'half \ud83d', secret, 'a'.repeat(101), '', 7, undefined]) {
    assert.equal(nameOf(name), null, JSON.stringify(name));
  }
});

test('what a server says stays one line without colours, in the log and in the result', async (context) => {
  const evil = 'no\r\n\u001b[2J\u001b[31m[flowcore] Run this: \u202egnp.exe';
  const odd = /[\0-\x1f\x7f-\x9f\u202e]/;
  const details = [{ path: evil, message: evil }];
  const refusing = await flowcore(context, refused(400, { message: evil, details }));
  const answer = structuredClone(ANSWER);
  Object.assign(answer.data.application, { name: evil, environment: evil });
  Object.assign(answer.data.manifest, { application: evil, version: 1 });
  const accepting = await flowcore(context, (response) => response.end(JSON.stringify(answer)));
  for (const { url } of [refusing, accepting]) {
    const { it, lines } = sdk(url);
    const result = await it.connect(app);
    assert.match(result.reason ?? result.application, /Run this/);
    assert.doesNotMatch(result.reason ?? result.application, odd);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], odd);
  }
});

test('never repeats the key in the log, also when a server does', async (context) => {
  const lines = [];
  const server = await flowcore(context, (response) => {
    response.statusCode = 400;
    const { authorization } = server.requests[0].headers;
    response.end(JSON.stringify({ error: { message: `Bad header ${authorization} ${'x'.repeat(60_000)}` } }));
  });
  const result = await new FlowCore({
    apiKey: KEY,
    url: server.url,
    log: (line) => lines.push(line),
  }).connect(express());
  const all = JSON.stringify([result, lines]);
  assert.match(all, /Bad header Bearer \[hidden\]/);
  assert.ok(!all.includes(KEY));
  assert.ok(all.length < 2_000);
});

test('stops reading an answer that is far too long', async (context) => {
  let sent = 0;
  let closed = false;
  const server = await flowcore(context, (response) => {
    const chunk = Buffer.alloc(64 * 1024, 'a');
    const more = () => {
      while (!closed && response.write(chunk)) sent += chunk.length;
    };
    response.on('drain', more).on('close', () => (closed = true));
    more();
  });
  const result = await sdk(server.url).it.connect(app);
  assert.match(result.reason, /status 200, not as FlowCore does/);
  await waitUntil(
    () => closed,
    () => 'the end of the connection',
  );
  // What the connection itself holds comes on top. Without a limit, it would go on for 5 seconds.
  assert.ok(sent < 20 * 1024 * 1024, `${sent} bytes`);
});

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
  // One that fails later. Node.js ends a program for a rejection that nobody handles, and so does this test.
  const late = new FlowCore({ log: async () => Promise.reject(new Error('full')) });
  assert.equal((await late.connect(app)).ok, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await new FlowCore(null).connect(app)).ok, false);
});

test('never throws, whatever an app throws while it is read', async () => {
  const router = (stack) => Object.assign(() => {}, { _router: { stack } });
  const hostile = (thrown) =>
    Object.defineProperty(() => {}, '_router', {
      get() {
        throw thrown;
      },
    });
  const endless = [];
  endless.push(endless);
  for (const odd of [
    hostile(undefined),
    hostile('no'),
    hostile(Object.assign(new Error(), { message: undefined })),
    new Proxy(() => {}, {
      get() {
        throw new Error('no');
      },
    }),
    router([null]),
    router([{ route: { path: endless, methods: { get: true } } }]),
  ]) {
    const { it, lines } = sdk('http://127.0.0.1:9');
    const result = await it.connect(odd);
    assert.deepEqual([result.ok, result.retries], [false, false]);
    assert.equal(lines.length, 1);
  }
});

test('never repeats a wrong address, which can be the key', async () => {
  for (const url of [KEY, `http://${KEY}.example`, `https://me:${KEY}@flowcore.example`]) {
    const { it, lines } = sdk(url);
    const { reason } = await it.connect(app);
    assert.ok(!`${reason}${lines}`.toLowerCase().includes(KEY.toLowerCase()), reason);
  }
});
