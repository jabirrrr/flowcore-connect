import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { findRoutes } from '../dist/express.js';
import { readFolder } from '../dist/read/disk.js';
import { BACKEND_LIMITS, findApps, inFolder, isWanted, readBackend } from '../dist/read/index.js';

const samples = join(import.meta.dirname, '../samples');
const folders = readdirSync(samples);
const names = (list) => list && [...list].sort();
const fields = (list) => list && Object.fromEntries(list.map(({ name, ...about }) => [name, about]));

/**
 * What the reader can't tell in these samples. The expectations were written by somebody who had never seen
 * the reader, so each difference stays visible here.
 */
const UNKNOWN = new Set([
  'clinic-typescript GET /api/v1/patients/:id reads',
  'clinic-typescript GET /api/v1/appointments reads',
  'courses-factory GET /api/v1/schools/:schoolId/courses/:courseId does',
  'parcels-one-file GET /couriers reads',
  'parcels-one-file GET /zones reads',
  'shop-commonjs GET /api/products query',
  'shop-commonjs GET /api/orders query',
  'support-desk-mixed GET /api/tickets/:id reads',
]);

describe('reads five backends that are written in different ways', () => {
  for (const folder of folders) {
    test(folder, () => {
      const want = JSON.parse(readFileSync(join(samples, folder, 'expected.json'), 'utf8'));
      const got = readBackend(readFolder(join(samples, folder)).files);
      const key = ({ method, path }) => `${method} ${path}`;
      assert.deepEqual(names(got.routes.map(key)), names(want.routes.map(key)));
      assert.equal(got.unreadableRoutes, want.unreadableRoutes);
      for (const route of want.routes) {
        const found = got.routes.find((one) => key(one) === key(route));
        const same = {
          does: [found.does, route.does],
          body: [fields(found.body), fields(route.body)],
          query: [fields(found.query), fields(route.query)],
          ...Object.fromEntries(
            ['gives', 'errors', 'reads', 'writes', 'services'].map((part) => [
              part,
              [names(found[part]), names(route[part])],
            ]),
          ),
        };
        for (const [part, [is, should]] of Object.entries(same)) {
          const name = `${folder} ${key(route)} ${part}`;
          if (UNKNOWN.has(name)) assert.notDeepEqual(is, should, `${name} is known now`);
          else assert.deepEqual(is, should, name);
        }
      }
      const byName = (list) => Object.fromEntries(list.map(({ name, ...about }) => [name, about]));
      assert.deepEqual(byName(got.errors), byName(want.errors));
      const columns = (list) => Object.fromEntries(list.map((one) => [one.name, names(one.columns)]));
      assert.deepEqual(columns(got.tables), columns(want.tables));
      const states = (list) =>
        Object.fromEntries(list.map(({ table, column, values }) => [`${table}.${column}`, names(values)]));
      assert.deepEqual(states(got.states), states(want.states));
      assert.deepEqual(names(got.services), names(want.services));
      assert.deepEqual(got.jobs, want.jobs);
    });
  }
});

test('says about the shop exactly what FlowCore tests against', () => {
  const { message } = JSON.parse(readFileSync(join(import.meta.dirname, 'backend.samples.json'), 'utf8'));
  assert.deepEqual(readBackend(readFolder(join(samples, 'shop-commonjs')).files), message.backend);
});

const read = (code, more = {}) =>
  readBackend(
    Object.entries({
      'package.json': '{"name":"app","dependencies":{"express":"^5.3.0"}}',
      'server.js': `import express from 'express';\nconst app = express();\n${code}`,
      ...more,
    }).map(([path, text]) => ({ path, text })),
  );

