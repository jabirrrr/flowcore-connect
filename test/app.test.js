import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { flowcore, KEY, waitUntil } from './support.js';

// A small real app in a folder of its own, set up with the command and started like any other.
const root = join(import.meta.dirname, '..');
const CLI = join(root, 'dist/cli.js');
const ESM = `// The server of a small shop.
import express from 'express';

const app = express();
app.get('/products/:id', (request, response) => response.end('a product'));
const server = app.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port));
// Added while the server begins to listen.
app.post('/orders', (request, response) => response.end());
`;
const CJS = ESM.replace("import express from 'express';", "const express = require('express');").replace(
  '// The',
  "#!/usr/bin/env node\n'use strict';\n// The",
);
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('FLOWCORE_')),
);

function shop(context, { version = 'express4', type = 'module', source = ESM, git = true, files = {} } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'flowcore-connect-'));
  const running = [];
  context.after(async () => {
    // Windows deletes no folder in which a program still runs.
    for (const child of running) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill();
      await once(child, 'exit');
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  /** Not spawnSync: it would hold up the stand-in for FlowCore, which lives in this process. */
  const run = (args, env = {}) => {
    const child = spawn(process.execPath, args, { cwd: folder, env: { ...clean, ...env } });
    running.push(child);
    const app = { child, output: '', port: undefined };
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (data) => {
        app.output += data;
        app.port ??= /port (\d+)/.exec(app.output)?.[1];
      });
    }
    return app;
  };
  mkdirSync(join(folder, 'node_modules'));
  symlinkSync(join(root, 'node_modules', version), join(folder, 'node_modules/express'), 'junction');
  symlinkSync(root, join(folder, 'node_modules/flowcore-connect'), 'junction');
  const all = {
    'package.json': JSON.stringify({
      name: 'shop',
      type,
      scripts: { start: 'node server.js' },
      dependencies: { express: '*', 'flowcore-connect': '*' },
    }),
    'server.js': source,
    ...files,
  };
  for (const [name, content] of Object.entries(all)) writeFileSync(join(folder, name), content);
  if (git) spawnSync('git', ['init', '-q'], { cwd: folder });
  const read = (name) => readFileSync(join(folder, name), 'utf8');
  const init = async (args, input = `${KEY}\n`) => {
    const app = run([CLI, 'init', ...args]);
    app.child.stdin.end(input);
    const [status] = await once(app.child, 'close');
    assert.ok(!app.output.includes(KEY), 'the key was printed');
    return { status, output: app.output };
  };
  const start = (env) => run(['server.js'], env);
  return { folder, read, init, start };
}

describe('the setup command', () => {
  for (const version of ['express4', 'express5']) {
    for (const [type, source, line] of [
      ['module', ESM, "import 'flowcore-connect/auto';"],
      ['commonjs', CJS, "require('flowcore-connect/auto');"],
    ]) {
      test(`connects an app with ${version} and ${type}, and the app works as before`, async (context) => {
        const server = await flowcore(context);
        const it = shop(context, { version, type, source });
        const { status, output } = await it.init(['--url', server.url, '--yes']);
        assert.equal(status, 0, output);
        assert.equal(it.read('.env'), `FLOWCORE_URL=${server.url}\nFLOWCORE_API_KEY=${KEY}\n`);
        assert.equal(it.read('.gitignore'), '.env\n');
        const lines = it.read('server.js').split('\n');
        assert.equal(lines.filter((one) => one === line).length, 1);
        assert.equal(lines.filter((one) => one !== line).join('\n'), source);

        const app = it.start();
        await waitUntil(
          () => app.output.includes('Connected as'),
          () => `the connection: ${app.output}`,
        );
        const [{ body }] = server.requests.filter(({ method }) => method === 'POST');
        assert.deepEqual(body.manifest.routes, [
          { method: 'GET', path: '/products/:id' },
          { method: 'POST', path: '/orders' },
        ]);
        assert.equal(body.manifest.name, 'shop');
        assert.match(body.manifest.framework.version, version === 'express4' ? /^4\./ : /^5\./);
        assert.ok(!app.output.includes(KEY));
        assert.equal(await (await fetch(`http://127.0.0.1:${app.port}/products/1`)).text(), 'a product');
      });
    }
  }

  test('changes nothing the second time, and keeps the rest of .env', async (context) => {
    const server = await flowcore(context);
    const it = shop(context, { files: { '.env': 'DATABASE_URL=postgres://x\nFLOWCORE_API_KEY=\n# end' } });
    const first = await it.init(['--url', server.url, '--environment', 'staging', '--yes']);
    assert.equal(first.status, 0, first.output);
    const [env, source] = [it.read('.env'), it.read('server.js')];
    assert.equal(
      env,
      `DATABASE_URL=postgres://x\nFLOWCORE_API_KEY=${KEY}\n# end\nFLOWCORE_URL=${server.url}\nFLOWCORE_ENVIRONMENT=staging\n`,
    );
    const { status, output } = await it.init([], '');
    assert.equal(status, 0);
    assert.match(output, /set up already/);
    assert.match(output, new RegExp(`already there, ${KEY.slice(0, 10)}…`));
    assert.deepEqual([it.read('.env'), it.read('server.js')], [env, source]);
  });

  test('takes a new key only when asked to', async (context) => {
    const old = `fcapp_${'o'.repeat(43)}`;
    const it = shop(context, { files: { '.env': `FLOWCORE_API_KEY=${old}\nA=1\n` } });
    const args = ['--url', 'http://127.0.0.1:9', '--yes'];
    assert.equal((await it.init(args)).status, 0);
    assert.match(it.read('.env'), new RegExp(`^FLOWCORE_API_KEY=${old}\nA=1\n`));
    assert.equal((await it.init([...args, '--new-key'])).status, 0);
    assert.match(it.read('.env'), new RegExp(`^FLOWCORE_API_KEY=${KEY}\nA=1\n`));
    assert.ok(!it.read('.env').includes(old));
  });

  for (const [name, shopOptions, args, input, reason] of [
    ['without a yes', {}, ['--url', 'http://127.0.0.1:9'], undefined, /Nothing was changed/],
    [
      'with something that is no app key',
      {},
      ['--url', 'http://127.0.0.1:9', '--yes'],
      'fc_x\n',
      /not an app key/,
    ],
    [
      'with an address that isn’t encrypted',
      {},
      ['--url', 'http://flowcore.example', '--yes'],
      undefined,
      /https/,
    ],
    ['without an address', {}, ['--yes'], undefined, /--url/],
    [
      'in an app without Express',
      { files: { 'package.json': '{"name":"other"}' } },
      ['--url', 'http://127.0.0.1:9', '--yes'],
      undefined,
      /only read Express/,
    ],
    [
      'when the start file is missing',
      { files: { 'package.json': '{"dependencies":{"express":"*"}}' } },
      ['--url', 'http://127.0.0.1:9', '--yes', '--entry', 'src/none.js'],
      undefined,
      /doesn't exist/,
    ],
  ]) {
    test(`writes nothing ${name}`, async (context) => {
      const it = shop(context, shopOptions);
      const { status, output } = await it.init(args, input);
      assert.equal(status, 1);
      assert.match(output, reason);
      assert.equal(it.read('server.js'), ESM);
      assert.throws(() => it.read('.env'));
    });
  }

  test('puts no key into a file that Git keeps', async (context) => {
    const it = shop(context, { files: { '.env': 'A=1\n' } });
    spawnSync('git', ['add', '-f', '.env'], { cwd: it.folder });
    const { status, output } = await it.init(['--url', 'http://127.0.0.1:9', '--yes']);
    assert.equal(status, 1);
    assert.match(output, /git rm --cached/);
    assert.equal(it.read('.env'), 'A=1\n');
  });
});

