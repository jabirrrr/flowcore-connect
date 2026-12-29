#!/usr/bin/env node
/** npx flowcore-connect init: puts the key into .env and one line into the start file of an Express app. */
import { spawnSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as createPrompt } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs, parseEnv } from 'node:util';
import { checkAddress, isEnvironment, projectFolder, readPackage, readSettings } from './project.js';
import { ENVIRONMENTS, KEY_PATTERN, printable } from './protocol.js';

const HELP = `Connects this app to FlowCore.

  npx flowcore-connect init --url <address of FlowCore>

It asks for the key of your app, shows what it will change, and writes it after your yes.

  --url          where FlowCore runs, such as https://flowcore.example.com
  --environment  ${ENVIRONMENTS.join(', ')}. A key for another one is refused then
  --entry        the start file of your app, if it can't be found
  --new-key      asks for a key, also when .env has one already
  --yes          don't ask before writing
`;

interface Change {
  file: string;
  what: string;
  content: string;
}
class Stop extends Error {}

/** The text of a file, or nothing if it isn't there. Any other encoding would be damaged by writing it back. */
function read(file: string): string {
  if (!existsSync(file)) return '';
  const bytes = readFileSync(file);
  if (!isUtf8(bytes) || bytes.includes(0)) {
    throw new Stop(`${basename(file)} isn't saved as UTF-8, so nothing was written. Save it as UTF-8 first`);
  }
  return bytes.toString('utf8');
}

/** In one step, so that whatever happens, the file is the old one or the new one and never half of it. */
function save(file: string, content: string): void {
  const there = lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  const target = there ? realpathSync(file) : file; // What a link points to. The link stays.
  if (there) accessSync(target, constants.W_OK);
  const mode = there ? statSync(target).mode & 0o7777 : 0o600;
  const draft = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(draft, content, { mode: 0o600, flag: 'wx' });
    chmodSync(draft, mode);
    renameSync(draft, target);
  } catch (error) {
    rmSync(draft, { force: true });
    throw error;
  }
}
const say = (line = '') => console.log(line);

const isFile = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

/** Whether a file is part of the app itself: not outside of its folder, and not in a package it uses. */
function isOwn(folder: string, file: string): boolean {
  const place = relative(realpathSync(folder), realpathSync(join(folder, file)));
  return !isAbsolute(place) && !place.split(sep).some((part) => part === '..' || part === 'node_modules');
}