test('finds the same routes as in the running app', async () => {
  // Written so that Express can run it as it is, without a database.
  const code = `
const items = express.Router();
items.route('/').get((q, r) => r.json([])).post((q, r) => r.end());
for (const name of ['a', 'b']) items.get('/by-' + name, (q, r) => r.end());
const all = express.Router({ mergeParams: true });
all.use(['/items', '/things'], items);
all.all('/any', (q, r) => r.end());
app.use('/api', (q, r, next) => next(), all);
app.get(['/x', '/y/:id'], (q, r) => r.end());
app.get(/^\\/pattern/, (q, r) => r.end());`;
  const url = pathToFileURL(join(import.meta.dirname, '../node_modules/express5/index.js')).href;
  const { default: express } = await import(url);
  const app = new Function('express', `const app = express();${code}\nreturn app;`)(express);
  const lines = ({ routes }) => names(routes.map(({ method, path }) => `${method} ${path}`));
  const [running, written] = [findRoutes(app), read(code)];
  assert.equal(running.routes.length, 11);
  assert.deepEqual(lines(written), lines(running));
  assert.equal(written.unreadableRoutes, running.unreadableRoutes);
});

test('says what it can’t tell, instead of guessing', () => {
  const { routes } = read(`
app.post('/a', (q, r) => { save(q.body); r.json(result); });
app.post('/b', (q, r) => { q.body.toString(); r.end(); });
app.post('/c', (q, r) => r.sendStatus(204));
app.post('/d', external.handler);`);
  assert.deepEqual(
    routes.map(({ body, gives }) => [body, gives]),
    [
      [null, null],
      [null, null],
      [[], []],
      [null, null],
    ],
  );
});

test('leaves out what looks like a secret, and what FlowCore would refuse', () => {
  const secret = ['sk', '_live_', 'aB3dE6gH9jK2mN5p'].join('');
  const { routes, errors, name } = read(
    `app.post('/hooks/${secret}', (q, r) => {
  const { ${secret}, amount } = q.body;
  if (!amount) return r.status(400).json({ error: 'NO_AMOUNT', message: 'Ask owner@example.com for {{ it }}' });
  if (amount > 9) return r.status(400).json({ error: 'TOO_MUCH', message: 'Less,\\nplease' });
  r.json({ ok: true });
});
app.get('/{{ odd }}', (q, r) => r.end());`,
    { 'package.json': `{"name":"{{ app }}","dependencies":{"express":"5"}}` },
  );
  assert.deepEqual(
    routes.map(({ path, body }) => [path, body.map((field) => field.name)]),
    [['/hooks/[hidden]', ['amount']]],
  );
  assert.deepEqual(
    errors.map(({ message }) => message),
    [null, 'Less, please'],
  );
  assert.equal(name, null);
});

test('sends names, never a value that happens to stand next to them', () => {
  const { jobs, services, errors } = read(
    `app.get('/a', async (q, r) => {
  await fetch('https://svc.deploy:Pa55phrase@api.partner.example/v1');
  r.status(500).json({ code: 'OOPS_ONE', headers: { authorization: 'some plain words' }, note: 'more words' });
});
app.get('/b', (q, r) => r.status(404).json({ code: 'NOT_THERE', error: 'It is gone' }));`,
    {
      'vercel.json': JSON.stringify({
        crons: [{ path: '/api/cron?secret=winter-garden-2024', schedule: '0 5 * * *' }],
      }),
    },
  );
  assert.deepEqual(jobs, [{ schedule: '0 5 * * *', path: '/api/cron' }]);
  assert.deepEqual(services, ['api.partner.example']);
  assert.deepEqual(
    errors.map(({ name, message }) => [name, message]),
    [
      ['OOPS_ONE', null],
      ['NOT_THERE', 'It is gone'],
    ],
  );
});

test('names a server only when nothing of a name and password can be in it', () => {
  const servers = (address) => read(`app.get('/a', (q, r) => fetch(${address}));`).services;
  for (const [address, expected] of [
    ["'https://svc.deploy:Pa55@phrase@api.example.com/v1'", ['api.example.com']],
    ["'https://api.example.com?mail=me@other.example'", ['api.example.com']],
    ["'https://API.example.com:8443'", ['api.example.com']],
    ["'See https://api.example.com.'", ['api.example.com']],
    ['`https://api.example.com${path}`', ['api.example.com']],
    ['`https://svc.deploy:${password}@api.example.com`', []],
    ['`https://svc.deploy:Pa55${password}@api.example.com`', []],
    ['`https://svc.deploy:12${password}@api.example.com`', []],
    ["'https://svc.deploy:' + password + '@api.example.com'", []],
    ["'https://svc.deploy:pa/ss@api.example.com'", []],
    // A real server, but nothing tells it from the name above.
    ['`https://api.example.com:${port}/v1`', []],
  ])
    assert.deepEqual(servers(address), expected, address);
});

