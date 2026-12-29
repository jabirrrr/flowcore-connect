import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { findRoutes, isExpressApp } from '../dist/express.js';

const require = createRequire(import.meta.url);
const end = (request, response) => response.end();
const written = ({ routes }) => routes.map(({ method, path }) => `${method} ${path}`);

for (const version of ['express4', 'express5']) {
  const express = require(version);
  describe(version, () => {
    test('reads routes in the app and in routers, however deep', () => {
      const app = express();
      const [api, notes] = [express.Router(), express.Router({ mergeParams: true })];
      app.use(express.json());
      app.get('/', end);
      app.use('/api', end); // not a router, so it has no routes
      app.use('/api', api);
      api.route('/clients/:id').get(end).put(end);
      api.use('/clients/:clientId/notes', notes);
      notes.get('/', end);
      notes.delete('/:id', end);
      app.use(notes);
      assert.deepEqual(written(findRoutes(app)), [
        'GET /',
        'GET /api/clients/:id',
        'PUT /api/clients/:id',
        'GET /api/clients/:clientId/notes',
        'DELETE /api/clients/:clientId/notes/:id',
        'DELETE /:id',
      ]);
      assert.equal(findRoutes(app).unreadableRoutes, 0);
    });

    test('reads lists of addresses, and all methods together', () => {
      const app = express();
      const router = express.Router();
      app.post(['/a', '/b'], end);
      app.all('/all', end);
      router.all('/x', end);
      app.use(['/one', '/v1.0/:t-w'], router);
      assert.deepEqual(written(findRoutes(app)), [
        'POST /a',
        'POST /b',
        'ALL /all',
        'ALL /one/x',
        'ALL /v1.0/:t-w/x',
      ]);
    });

    test('counts what is a pattern in code, instead of guessing it', () => {
      const app = express();
      const router = express.Router();
      router.get('/x', end);
      app.get(/^\/re/, end);
      app.use(/^\/rx/, router);
      app.use('/sub', express());
      app.get(`/${'a'.repeat(300)}`, end);
      assert.deepEqual(findRoutes(app), { routes: [], unreadableRoutes: 4 });
    });

    test('counts an odd address, and sends the others', () => {
      const app = express();
      app.get('/before', end);
      app.get('/pay\nConnected', end);
      app.get('/\u202egnp.exe', end);
      app.get(['/list', '/li\u200bst'], end);
      const router = express.Router();
      router.get('/in', end);
      app.use('/zero\u200bwidth', router);
      app.get(version === 'express4' ? '/{{ token }}' : '/files{/:name}', end);
      assert.deepEqual(written(findRoutes(app)), [
        'GET /before',
        'GET /list',
        ...(version === 'express4' ? [] : ['GET /files{/:name}']),
      ]);
      assert.equal(findRoutes(app).unreadableRoutes, version === 'express4' ? 5 : 4);
    });

    test('hides secrets in addresses, also in the one of a router', () => {
      const app = express();
      const router = express.Router();
      router.post('/in', end);
      app.use(`/hooks/${'aB3dE6gH9jK2mN5pQ8s'}`, router);
      app.post('/hooks/9f86d081884c7d659a2feaa0c55ad015', end);
      assert.deepEqual(written(findRoutes(app)), ['POST /hooks/[hidden]/in', 'POST /hooks/[hidden]']);
    });

    test('never calls anything, and changes nothing', async () => {
      const app = express();
      let calls = 0;
      app.use(() => calls++);
      app.get('/', () => calls++);
      const before = JSON.stringify(Object.keys(app));
      findRoutes(app);
      assert.equal(calls, 0);
      assert.equal(JSON.stringify(Object.keys(app)), before);
    });

    test('reads an app without routes, a router alone, and a router inside itself', () => {
      assert.deepEqual(findRoutes(express()), { routes: [], unreadableRoutes: 0 });
      const router = express.Router();
      router.get('/a', end);
      router.use('/again', router);
      assert.deepEqual(written(findRoutes(router)), ['GET /a']);
    });

    test('sends 1,000 routes at most and counts the others', () => {
      const app = express();
      for (let i = 0; i < 1_005; i++) app.get(`/r${i}`, end);
      const found = findRoutes(app);
      assert.equal(found.routes.length, 1_000);
      assert.equal(found.unreadableRoutes, 5);
    });

    test('sends 100 KB at most and counts the others', () => {
      const app = express();
      for (let i = 0; i < 900; i++) app.get(`/${i}/${'注'.repeat(200)}`, end);
      const found = findRoutes(app);
      const name = '注'.repeat(100);
      const size = Buffer.byteLength(JSON.stringify({ name, node: '26.15.1', framework: name, ...found }));
      assert.ok(size < 100 * 1024 && size > 95 * 1024, `${size} bytes`);
      assert.equal(found.routes.length + found.unreadableRoutes, 900);
    });

    test('gives up when there are too many addresses, so that the app starts at once', () => {
      // Two ways into each router: 2 ** 40 addresses.
      const app = express();
      let inner = express.Router();
      inner.get('/x', end);
      for (let i = 0; i < 40; i++) {
        const outer = express.Router();
        outer.use('/a', inner);
        outer.use('/b', inner);
        inner = outer;
      }
      app.get('/first', end);
      app.use(inner);
      // Each address of one list, checked against the pattern of all of them.
      const list = Array.from({ length: 20_000 }, (_, i) => `/m${i}`);
      app.use(list, express.Router().get('/x', end));
      const many = Array.from({ length: 28 }, (_, i) => `:p${i}([a-z\\/]*)`).join('/');
      if (version === 'express4') app.use(`/${many}/:last([a-w]+)`, express.Router().get('/x', end));
      app.get('/last', end);

      const begin = performance.now();
      const found = findRoutes(app);
      // It takes about 20 ms. Without a limit, it would take years.
      assert.ok(performance.now() - begin < 1_000);
      assert.deepEqual(found.routes[0], { method: 'GET', path: '/first' });
      assert.ok(found.routes.length <= 1_000);
      assert.ok(found.unreadableRoutes > 0);
    });
  });
}

test('an address list or a pattern that takes long to check is counted', () => {
  const express = require('express4');
  const inside = (address) => {
    const app = express();
    app.use(address, express.Router().get('/x', end));
    return findRoutes(app);
  };
  const parameters = (count) => `/${Array.from({ length: count }, (_, i) => `:p${i}([a-z\\/]*)`).join('/')}`;
  assert.equal(inside(parameters(20)).unreadableRoutes, 0);
  assert.deepEqual(inside(parameters(21)), { routes: [], unreadableRoutes: 1 });
  const list = (count) => Array.from({ length: count }, (_, i) => `/m${i}`);
  assert.equal(inside(list(1_000)).routes.length, 1_000);
  assert.deepEqual(inside(list(1_001)), { routes: [], unreadableRoutes: 1 });
});

test('knows what is no Express app', () => {
  for (const other of [undefined, null, {}, [], 'app', () => {}, { stack: [] }]) {
    assert.equal(isExpressApp(other), false);
    assert.throws(() => findRoutes(other), /not an Express app/);
  }
  const hostile = Object.defineProperty(() => {}, '_router', {
    get() {
      throw undefined;
    },
  });
  assert.equal(isExpressApp(hostile), false);
});