/** The file that starts the app: from the start script, or one of the usual names. */
function findEntry(folder: string): string {
  const { scripts = {}, main } = readPackage(folder) as { scripts?: Record<string, string>; main?: string };
  const named = [scripts.dev, scripts.start].flatMap(
    (script) => script?.match(/[^\s"'=]+\.(?:[cm]?[jt]s)(?=["'\s]|$)/g) ?? [],
  );
  const usual = ['src/server', 'src/index', 'src/main', 'src/app', 'server', 'index', 'app'].flatMap((name) =>
    ['.ts', '.js', '.mjs', '.cjs'].map((extension) => name + extension),
  );
  // What a build writes is overwritten by the next build.
  const found = [...named, main, ...usual].find(
    (file) =>
      file && !/^(\.\/)?(dist|build|out)\//.test(file) && isFile(join(folder, file)) && isOwn(folder, file),
  );
  if (!found) throw new Stop('The start file of your app was not found. Name it with --entry src/server.js');
  return found;
}

function withLine(folder: string, entry: string): string {
  const content = read(join(folder, entry));
  const { type } = readPackage(folder);
  const extension = extname(entry);
  const isModule =
    /^\.(mjs|mts|ts)$/.test(extension) ||
    (extension === '.js' && (type === 'module' || /^\s*import\s/m.test(content)));
  const line = isModule ? "import 'flowcore-connect/auto';" : "require('flowcore-connect/auto');";
  const end = content.includes('\r\n') ? '\r\n' : '\n';
  // Below a #! line, the comments at the top, and 'use strict'.
  const [top = ''] =
    /^\uFEFF?(?:#!.*\r?\n)?(?:[ \t]*(?:\/\/.*|\/\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*)?\r?\n)*(?:['"]use strict['"];?[ \t]*\r?\n)?/.exec(
      content,
    ) ?? [];
  return top + line + end + content.slice(top.length);
}

const settingsIn = (content: string) => parseEnv(content.replace(/^\uFEFF/, ''));

/** Leaves one line for each of the settings. When a name is there twice, only the last one would count. */
function withSettings(content: string, settings: Record<string, string | undefined>): string {
  const before = settingsIn(content);
  let text = content && !content.endsWith('\n') ? `${content}\n` : content;
  for (const [name, given] of Object.entries(settings)) {
    const lines = new RegExp(
      `^[^\\S\\r\\n]*(?:export[^\\S\\r\\n]+)?${name}[^\\S\\r\\n]*=.*(\\r?\\n|$)`,
      'gm',
    );
    const count = text.match(lines)?.length ?? 0;
    if (given === undefined && count < 2) continue;
    const line = `${name}=${given ?? before[name]}`;
    let written = false;
    text = text.replace(lines, (_, end: string) => {
      if (written) return '';
      written = true;
      return line + end;
    });
    if (!written) text += `${line}\n`;
  }
  // A name can also stand inside a value of several lines. That one belongs to another setting.
  const after = settingsIn(text);
  for (const name of Object.keys({ ...before, ...settings })) {
    if (after[name] !== (settings[name] ?? before[name])) {
      throw new Stop(`In .env, a value of several lines holds one of these names, so nothing was written.
Write the lines yourself: ${Object.keys(settings).join(', ')}`);
    }
  }
  return text;
}

const git = (folder: string, ...args: string[]) =>
  spawnSync('git', args, { cwd: folder, stdio: 'ignore' }).status === 0;

/** A key in a file that Git keeps would be public sooner or later. */
function ignoreEnv(folder: string): Change[] {
  if (git(folder, 'ls-files', '--error-unmatch', '.env')) {
    throw new Stop(
      'Git keeps your .env file, so a key in it would be shared. Run "git rm --cached .env" first',
    );
  }
  if (git(folder, 'check-ignore', '-q', '.env')) return [];
  // No answer isn't a no: Git may be missing here, or the folder becomes a repository later.
  const content = read(join(folder, '.gitignore'));
  const lines = content.split(/\r?\n/).map((line) => line.trimEnd());
  const own = lines.lastIndexOf('.env');
  if (own >= 0 && !lines.slice(own).some((line) => line.startsWith('!'))) return [];
  const start = content && !content.endsWith('\n') ? `${content}\n` : content;
  return [{ file: '.gitignore', what: 'keeps .env out of Git', content: `${start}.env\n` }];
}

async function askForKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    for await (const line of createInterface({ input: process.stdin })) return line.trim();
    return '';
  }
  process.stdout.write('The key of your app (it stays hidden): ');
  const output = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createPrompt({ input: process.stdin, output, terminal: true });
  const key = await prompt.question('');
  prompt.close();
  say();
  return key.trim();
}

function install(folder: string): void {
  if ('flowcore-connect' in ((readPackage(folder).dependencies as object | undefined) ?? {})) return;
  const has = (file: string) => existsSync(join(folder, file));
  const command = has('pnpm-lock.yaml')
    ? 'pnpm add'
    : has('yarn.lock')
      ? 'yarn add'
      : has('bun.lock') || has('bun.lockb')
        ? 'bun add'
        : 'npm install';
  say(`Installing with: ${command} flowcore-connect`);
  const { status } = spawnSync(`${command} flowcore-connect`, { cwd: folder, shell: true, stdio: 'inherit' });
  if (status !== 0) throw new Stop('The package could not be installed. Nothing else was changed');
}

