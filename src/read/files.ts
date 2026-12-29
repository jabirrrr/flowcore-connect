import type { SourceFile } from './findings.js';

/** How much of a project is read. The rest is left out, and the reader says so. */
export const READ_LIMITS = {
  files: 4_000,
  /** Larger ones are made by a program. */
  fileBytes: 512 * 1024,
  bytes: 24 * 1024 * 1024,
} as const;

/** Folders that hold no part of a backend, or a copy of it. Those with a dot in front are never read. */
const OTHER_FOLDERS =
  /^(node_modules|bower_components|vendor|dist|build|out|coverage|public|static|assets|client|frontend|tests?|__tests__|__mocks__|e2e|cypress|playwright|fixtures|mocks|stories|examples?|docs?)$/i;
const OTHER_FILES = /(\.(test|spec|stories|min|bundle)\.[cm]?[jt]s|\.d\.[cm]?ts)$/i;
const SETTINGS = /^(package|tsconfig|vercel)\.json$/;

/**
 * Whether a file can say something about a backend: source code, SQL, a Prisma schema, or one of three
 * settings files. Never .env, or anything else that begins with a dot.
 */
export function isWanted(path: string): boolean {
  const folders = path.split('/');
  const name = folders.pop() ?? '';
  if (name.startsWith('.') || folders.some((folder) => folder.startsWith('.') || OTHER_FOLDERS.test(folder)))
    return false;
  return SETTINGS.test(name) || (/\.([cm]?[jt]s|sql|prisma)$/.test(name) && !OTHER_FILES.test(name));
}

/** The folders with an Express app in them, going by their package.json. '' is the whole project. */
export const findApps = (files: readonly SourceFile[]): string[] =>
  files
    .filter(({ path, text }) => /(^|\/)package\.json$/.test(path) && usesExpress(text))
    .map(({ path }) => path.slice(0, -'/package.json'.length).replace(/^\/+|\/+$/g, ''))
    .sort();

function usesExpress(text: string): boolean {
  try {
    const { dependencies } = JSON.parse(text) as { dependencies?: Record<string, unknown> };
    return typeof dependencies === 'object' && dependencies !== null && 'express' in dependencies;
  } catch {
    return false;
  }
}

/** The files of one folder, with their paths seen from there. */
export const inFolder = (files: readonly SourceFile[], folder: string): SourceFile[] =>
  folder === ''
    ? [...files]
    : files
        .filter(({ path }) => path.startsWith(`${folder}/`))
        .map(({ path, text }) => ({ path: path.slice(folder.length + 1), text }));
