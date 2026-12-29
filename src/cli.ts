#!/usr/bin/env node
/**
 * npx flowcore-connect init: puts the key into .env and one line into the start file of an Express app.
 * npx flowcore-connect read: tells FlowCore what the code of the app can do.
 */
import { spawnSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as createPrompt, type Interface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs, parseEnv } from 'node:util';
import { post, type Target } from './api.js';
import { reasonIn } from './log.js';
import {
  checkAddress,
  isEnvironment,
  ownVersion,
  projectFolder,
  readPackage,
  readSettings,
} from './project.js';
import { ENVIRONMENTS, KEY_PATTERN, printable, PROTOCOL } from './protocol.js';

const HELP = `Connects this app to FlowCore.

  npx flowcore-connect init --url <address of FlowCore>

It asks for the key of your app, shows what it will change, and writes it after your yes. Then it reads
the code of your app and tells FlowCore what it can do. The code itself never leaves this computer.

  npx flowcore-connect read

Reads the code again, after you changed it.

  --url          where FlowCore runs, such as https://flowcore.example.com
  --environment  ${ENVIRONMENTS.join(', ')}. A key for another one is refused then
  --entry        the start file of your app, if it can't be found
  --new-key      asks for a key, also when .env has one already
  --yes          don't ask before writing
  --preview      only with read: shows all that would be sent, and sends nothing
`;

interface Change {
  file: string;
  what: string;
  content: string;
}
class Stop extends Error {}

/** The text of a file, or nothing if it isn't there. Any other encoding would be damaged by writing it back. */
function textOf(file: string): string {
  if (!existsSync(file)) return '';
  const bytes = readFileSync(file);
  if (!isUtf8(bytes) || bytes.includes(0)) {
    throw new Stop(`${basename(file)} isn't saved as UTF-8, so nothing was written. Save it as UTF-8 first`);
  }
  return bytes.toString('utf8');
}

/** In one step, so that whatever happens, the file is the old one or the new one and never half of it. */
function save(file: string, content: string): void {
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    return writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
  }
  const target = realpathSync(file); // What a link points to. The link stays.
  accessSync(target, constants.W_OK);
  // On Windows, a new file would get the rights of its folder, and others could read the key.
  if (process.platform === 'win32') return writeFileSync(target, content);
  // Git sees nothing in this folder, not even if this program is ended before it can remove it.
  const drafts = mkdtempSync(join(dirname(target), '.flowcore-'));
  try {
    writeFileSync(join(drafts, '.gitignore'), '*\n');
    const draft = join(drafts, 'draft');
    writeFileSync(draft, content, { mode: 0o600 });
    chmodSync(draft, statSync(target).mode & 0o7777);
    renameSync(draft, target);
  } finally {
    rmSync(drafts, { recursive: true, force: true });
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
  const content = textOf(join(folder, entry));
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

/** What Git answers: its exit code, or null if it isn't installed. */
const git = (folder: string, ...args: string[]) =>
  spawnSync('git', args, { cwd: folder, stdio: 'ignore' }).status;

/** A key in a file that Git keeps would be public sooner or later. */
function ignoreEnv(folder: string): Change[] {
  if (git(folder, 'ls-files', '--error-unmatch', '.env') === 0) {
    throw new Stop(
      'Git keeps your .env file, so a key in it would be shared. Run "git rm --cached .env" first',
    );
  }
  if (git(folder, 'check-ignore', '-q', '.env') === 0) return [];
  // No answer isn't a no: Git may be missing here, or the folder becomes a repository later.
  const content = textOf(join(folder, '.gitignore'));
  const lines = content.split(/\r?\n/).map((line) => line.trimEnd());
  const own = lines.lastIndexOf('.env');
  if (own >= 0 && !lines.slice(own).some((line) => line.startsWith('!'))) return [];
  const start = content && !content.endsWith('\n') ? `${content}\n` : content;
  return [{ file: '.gitignore', what: 'keeps .env out of Git', content: `${start}.env\n` }];
}

/** Whether there is a repository here that Git says nothing about, for example because it isn't installed. */
function isGitSilent(folder: string): boolean {
  if (git(folder, 'rev-parse') === 0) return false;
  for (let place = folder; ; place = dirname(place)) {
    if (existsSync(join(place, '.git'))) return true;
    if (dirname(place) === place) return false;
  }
}

interface Pressed {
  name?: string;
  ctrl?: boolean;
}

/** Stays open from the first question to the last: in between, the terminal itself would show what is typed. */
let prompt: Interface | undefined;

/** Asks in the terminal, and shows nothing of the answer. `onKey` is told of each key and the text so far. */
async function ask(question: string, onKey: (pressed: Pressed, text: string) => void): Promise<string> {
  const output = new Writable({ write: (_chunk, _encoding, done) => done() });
  const open = (prompt ??= createPrompt({ input: process.stdin, output, terminal: true }));
  const listen = (_text: unknown, pressed: Pressed = {}) => onKey(pressed, open.line);
  process.stdout.write(question);
  process.stdin.on('keypress', listen);
  const answer = await open.question('');
  process.stdin.off('keypress', listen);
  say();
  return answer.trim();
}

async function askForKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    for await (const line of createInterface({ input: process.stdin })) return line.trim();
    return '';
  }
  const asks = 'The key of your app (it stays hidden): ';
  // A terminal that can paste with Ctrl V never hands it on. The older one of Windows does, and pastes nothing.
  return ask(asks, ({ ctrl, name }) => {
    if (ctrl && name === 'v')
      process.stdout.write(`\nCtrl V doesn't work here. Click the right mouse button to paste.\n${asks}`);
  });
}