interface Options {
  url?: string;
  environment?: string;
  entry?: string;
  'new-key'?: boolean;
  yes?: boolean;
}

async function init(options: Options) {
  const folder = projectFolder(process.cwd());
  const { name, dependencies = {} } = readPackage(folder) as { name?: string; dependencies?: object };
  if (!existsSync(join(folder, 'package.json'))) {
    throw new Stop('There is no package.json here. Run this in the folder of your app');
  }
  if (!('express' in dependencies))
    throw new Stop('FlowCore can only read Express apps so far, and this is none');
  const settings = readSettings(folder);
  const address = options.url ?? settings.FLOWCORE_URL;
  if (!address) throw new Stop('Say where FlowCore runs, with --url https://…');
  const url = checkAddress(address);
  if (options.environment !== undefined && !isEnvironment(options.environment)) {
    throw new Stop(`The environment has to be one of these: ${ENVIRONMENTS.join(', ')}`);
  }
  const entry = options.entry ?? findEntry(folder);
  if (!isFile(join(folder, entry))) throw new Stop(`${entry} doesn't exist`);
  if (!isOwn(folder, entry)) {
    throw new Stop(`${entry} isn't part of this app, so it stays as it is. Name the start file of the app`);
  }

  say(`Connecting ${name ? printable(name) : 'your app'} to ${url}`);
  const saved = options['new-key'] ? undefined : settings.FLOWCORE_API_KEY;
  // As many characters as the page Applications shows, so that people can compare.
  if (saved) {
    const which = KEY_PATTERN.test(saved) ? `, ${saved.slice(0, 10)}…` : '.';
    say(`Using the key that is already there${which} For another one, add --new-key`);
  }
  const key = saved ?? (await askForKey());
  if (!KEY_PATTERN.test(key)) {
    throw new Stop(
      'This is not an app key. Copy it from the page Applications in FlowCore. It begins with fcapp_',
    );
  }

  const plan = (): Change[] => {
    const env = withSettings(read(join(folder, '.env')), {
      FLOWCORE_URL: url,
      FLOWCORE_API_KEY: key,
      FLOWCORE_ENVIRONMENT: options.environment,
    });
    const planned: Change[] = [
      ...ignoreEnv(folder),
      { file: '.env', what: 'gets the address of FlowCore and the key', content: env },
    ];
    if (!read(join(folder, entry)).includes('flowcore-connect')) {
      planned.push({ file: entry, what: 'gets one line at the top', content: withLine(folder, entry) });
    }
    return planned.filter(({ file, content }) => read(join(folder, file)) !== content);
  };
  const changes = plan();

  if (changes.length === 0) say('Everything is set up already.');
  else {
    say('\nThis changes:');
    for (const { file, what } of changes) say(`  ${relative('', join(folder, file)) || file}  ${what}`);
    if (!options.yes) {
      if (!process.stdin.isTTY) throw new Stop('Nothing was changed. Add --yes to write without a question');
      const prompt = createPrompt({ input: process.stdin, output: process.stdout });
      const answer = await prompt.question('\nWrite it? (y/n) ');
      prompt.close();
      if (!/^y(es)?$/i.test(answer.trim())) throw new Stop('Nothing was changed');
    }
    install(folder);
    // Worked out again: the files may have changed during the question and the installation.
    for (const { file, content } of plan()) save(join(folder, file), content);
  }
  const reachable = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(5_000) }).then(
    ({ ok }) => ok,
    () => false,
  );
  if (!reachable) say(`\nFlowCore doesn't answer at ${url} right now. Check the address.`);
  say('\nDone. Start your app as always. It then appears in FlowCore, under Applications.');
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      environment: { type: 'string' },
      entry: { type: 'string' },
      'new-key': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length !== 1 || positionals[0] !== 'init') {
    say(HELP);
    if (!values.help) process.exitCode = 1;
  } else await init(values);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