test('doesn’t take a password that stands among the errors for a message', () => {
  const real = [
    'AUTH_FAILED',
    'INVALID_TOKEN',
    'TOKEN_EXPIRED',
    'WRONG_PASSWORD',
    'AUTH_WRONG_PIN',
    'NO_API_KEY',
    'API_KEY_MISSING',
    'PASSWORD_TOO_SHORT',
    'PASSWORD_NEW_REQUIRED',
    'same_password',
  ];
  const settings = ['DB_PASSWORD', 'SMTP_PASS', 'SECRET', 'API_KEY_2', 'JWT_SECRET_PROD', 'refresh_token'];
  const { errors } = read(
    `const ERRORS = { ${[...real, ...settings].map((name) => `${name}: 'three plain words'`).join(', ')} };
app.get('/a', (q, r) => { ${real.map((name) => `if (q.x) throw new Error(ERRORS.${name}, '${name}');`).join(' ')} });`,
  );
  assert.deepEqual(
    Object.fromEntries(errors.map(({ name, message }) => [name, message])),
    Object.fromEntries([
      ...real.map((name) => [name, 'three plain words']),
      ...settings.map((name) => [name, null]),
    ]),
  );
});

test('never cuts an emoji in half', () => {
  const { errors } = read(
    `app.get('/a', (q, r) => r.status(400).json({ error: 'TOO_LONG', message: 'a ${'🙂'.repeat(200)}' }));
app.get('/b', (q, r) => r.status(400).json({ error: 'ALSO_LONG', message: 'an ${'🙂'.repeat(200)}' }));`,
  );
  assert.equal(errors.length, 2);
  for (const { message } of errors) assert.ok(message.isWellFormed() && message.endsWith('🙂…'), message);
});

test('takes a name that every object has for an ordinary name', () => {
  const { routes, framework } = read(
    `import z from 'zod'; import c from 'constructor';
const body = z.object({ a: z.toString(), b: z.string() });
app.post('/a', (q, r) => { const { a } = body.parse(q.body); c(a); r.json({ ok: true }); });`,
    { 'package.json': '{"dependencies":{"express":{"toString":1,"valueOf":1}}}' },
  );
  assert.deepEqual(
    routes[0].body.map(({ name, type }) => [name, type]),
    [
      ['a', null],
      ['b', 'string'],
    ],
  );
  assert.deepEqual(framework, { name: 'express', version: null });
});

test('reads tables as they are written in different places', () => {
  const { tables, states } = read('', {
    'a.sql': `/* CREATE TABLE no (id int); */ CREATE TABLE orders ( -- CREATE TABLE neither (id int);
  id int, note text DEFAULT 'https://example.com/*',
  status text CHECK (status IN ('new', 'on hold (paid)', 'can''t')), size int CHECK (size IN (1, 2)));
CREATE TABLE "public"."visits" (id int,
  kind text, CONSTRAINT k CHECK (((kind)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[]))));
DO $$ BEGIN CREATE TYPE mood AS ENUM ( 'very good', 'bad' ); END $$;
ALTER TABLE visits ADD COLUMN mood mood;
CREATE TABLE after_it (id int);`,
    'schema.prisma': `enum Role {\n  ADMIN // all\n  STAFF\n}\n
model User {
  id    Int    @id
  extra Json   @default("{}")
  role  Role
  posts Post[]
  @@index([id])
}
model Post {\n  id Int @id\n  by User\n}`,
  });
  assert.deepEqual(Object.fromEntries(tables.map(({ name, columns }) => [name, columns])), {
    orders: ['id', 'note', 'status', 'size'],
    visits: ['id', 'kind', 'mood'],
    after_it: ['id'],
    User: ['id', 'extra', 'role'],
    Post: ['id'],
  });
  assert.deepEqual(Object.fromEntries(states.map((one) => [`${one.table}.${one.column}`, one.values])), {
    'orders.status': ['new', 'on hold (paid)', "can't"],
    'visits.kind': ['a', 'b'],
    'visits.mood': ['very good', 'bad'],
    'User.role': ['ADMIN', 'STAFF'],
  });
});