describe('without FlowCore', () => {
  const works = async (app) => {
    await waitUntil(
      () => app.port && app.output.includes('[flowcore]'),
      () => `the app: ${app.output}`,
    );
    assert.equal(await (await fetch(`http://127.0.0.1:${app.port}/products/1`)).text(), 'a product');
  };
  const source = `import 'flowcore-connect/auto';\n${ESM}`;

  test('the app works when FlowCore is away', async (context) => {
    const app = shop(context, { source }).start({
      FLOWCORE_URL: 'http://127.0.0.1:9',
      FLOWCORE_API_KEY: KEY,
    });
    await works(app);
    assert.match(app.output, /Not connected yet/);
  });
  test('the app works without a key', async (context) => {
    const app = shop(context, { source }).start();
    await works(app);
    assert.match(app.output, /FLOWCORE_API_KEY is not set/);
  });
  test('the app ends when its work is done, also while a new try is planned', async (context) => {
    const it = shop(context, { source: `${source}\nsetTimeout(() => server.close(), 500);\n` });
    const app = it.start({ FLOWCORE_URL: 'http://127.0.0.1:9', FLOWCORE_API_KEY: KEY });
    const [status] = await once(app.child, 'close');
    assert.equal(status, 0, app.output);
    assert.match(app.output, /Not connected yet/);
  });
  test('shows what it would send, and sends nothing', async (context) => {
    const server = await flowcore(context);
    const app = shop(context, { source }).start({
      FLOWCORE_URL: server.url,
      FLOWCORE_API_KEY: KEY,
      FLOWCORE_PREVIEW: '1',
    });
    await waitUntil(
      () => app.output.includes('"unreadableRoutes": 0'),
      () => `the preview: ${app.output}`,
    );
    assert.match(app.output, /"path": "\/products\/:id"/);
    assert.ok(!app.output.includes(KEY));
    assert.equal(server.requests.length, 0);
  });
});

test('the package holds only what it needs', (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'flowcore-pack-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const file of ['package.json', 'dist', 'README.md', 'LICENSE', 'SECURITY.md', 'CHANGELOG.md']) {
    cpSync(join(root, file), join(folder, file), { recursive: true });
  }
  const { stdout } = spawnSync('npm pack --dry-run --json --ignore-scripts', {
    cwd: folder,
    shell: true,
    encoding: 'utf8',
  });
  const [{ files }] = Object.values(JSON.parse(stdout)).flat();
  const names = files.map(({ path }) => path);
  assert.ok(names.includes('dist/auto.js') && names.includes('README.md') && names.includes('LICENSE'));
  assert.deepEqual(
    names.filter(
      (name) => !/^(dist\/[\w.]+|README\.md|LICENSE|SECURITY\.md|CHANGELOG\.md|package\.json)$/.test(name),
    ),
    [],
  );
});
