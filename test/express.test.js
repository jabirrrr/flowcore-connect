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
  });
}

test('knows what is no Express app', () => {
  for (const other of [undefined, null, {}, [], 'app', () => {}, { stack: [] }]) {
    assert.equal(isExpressApp(other), false);
    assert.throws(() => findRoutes(other), /not an Express app/);
  }
});