test('counts an address that it can’t tell, instead of leaving out its beginning', () => {
  const { routes, unreadableRoutes } = read(
    `const inner = express.Router(); inner.get('/a', x);
app.use(\`/\${version}\`, inner); app.use('/${'long'.repeat(100)}', inner); app.get('/b', x);`,
  );
  assert.deepEqual(
    routes.map(({ path }) => path),
    ['/b'],
  );
  assert.equal(unreadableRoutes, 2);
});

describe('stays quick and small with code that was written to be slow', () => {
  const fill = (text) => text.repeat(Math.floor(200_000 / text.length));
  const doubled = (line) => Array.from({ length: 40 }, (_, index) => line(index + 1, index)).join('\n');
  const hostile = {
    'brackets in SQL that never close': ['a.sql', fill('CREATE TABLE a(')],
    'tables inside tables': ['a.sql', 'CREATE TABLE a('.repeat(13_000) + ')'.repeat(13_000)],
    'lists of words that never close': ['a.sql', fill('CREATE TYPE a AS ENUM (')],
    'checks that never close': ['a.sql', `ALTER TABLE a ${fill('check(b=any(array[')}`],
    'quotes in a list': ['a.sql', `CREATE TABLE a (b text check (b in (${"'".repeat(200_001)}`],
    'comments that never close': ['a.sql', fill('/*')],
    'spaces in SQL': ['a.sql', `CREATE TABLE a (b text check${' '.repeat(200_000)}`],
    'empty lines in a Prisma schema': ['a.prisma', '\n'.repeat(200_000)],
    'models that never close': ['a.prisma', fill('model a{\n')],
    'an address made of itself': [
      'b.js',
      `const s0 = '${'a'.repeat(200)}';\n${doubled((next, last) => `const s${next} = \`${`\${s${last}}`.repeat(50)}\`;`)}
app.get(s2, x); app.get(s7, x); app.get(s40, x);`,
    ],
    'a server with a name in front that never ends': [
      'b.js',
      `app.get('/a', (q, r) => fetch('https://${`${'a'.repeat(63)}.`.repeat(20)}com~${'x'.repeat(400_000)}@'));`,
      20,
    ],
    'tables that are renamed all the time': [
      'a.sql',
      Array.from({ length: 11_000 }, (_, index) => `CREATE TABLE t${index}(a text check(a in('b')));`).join(
        '',
      ) + 'ALTER TABLE t0 RENAME TO b;ALTER TABLE b RENAME TO t0;'.repeat(25_000),
    ],
    'routers inside routers': [
      'b.js',
      `const r0 = express.Router(); r0.get('/end', x);\n${doubled(
        (next, last) =>
          `const r${next} = express.Router(); r${next}.use('/a', r${last}); r${next}.use('/b', r${last});`,
      )}\napp.use('/x', r40);`,
    ],
  };
  for (const [name, [path, text, files = 1]] of Object.entries(hostile))
    test(name, () => {
      const start = path.endsWith('.js') ? `import express from 'express';\nconst app = express();\n` : '';
      const code = Object.fromEntries(
        Array.from({ length: files }, (_, index) => [`${index}${path}`, start + text]),
      );
      const before = performance.now();
      const { routes } = read(`app.get('/ok', x);`, code);
      const took = performance.now() - before;
      assert.ok(routes.some((route) => route.path === '/ok'));
      // Before this was fixed, each of them took from ten seconds to forever. The slowest one needs up to
      // 1.7 seconds here, and 2.4 on a busy computer of GitHub Actions.
      assert.ok(took < 5_000, `took ${Math.round(took)} ms`);
    });
});

test('stays within the limits, however large the backend is', () => {
  const count = 1_500;
  const text = 'word '.repeat(80);
  const { routes, unreadableRoutes, errors, ...rest } = read(
    Array.from(
      { length: count },
      (_, index) =>
        `app.get('/route-${index}/${'long-'.repeat(20)}', (q, r) => r.status(400).json({ error: 'ERROR_${index}', message: '${text}' }));`,
    ).join('\n'),
  );
  const all = { routes, unreadableRoutes, errors, ...rest };
  assert.ok(Buffer.byteLength(JSON.stringify(all)) <= BACKEND_LIMITS.bytes);
  assert.ok(routes.length > 500 && routes.length <= BACKEND_LIMITS.routes);
  assert.equal(unreadableRoutes, Math.min(count - routes.length, BACKEND_LIMITS.routes));
  assert.ok(errors.every(({ message }) => message.length <= BACKEND_LIMITS.messageLength));
});

test('never fails, whatever is in the files', () => {
  assert.equal(readBackend([]).framework, null);
  for (const text of ['null', '[]', '{', '{"dependencies":null}', '{"name":{}}'])
    assert.equal(read('', { 'package.json': text, 'vercel.json': text, 'tsconfig.json': text }).name, null);
  const odd = JSON.stringify({ dependencies: { express: `5.0.${'1'.repeat(500)}` } });
  assert.deepEqual(read(`app.get('/a', b);`, { 'package.json': odd }).framework, {
    name: 'express',
    version: null,
  });
  read(`import a from './server.js'; const b = b; const c = d, d = c; app.use(app, b, c); app.get(b, c);`);
  read(`app.get('/deep', ${'('.repeat(3_000)}1${')'.repeat(3_000)});`);
  read(
    `const f = () => f(); const g = { ...g }; app.get('/' + g.x + f(), f, g.y); class A extends A {}; new A();`,
  );
  // The samples, with a part missing in many places.
  let step = 7;
  for (const folder of folders) {
    const { files } = readFolder(join(samples, folder));
    for (let round = 0; round < 25; round++) {
      step = (step * 48_271) % 2_147_483_647;
      const broken = files.map(({ path, text }, index) => {
        const from = (step >> (index % 8)) % (text.length + 1);
        return { path, text: text.slice(0, from) + text.slice(from + (step % 40)) };
      });
      assert.ok(Array.isArray(readBackend(broken).routes));
    }
  }
});

test('reads only what belongs to a backend', () => {
  for (const path of [
    'package.json',
    'apps/api/tsconfig.json',
    'src/server.ts',
    'lib/a.cjs',
    'db/001.sql',
    'prisma/schema.prisma',
    'api/index.js',
  ])
    assert.ok(isWanted(path), path);
  for (const path of [
    '.env',
    '.env.js',
    'config/.secrets.js',
    '.git/config.js',
    'node_modules/express/index.js',
    'client/src/main.js',
    'src/server.test.ts',
    'tests/a.js',
    'dist/server.js',
    'src/types.d.ts',
    'public/jquery.min.js',
    'src/App.tsx',
    'keys.json',
    'README.md',
  ])
    assert.ok(!isWanted(path), path);
});

test('finds the folder of the backend in a larger project', () => {
  const files = [
    { path: 'package.json', text: '{"workspaces":["apps/*"]}' },
    { path: 'apps/web/package.json', text: '{"dependencies":{"next":"16"}}' },
    { path: 'apps/api/package.json', text: '{"name":"api","dependencies":{"express":"5"}}' },
    { path: 'apps/api/index.js', text: "require('express')().get('/a', (q, r) => r.end())" },
  ];
  assert.deepEqual(findApps(files), ['apps/api']);
  const { name, routes } = readBackend(inFolder(files, 'apps/api'));
  assert.deepEqual([name, routes[0].path, routes[0].at], ['api', '/a', 'index.js:1']);
  assert.deepEqual(findApps([{ path: 'package.json', text: files[2].text }]), ['']);
});
