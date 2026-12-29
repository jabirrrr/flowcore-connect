import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { flowcore, KEY, waitUntil } from './support.js';

// A small real app in a folder of its own, set up with the command and started like any other.
const root = join(import.meta.dirname, '..');
const CLI = join(root, 'dist/cli.js');
const { version: VERSION } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const ADDRESS = `https://github.com/jabirrrr/flowcore-connect/releases/download/v${VERSION}/flowcore-connect-${VERSION}.tgz`;
/** What npx says about itself to the command, when it runs one in this folder. */
const startedBy = (npm, folder) => ({
  npm_config_user_agent: `${npm} node/v24.15.0 linux x64 workspaces/false`,
  npm_config_local_prefix: folder,
});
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
  // The npm that runs these tests says something about itself, and the command listens to that.
  Object.entries(process.env).filter(([name]) => !/^(FLOWCORE_|npm_)/i.test(name)),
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
  const run = (args, env = {}, inside = '') => {
    const child = spawn(process.execPath, args, { cwd: join(folder, inside), env: { ...clean, ...env } });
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
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  if (git) spawnSync('git', ['init', '-q'], { cwd: folder });
  const read = (name) => readFileSync(join(folder, name), 'utf8');
  const init = async (args, input = `${KEY}\n`, env = {}) => {
    const app = run([CLI, 'init', ...args], env);
    app.child.stdin.end(input);
    const [status] = await once(app.child, 'close');
    assert.ok(!app.output.includes(KEY), 'the key was printed');
    return { status, output: app.output };
  };
  const start = (env) => run(['server.js'], env);
  const tell = async (args = [], env = {}, inside = '') => {
    const app = run([CLI, 'read', ...args], env, inside);
    const [status] = await once(app.child, 'close');
    return { status, output: app.output };
  };
  return { folder, run, read, init, start, tell };
}