/** Shows only a y or an n. Somebody who saw nothing of the key may paste it again here. */
async function askToWrite(): Promise<boolean> {
  let shown = '';
  const answer = await ask('\nWrite it? (y/n) ', ({ name }, text) => {
    if (name === 'return' || name === 'enter') return;
    const letter = /^(y(es?)?|no?)$/i.test(text) ? text.charAt(0) : '';
    if (letter !== shown) process.stdout.write(shown ? `\b \b${letter}` : letter);
    shown = letter;
  });
  return /^y(es)?$/i.test(answer);
}

const isInstalled = (folder: string) =>
  'flowcore-connect' in ((readPackage(folder).dependencies as object | undefined) ?? {});

function install(folder: string): void {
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

/** Reads the code in this folder, and sends what it found. */
async function tell(folder: string, target: Target, environment?: string, preview = false): Promise<void> {
  if (environment !== undefined && !isEnvironment(environment)) {
    throw new Stop(`The environment has to be one of these: ${ENVIRONMENTS.join(', ')}`);
  }
  // Loaded only here, so that an app which starts never waits for it.
  const [{ readBackend }, { readFolder }] = await Promise.all([
    import('./read/index.js'),
    import('./read/disk.js'),
  ]);
  const { files, left } = readFolder(folder);
  const backend = readBackend(files);
  const message = {
    protocol: PROTOCOL,
    sdk: { name: 'flowcore-connect', version: ownVersion() },
    ...(environment && { environment }),
    backend,
  };
  if (preview) return say(JSON.stringify(message, null, 2));
  const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  say(
    `Read ${counted(backend.files, 'file')}: ${counted(backend.routes.length, 'route')}, ${counted(
      backend.tables.length,
      'table',
    )}, ${counted(backend.errors.length, 'named error')}.`,
  );
  if (left > 0) say(`${counted(left, 'file')} too large or too many, so not read.`);
  if (backend.routes.length === 0) throw new Stop('No route was found, so nothing was sent');
  const { application, saved } = await post('/connect/backend', message, target, 15_000);
  say(
    `Sent to FlowCore as "${printable(application.name)}", ${
      saved.changed ? `version ${saved.version} is new` : 'nothing has changed'
    }. The code itself stayed here.`,
  );
}

interface Options {
  url?: string;
  environment?: string;
  entry?: string;
  'new-key'?: boolean;
  yes?: boolean;
  preview?: boolean;
}

/** The folder of the app that the command is run in. */
function appFolder(): string {
  const folder = projectFolder(process.cwd());
  if (!existsSync(join(folder, 'package.json'))) {
    throw new Stop('There is no package.json here. Run this in the folder of your app');
  }
  const { dependencies = {} } = readPackage(folder) as { dependencies?: object };
  if (!('express' in dependencies))
    throw new Stop('FlowCore can only read Express apps so far, and this is none');
  return folder;
}

async function read(options: Options) {
  const folder = appFolder();
  // From the folder of the app: this command itself lies in node_modules.
  const settings = readSettings(folder);
  await tell(
    folder,
    { apiKey: settings.FLOWCORE_API_KEY, url: options.url ?? settings.FLOWCORE_URL },
    options.environment ?? settings.FLOWCORE_ENVIRONMENT,
    options.preview,
  );
}

async function init(options: Options) {
  const folder = appFolder();
  const { name } = readPackage(folder) as { name?: string };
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
    const env = withSettings(textOf(join(folder, '.env')), {
      FLOWCORE_URL: url,
      FLOWCORE_API_KEY: key,
      FLOWCORE_ENVIRONMENT: options.environment,
    });
    const planned: Change[] = [
      ...ignoreEnv(folder),
      { file: '.env', what: 'gets the address of FlowCore and the key', content: env },
    ];
    if (!textOf(join(folder, entry)).includes('flowcore-connect')) {
      planned.push({ file: entry, what: 'gets one line at the top', content: withLine(folder, entry) });
    }
    return planned.filter(({ file, content }) => textOf(join(folder, file)) !== content);
  };
  const changes = plan();
  const installs = !isInstalled(folder);

  if (changes.length === 0 && !installs) say('Everything is set up already.');
  else {
    const from = (file: string) => relative('', join(folder, file)) || file;
    say('\nThis changes:');
    if (installs) say(`  ${from('package.json')} and its lock file  get the package flowcore-connect`);
    for (const { file, what } of changes) say(`  ${from(file)}  ${what}`);
    if (isGitSilent(folder)) {
      say("\nGit gave no answer here. Check yourself that .env isn't in your repository already.");
    }
    if (!options.yes) {
      if (!process.stdin.isTTY) throw new Stop('Nothing was changed. Add --yes to write without a question');
      say(
        '\nThen it reads the code of your app and sends what it found: names of routes, fields, tables and errors,',
      );
      say('and the messages of these errors. Never the code itself.');
      say('To see all of it first: npx flowcore-connect read --preview');
      if (!(await askToWrite())) throw new Stop('Nothing was changed');
    }
    // The terminal belongs to the installation now.
    prompt?.close();
    if (installs) install(folder);
    // Worked out again: the files may have changed during the question and the installation.
    for (const { file, content } of plan()) save(join(folder, file), content);
  }
  say();
  try {
    await tell(folder, { apiKey: key, url }, options.environment ?? settings.FLOWCORE_ENVIRONMENT);
  } catch (error) {
    // The setup itself is done, and this part can be repeated.
    say(`FlowCore doesn't know the code yet: ${reasonIn(error)}. To try again: npx flowcore-connect read`);
  }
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
      preview: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command] = positionals;
  if (values.help || positionals.length !== 1 || (command !== 'init' && command !== 'read')) {
    say(HELP);
    if (!values.help) process.exitCode = 1;
  } else await (command === 'init' ? init(values) : read(values));
} catch (error) {
  console.error(error instanceof Stop ? error.message : reasonIn(error));
  process.exitCode = 1;
} finally {
  prompt?.close();
}
