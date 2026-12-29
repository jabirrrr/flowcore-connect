import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ENVIRONMENTS, type Environment, isOdd, LIMITS, looksSecret } from './protocol.js';

/** The folder of the app that runs: the nearest one with a package.json, above its start file. */
export function projectFolder(
  start = process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd(),
): string {
  for (let folder = start; ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'package.json'))) return folder;
    if (dirname(folder) === folder) return process.cwd();
  }
}

export function readPackage(folder: string): Record<string, unknown> {
  try {
    const content: unknown = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    return typeof content === 'object' && content !== null ? (content as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const VERSION = /^\d+\.\d+\.\d+(?:-[\w.]{1,20})?/;
const versionIn = (value: unknown): string | null => {
  const version = typeof value === 'string' ? VERSION.exec(value)?.[0] : undefined;
  return version && version.length <= LIMITS.versionLength && !looksSecret(version) ? version : null;
};

export function describeProject(folder: string) {
  const { name } = readPackage(folder);
  const sendable =
    typeof name === 'string' &&
    name !== '' &&
    name.length <= LIMITS.nameLength &&
    !looksSecret(name) &&
    !isOdd(name);
  let express: string | null = null;
  try {
    const require = createRequire(join(folder, 'package.json'));
    express = versionIn((require('express/package.json') as { version?: unknown }).version);
  } catch {
    // Bundled, or installed somewhere else. The version is only shown.
  }
  return {
    name: sendable ? name : null,
    node: versionIn(process.versions.node) ?? '0.0.0',
    framework: { name: 'express' as const, version: express },
  };
}

export const ownVersion = (): string =>
  versionIn(readPackage(join(import.meta.dirname, '..')).version) ?? '0.0.0';

/** Where this version can be installed from. The package isn't on npm: a package of its name there isn't ours. */
export const ownAddress = (version = ownVersion()): string =>
  `https://github.com/jabirrrr/flowcore-connect/releases/download/v${version}/flowcore-connect-${version}.tgz`;

const NAMES = ['FLOWCORE_API_KEY', 'FLOWCORE_URL', 'FLOWCORE_ENVIRONMENT'] as const;

/**
 * This package's own settings: from the environment, or else from the .env file of the app. Nothing else
 * in that file is looked at, and nothing is put into the environment.
 */
export function readSettings(folder: string): Partial<Record<(typeof NAMES)[number], string>> {
  let file: Record<string, string | undefined> = {};
  try {
    file = parseEnv(readFileSync(join(folder, '.env'), 'utf8')) as typeof file;
  } catch {
    // No such file.
  }
  return Object.fromEntries(
    NAMES.map((name) => [name, (process.env[name] ?? file[name])?.trim()]).filter(([, value]) => value),
  ) as Partial<Record<(typeof NAMES)[number], string>>;
}

export const isEnvironment = (value: unknown): value is Environment =>
  (ENVIRONMENTS as readonly unknown[]).includes(value);

/** The address of FlowCore without a slash at the end. The key travels there, so it has to be encrypted. */
export function checkAddress(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    // Without repeating it. Somebody may have pasted the key here.
    throw new Error(
      'The address of FlowCore is not a web address. One looks like https://flowcore.example.com',
    );
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('The address of FlowCore has to begin with https://');
  }
  if (url.username || url.password) throw new Error('The address of FlowCore must not hold a password');
  return url.origin;
}