describe('the setup command', { concurrency: 4 }, () => {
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
        // The package is there already, so nothing is said about it.
        assert.match(
          output,
          /This changes:\n {2}\.gitignore {2}.+\n {2}\.env {2}.+\n {2}server\.js {2}.+\n\nRead 1 file/,
        );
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
        const [{ body }] = server.requests.filter(({ url }) => url.endsWith('/register'));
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
    ['with the key as the address', {}, ['--url', KEY, '--yes'], undefined, /not a web address/],
    [
      'when the start file belongs to a package',
      { files: { 'node_modules/tool/run.js': '' } },
      ['--url', 'http://127.0.0.1:9', '--yes', '--entry', 'node_modules/tool/run.js'],
      undefined,
      /isn't part of this app/,
    ],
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

  const URL_LINE = 'FLOWCORE_URL=http://127.0.0.1:9';
  const ARGS = ['--url', 'http://127.0.0.1:9', '--yes'];

  test('keeps .env out of Git also when Git can’t answer', async (context) => {
    const nothing = mkdtempSync(join(tmpdir(), 'flowcore-path-'));
    context.after(() => rmSync(nothing, { recursive: true, force: true }));
    const missing = { PATH: nothing };
    for (const [git, env, before, after] of [
      [false, {}, undefined, '.env\n'], // Not a repository yet.
      [true, { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }, undefined, '.env\n'], // Somebody else's repository.
      [true, missing, 'dist', 'dist\n.env\n'], // Git isn't installed for this program.
      [true, missing, '.env\r\ndist\r\n', '.env\r\ndist\r\n'],
      [true, missing, '.env\n!.env\n', '.env\n!.env\n.env\n'],
    ]) {
      const it = shop(context, { git, files: before ? { '.gitignore': before } : {} });
      const { status, output } = await it.init(ARGS, undefined, env);
      assert.equal(status, 0, output);
      assert.equal(it.read('.gitignore'), after);
      if (!git) spawnSync('git', ['init', '-q'], { cwd: it.folder });
      assert.equal(spawnSync('git', ['check-ignore', '-q', '.env'], { cwd: it.folder }).status, 0);
    }
  });

  test('says that .env can be in the repository when Git can’t answer', async (context) => {
    const nothing = mkdtempSync(join(tmpdir(), 'flowcore-path-'));
    context.after(() => rmSync(nothing, { recursive: true, force: true }));
    for (const [git, env, says] of [
      [true, { PATH: nothing }, true],
      [true, {}, false],
      [false, {}, false],
    ]) {
      const { output } = await shop(context, { git }).init(ARGS, undefined, env);
      assert.equal(output.includes('Git gave no answer'), says, output);
    }
  });

  test(
    'on Windows, others don’t get to read .env',
    { skip: process.platform !== 'win32' },
    async (context) => {
      const it = shop(context, { files: { '.env': 'A=1\n' } });
      const file = join(it.folder, '.env');
      const rights = () =>
        spawnSync('icacls', [file], { encoding: 'utf8' }).stdout.replace(/Successfully.*/, '');
      spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`]);
      const before = rights();
      assert.equal((await it.init(ARGS)).status, 0);
      assert.match(it.read('.env'), /FLOWCORE_API_KEY/);
      assert.equal(rights(), before);
    },
  );

  test('writes nothing when a file isn’t UTF-8, because that would damage it', async (context) => {
    const latin = Buffer.from('A=caf\u00e9\n', 'latin1');
    const wide = Buffer.from('A=1\n', 'utf16le');
    for (const [name, content] of [
      ['.env', latin],
      ['.env', Buffer.concat([Buffer.from([0xff, 0xfe]), wide])],
      ['.env', wide],
      ['.gitignore', latin],
      ['server.js', Buffer.concat([Buffer.from(ESM), Buffer.from('// f\u00fcr\n', 'latin1')])],
    ]) {
      const it = shop(context, { files: { [name]: content } });
      const before = readdirSync(it.folder);
      const { status, output } = await it.init(ARGS);
      assert.equal(status, 1);
      assert.match(output, new RegExp(`${name.replace('.', '\\.')} isn't saved as UTF-8`));
      assert.deepEqual(readFileSync(join(it.folder, name)), Buffer.from(content));
      assert.deepEqual(readdirSync(it.folder), before);
    }
  });

  test('finds the app’s own start file, not one of a tool or outside', async (context) => {
    const outside = mkdtempSync(join(tmpdir(), 'flowcore-outside-'));
    context.after(() => rmSync(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, 'server.js'), 'let a;\n');
    const manifest = (start) =>
      JSON.stringify({
        type: 'module',
        scripts: { start },
        dependencies: { express: '*', 'flowcore-connect': '*' },
      });
    const tool = 'node_modules/nodemon/bin/nodemon.js';
    for (const start of [
      `node ./${tool} boot.js`,
      `node ../${outside.split(/[\\/]/).at(-1)}/server.js boot.js`,
      'node linked/server.js boot.js',
    ]) {
      const it = shop(context, { files: { 'package.json': manifest(start), [tool]: '', 'boot.js': ESM } });
      symlinkSync(outside, join(it.folder, 'linked'), 'junction');
      const { status, output } = await it.init(ARGS);
      assert.equal(status, 0, output);
      assert.match(it.read('boot.js'), /flowcore-connect\/auto/);
      assert.deepEqual([it.read('server.js'), it.read(tool)], [ESM, '']);
      const named = await it.init([...ARGS, '--entry', 'linked/server.js']);
      assert.match(named.output, /isn't part of this app/);
    }
    assert.equal(readFileSync(join(outside, 'server.js'), 'utf8'), 'let a;\n');
  });

  test('puts its line between a comment and the code, not after a later comment', async (context) => {
    const source = `/* one */ let a;\n/* two */\n${ESM}`;
    const it = shop(context, { source });
    assert.equal((await it.init(ARGS)).status, 0);
    assert.equal(it.read('server.js'), `import 'flowcore-connect/auto';\n${source}`);
  });

  test('leaves one line for each setting, the one that counts', async (context) => {
    const old = `fcapp_${'o'.repeat(43)}`;
    for (const [before, args, after] of [
      [
        `FLOWCORE_API_KEY=${old}\nA=1\n\nexport FLOWCORE_API_KEY=other\nFLOWCORE_URL=http://a.example\n# FLOWCORE_URL=no\nFLOWCORE_URL = http://b.example`,
        ['--new-key'],
        `FLOWCORE_API_KEY=${KEY}\nA=1\n\n${URL_LINE}\n# FLOWCORE_URL=no\n`,
      ],
      // Without --new-key, the last one is the one in use.
      [
        `FLOWCORE_API_KEY=other\r\nA=1\r\nFLOWCORE_API_KEY=${old}\r\n${URL_LINE}\r\n`,
        [],
        `FLOWCORE_API_KEY=${old}\r\nA=1\r\n${URL_LINE}\r\n`,
      ],
      [
        `\ufeffFLOWCORE_ENVIRONMENT=production\nFLOWCORE_ENVIRONMENT=staging # now\nFLOWCORE_API_KEY=${old}\n${URL_LINE}\n`,
        [],
        `FLOWCORE_ENVIRONMENT=staging\nFLOWCORE_API_KEY=${old}\n${URL_LINE}\n`,
      ],
      // The name inside a text of several lines is no setting, and that text isn't changed.
      [`NOTE="one\nFLOWCORE_API_KEY=two\nthree"\n`, [], undefined],
    ]) {
      const it = shop(context, { files: { '.env': before } });
      const { status, output } = await it.init([...ARGS, ...args]);
      assert.equal(status, after === undefined ? 1 : 0, output);
      assert.equal(it.read('.env'), after ?? before);
    }
  });

  test('doesn’t repeat something else that was saved as the key', async (context) => {
    const it = shop(context, { files: { '.env': 'FLOWCORE_API_KEY=hunter2-pw\n' } });
    const { status, output } = await it.init(ARGS, '');
    assert.equal(status, 1);
    assert.match(output, /not an app key/);
    assert.doesNotMatch(output, /hunter/);
  });

  test('shows nothing of a key that is pasted again at the next question', async (context) => {
    // Makes the pipes look like a terminal. What the command would show there, it writes.
    const terminal = 'process.stdin.isTTY=process.stdout.isTTY=true;process.stdin.setRawMode=()=>{}';
    const env = { NODE_OPTIONS: `--import=data:text/javascript,${terminal}` };
    for (const [answer, shown, written] of [
      [KEY, '', false],
      ['n', 'n', false],
      ['yes', 'y', true],
    ]) {
      const it = shop(context);
      const app = it.run([CLI, 'init', '--url', 'http://127.0.0.1:9'], env);
      const says = (text) =>
        waitUntil(
          () => app.output.includes(text),
          () => `"${text}": ${app.output}`,
        );
      await says('stays hidden): ');
      app.child.stdin.write(`${KEY}\r`);
      await says('Write it? (y/n) ');
      app.child.stdin.write(`${answer}\r`);
      const [status] = await once(app.child, 'close');
      assert.equal(status, written ? 0 : 1, app.output);
      assert.ok(!app.output.includes(KEY.slice(0, 12)), 'the key was printed');
      assert.equal(/Write it\? \(y\/n\) (.*)/.exec(app.output)[1], shown);
      assert.equal(existsSync(join(it.folder, '.env')), written);
    }
  });

  test('keeps what somebody writes while the package is installed', async (context) => {
    // Stands in for npm, and nothing else is on the path, so nothing is fetched.
    const tools = mkdtempSync(join(tmpdir(), 'flowcore-npm-'));
    context.after(() => rmSync(tools, { recursive: true, force: true }));
    writeFileSync(
      join(tools, 'npm.cmd'),
      '@echo off\r\necho the stand-in ran\r\n>>.env echo ADDED=1\r\n>>server.js echo // Added.\r\n',
    );
    writeFileSync(
      join(tools, 'npm'),
      '#!/bin/sh\necho the stand-in ran\necho ADDED=1 >>.env\necho "// Added." >>server.js\n',
    );
    chmodSync(join(tools, 'npm'), 0o755);
    const it = shop(context, {
      files: {
        'package.json': JSON.stringify({ type: 'module', dependencies: { express: '*' } }),
        '.env': 'A=1\n',
      },
    });
    const { status, output } = await it.init(ARGS, undefined, { PATH: tools });
    assert.equal(status, 0, output);
    assert.match(
      output,
      /This changes:\n {2}package\.json and its lock file {2}get the package flowcore-connect, from\n {4}https:.+\n {2}\.gitignore {2}/,
    );
    assert.match(output, /the stand-in ran/);
    assert.match(
      it.read('.env'),
      new RegExp(`^A=1\\nADDED=1\\r?\\n${URL_LINE}\\nFLOWCORE_API_KEY=${KEY}\\n$`),
    );
    assert.match(it.read('server.js'), /flowcore-connect\/auto[^]*\/\/ Added\./);

    // All that is missing now is the package itself.
    const again = await it.init(ARGS, '', { PATH: tools });
    assert.match(again.output, /This changes:\n {2}package\.json and its lock file {2}get the package/);
    assert.match(again.output, /the stand-in ran/);
  });

  test('installs from the release, and never asks npm for the name alone', async (context) => {
    // Stand-ins that only say what they were asked for.
    const tools = mkdtempSync(join(tmpdir(), 'flowcore-tools-'));
    context.after(() => rmSync(tools, { recursive: true, force: true }));
    for (const name of ['npm', 'pnpm', 'yarn', 'bun']) {
      writeFileSync(join(tools, `${name}.cmd`), `@echo off\r\necho asked: ${name} %*\r\n`);
      writeFileSync(join(tools, name), `#!/bin/sh\necho "asked: ${name} $*"\n`, { mode: 0o755 });
    }
    const without = JSON.stringify({ type: 'module', dependencies: { express: '*' } });
    for (const [lock, asked] of [
      ['package-lock.json', `npm install flowcore-connect@${ADDRESS} --allow-remote=root`],
      ['pnpm-lock.yaml', `pnpm add flowcore-connect@${ADDRESS}`],
      ['yarn.lock', `yarn add flowcore-connect@${ADDRESS}`],
      ['bun.lock', `bun add flowcore-connect@${ADDRESS}`],
    ]) {
      const it = shop(context, { files: { 'package.json': without, [lock]: '' } });
      const env = { PATH: tools, ...startedBy('npm/12.2.3', it.folder) };
      const { status, output } = await it.init(ARGS, undefined, env);
      assert.equal(status, 0, output);
      assert.ok(output.includes(`get the package flowcore-connect, from\n    ${ADDRESS}\n`), output);
      assert.ok(output.includes(`asked: ${asked}`), output);
      // Only npm has this setting.
      assert.equal(existsSync(join(it.folder, '.npmrc')), lock === 'package-lock.json');
    }
  });

  test('the help and the question name the release where the package isn’t in the app yet', async (context) => {
    const it = shop(context, {
      files: { 'package.json': JSON.stringify({ dependencies: { express: '*' } }) },
    });
    const help = it.run([CLI, '--help']);
    await once(help.child, 'close');
    assert.ok(help.output.includes(`npx --allow-remote=root ${ADDRESS} init --url`), help.output);
    assert.doesNotMatch(help.output, /npx flowcore-connect init/);
  });

  describe('lets npm 12 install from a web address', { concurrency: 4 }, () => {
    const LINE = 'allow-remote=root';
    const packed = (address) =>
      JSON.stringify({ type: 'module', dependencies: { express: '*', 'flowcore-connect': address } });
    const setUp = async (context, npm, files = {}, project) => {
      const it = shop(context, { files: { 'package.json': packed(ADDRESS), ...files } });
      const { status, output } = await it.init(ARGS, undefined, startedBy(npm, project ?? it.folder));
      assert.equal(status, 0, output);
      const file = existsSync(join(it.folder, '.npmrc')) ? it.read('.npmrc') : undefined;
      return {
        it,
        output,
        file,
        isListed: / {2}\.npmrc {2}gets allow-remote=root: npm 12 refuses/.test(output),
      };
    };

    test('after saying so, and once', async (context) => {
      const { it, file, isListed } = await setUp(context, 'npm/12.0.0');
      assert.deepEqual([file, isListed], [`${LINE}\n`, true]);
      const again = await it.init([], '', startedBy('npm/12.0.0', it.folder));
      assert.match(again.output, /set up already/);
      assert.equal(it.read('.npmrc'), file);
    });

    test('and keeps what is in the file, without showing it', async (context) => {
      const token = '//npm.example.com/:_authToken=not-for-the-screen';
      for (const [before, after] of [
        [token, `${token}\n${LINE}\n`],
        [`${token}\r\n; allow-remote=none\r\n`, `${token}\r\n; allow-remote=none\r\n${LINE}\r\n`],
        ['allow-remote-things=none\n', `allow-remote-things=none\n${LINE}\n`],
      ]) {
        const { output, file, isListed } = await setUp(context, 'npm/13.1.0', { '.npmrc': before });
        assert.deepEqual([file, isListed], [after, true]);
        assert.doesNotMatch(output, /not-for-the-screen/);
      }
    });

    test('but never against what the file says already', async (context) => {
      for (const before of [
        'allow-remote=none\n',
        'allow-remote = root\nallow-remote="none"',
        'allow-remote\n',
      ]) {
        const { output, file, isListed } = await setUp(context, 'npm/12.2.3', { '.npmrc': before });
        assert.deepEqual([file, isListed], [before, false]);
        assert.match(output, /One thing is left for you\. \.npmrc says something else/);
      }
      for (const before of ['allow-remote=all\n', ' allow-remote = "root" \r\n']) {
        const { output, file, isListed } = await setUp(context, 'npm/12.2.3', { '.npmrc': before });
        assert.deepEqual([file, isListed], [before, false]);
        assert.doesNotMatch(output, /One thing is left/);
      }
    });

    test('and in a workspace says where the line belongs, because npm reads only the file there', async (context) => {
      const { output, file } = await setUp(context, 'npm/12.2.3', {}, tmpdir());
      assert.equal(file, undefined);
      assert.match(output, /part of a workspace\. .+allow-remote=root in the \.npmrc at its top/);
    });

    test('and leaves it alone with an older npm, another program, or a package from elsewhere', async (context) => {
      for (const [npm, files] of [
        ['npm/11.21.3', {}],
        ['npm/10.9.11', {}],
        ['pnpm/12.30.1', {}],
        ['npm/12.2.3', { 'pnpm-lock.yaml': '' }],
        ['npm/12.2.3', { 'package.json': packed('file:../flowcore-connect.tgz') }],
      ]) {
        const { output, file } = await setUp(context, npm, files);
        assert.equal(file, undefined, npm);
        assert.doesNotMatch(output, /allow-remote/);
      }
    });
  });

  test('follows a link, keeps who may read a file, and leaves nothing behind', async (context) => {
    const it = shop(context, { files: { 'shared/.env': 'A=1\n' } });
    try {
      symlinkSync(join(it.folder, 'shared/.env'), join(it.folder, '.env'), 'file');
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
      return context.skip('Windows allows no links here');
    }
    chmodSync(join(it.folder, 'shared/.env'), 0o640);
    chmodSync(join(it.folder, 'server.js'), 0o755);
    const { status, output } = await it.init(ARGS);
    assert.equal(status, 0, output);
    assert.ok(lstatSync(join(it.folder, '.env')).isSymbolicLink());
    assert.equal(it.read('shared/.env'), `A=1\n${URL_LINE}\nFLOWCORE_API_KEY=${KEY}\n`);
    if (process.platform !== 'win32') {
      const mode = (name) => (statSync(join(it.folder, name)).mode & 0o777).toString(8);
      assert.deepEqual([mode('shared/.env'), mode('server.js'), mode('.gitignore')], ['640', '755', '600']);
    }
    assert.deepEqual(readdirSync(join(it.folder, 'shared')), ['.env']);
    assert.ok(!readdirSync(it.folder).some((name) => name.startsWith('.flowcore-')));
  });

  test('writes a new .env that only its owner can read', async (context) => {
    const it = shop(context);
    assert.equal((await it.init(ARGS)).status, 0);
    assert.ok(existsSync(join(it.folder, '.env')));
    if (process.platform !== 'win32') assert.equal(statSync(join(it.folder, '.env')).mode & 0o777, 0o600);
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
  test('the app works with a preview that can’t be made', async (context) => {
    const app = shop(context, { source }).start({
      FLOWCORE_URL: 'http://127.0.0.1:9',
      FLOWCORE_API_KEY: KEY,
      FLOWCORE_PREVIEW: '1',
      FLOWCORE_ENVIRONMENT: 'live',
    });
    await works(app);
    assert.match(app.output, /Nothing was sent: The environment has to be/);
  });
  test('a server that isn’t Express works, also when reading it throws', async (context) => {
    const server = await flowcore(context);
    const other = `import { createServer } from 'node:http';
      const handle = Object.defineProperty((request, response) => response.end(), '_router', {
        get() { throw undefined; },
      });
      createServer(handle).listen(0, '127.0.0.1');\n`;
    const app = shop(context, { source: `${source}\n${other}` }).start({
      FLOWCORE_URL: server.url,
      FLOWCORE_API_KEY: KEY,
    });
    await works(app);
    await waitUntil(
      () => app.output.includes('Connected as'),
      () => `the connection: ${app.output}`,
    );
  });
});

describe('reading the code', { concurrency: 4 }, () => {
  const ORDERS = `import express from 'express';
const app = express();
app.post('/orders', async (request, response) => {
  const { product, count = 1 } = request.body;
  if (!product) return response.status(400).json({ error: 'PRODUCT_MISSING', message: 'Name a product' });
  await fetch('https://api.example.com/orders');
  response.status(201).json({ id: 1, count });
});
app.listen(0);
`;
  const secret = ['ghp', '_', 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7a'].join('');
  const files = {
    'server.js': ORDERS,
    '.env': `PASSWORD=${secret}\n`,
    'tests/orders.test.js': "app.get('/only-in-a-test', () => {});",
    'client/main.js': "app.get('/only-in-the-browser', () => {});",
    'src/hooks.js': `// ${secret}\n`,
  };

  test('the setup sends what the code can do, and says so', async (context) => {
    const server = await flowcore(context);
    const it = shop(context, { files });
    const { status, output } = await it.init(['--url', server.url, '--yes', '--environment', 'staging']);
    assert.equal(status, 0, output);
    assert.match(output, /Read 1 file: 1 route, 0 tables, 1 named error\./);
    assert.match(
      output,
      /Sent to FlowCore as "Salon Desk", version 1 is new\. The code itself stayed here\./,
    );
    const [{ url, headers, body }] = server.requests.filter(({ method }) => method === 'POST');
    assert.equal(url, '/api/v1/connect/backend');
    assert.equal(headers.authorization, `Bearer ${KEY}`);
    assert.equal(body.environment, 'staging');
    const [route] = body.backend.routes;
    assert.deepEqual(
      [route.method, route.path, route.at, route.gives, route.errors, route.services],
      ['POST', '/orders', 'server.js:4', ['id', 'count'], ['PRODUCT_MISSING'], ['api.example.com']],
    );
    assert.deepEqual(route.body, [
      { name: 'product', type: null, required: true },
      { name: 'count', type: 'number', required: false },
    ]);
    assert.ok(!JSON.stringify(body).includes(secret));
  });

  test('can be repeated, and shown without sending', async (context) => {
    const server = await flowcore(context);
    const it = shop(context, { files });
    const settings = { FLOWCORE_URL: server.url, FLOWCORE_API_KEY: KEY };
    const shown = await it.tell(['--preview'], settings);
    assert.equal(shown.status, 0, shown.output);
    assert.equal(server.requests.length, 0);
    assert.equal((await it.tell([], settings)).status, 0);
    assert.deepEqual(server.requests[0].body, JSON.parse(shown.output));
  });

  test('uses what the setup has saved in .env, also from a folder inside the app', async (context) => {
    const server = await flowcore(context);
    const it = shop(context, { files });
    await it.init(['--url', server.url, '--environment', 'staging', '--yes']);
    for (const inside of ['', 'src']) {
      const { status, output } = await it.tell([], {}, inside);
      assert.equal(status, 0, output);
    }
    const read = server.requests.filter(({ url }) => url.endsWith('/backend'));
    assert.deepEqual(
      read.map(({ body }) => body.environment),
      ['staging', 'staging', 'staging'],
    );
  });

  test('the setup is done also when this part fails', async (context) => {
    const server = await flowcore(context, (response) => {
      response.statusCode = 503;
      response.end('{}');
    });
    const it = shop(context, { files });
    const { status, output } = await it.init(['--url', server.url, '--yes']);
    assert.equal(status, 0, output);
    assert.match(output, /doesn't know the code yet: .+ npx flowcore-connect read/);
    assert.match(output, /Done\./);
    assert.equal((await it.tell()).status, 1);
  });

  test('sends nothing when there is no route, or no Express', async (context) => {
    const server = await flowcore(context);
    const settings = { FLOWCORE_URL: server.url, FLOWCORE_API_KEY: KEY };
    const empty = await shop(context, { files: { 'server.js': '' } }).tell([], settings);
    assert.match(empty.output, /No route was found/);
    const other = await shop(context, { files: { 'package.json': '{}' } }).tell([], settings);
    assert.match(other.output, /only read Express apps so far/);
    assert.deepEqual([empty.status, other.status, server.requests.length], [1, 1, 0]);
  });
});

test('of several Express apps in one process, the first is connected and the others are named once', async (context) => {
  const server = await flowcore(context);
  const more = `for (const name of ['admin', 'metrics']) {
    const other = express();
    other.get('/' + name, (request, response) => response.end());
    other.listen(0, '127.0.0.1');
  }
  app.listen(0, '127.0.0.1');\n`;
  const source = `import 'flowcore-connect/auto';\n${ESM}\nserver.on('listening', () => {\n${more}});\n`;
  const app = shop(context, { source }).start({ FLOWCORE_URL: server.url, FLOWCORE_API_KEY: KEY });
  await waitUntil(
    () => app.output.includes('Connected as') && app.output.includes('Only the first'),
    () => `both lines: ${app.output}`,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].body.manifest.routes[0].path, '/products/:id');
  assert.equal(app.output.match(/connect\(app\)/g).length, 1);
});

test('the README names the release of this version everywhere', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const addresses = readme.match(/https:\S+\.tgz/g);
  assert.ok(addresses.length >= 3);
  assert.deepEqual([...new Set(addresses)], [ADDRESS]);
});

test('the file of a release holds only what the package needs, and no script', (context) => {
  const folder = mkdtempSync(join(tmpdir(), 'flowcore-pack-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const { status, stderr } = spawnSync(process.execPath, [join(root, 'scripts/release-file.mjs'), folder], {
    encoding: 'utf8',
  });
  assert.equal(status, 0, stderr);
  // The name that the address of the release ends with.
  assert.deepEqual(readdirSync(folder), [ADDRESS.split('/').at(-1)]);
  spawnSync('tar', ['-xzf', ADDRESS.split('/').at(-1)], { cwd: folder });
  const names = readdirSync(join(folder, 'package'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(join(folder, 'package'), join(entry.parentPath, entry.name)).replaceAll('\\', '/'),
    );
  assert.ok(names.includes('dist/auto.js') && names.includes('README.md') && names.includes('LICENSE'));
  const { scripts, devDependencies, ...published } = JSON.parse(
    readFileSync(join(folder, 'package/package.json'), 'utf8'),
  );
  // npm 11 and 12 warn of a package with a script that belongs to its installation.
  assert.deepEqual([scripts, devDependencies], [undefined, undefined]);
  assert.deepEqual([published.version, published.bin], [VERSION, { 'flowcore-connect': 'dist/cli.js' }]);
  assert.deepEqual(
    names.filter(
      (name) =>
        !/^(dist\/(read\/)?[\w.]+|README\.md|LICENSE|SECURITY\.md|CHANGELOG\.md|package\.json)$/.test(name),
    ),
    [],
  );
});
