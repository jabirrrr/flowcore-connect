import { clean } from './clean.js';
import { findTables, sqlInCode, tablesInCode } from './data.js';
import { type Backend, BACKEND_LIMITS, type BackendRoute, type Job, type SourceFile } from './findings.js';
import { lineOf, type Node, Program } from './program.js';
import { findRoutes } from './routes.js';
import { Work } from './work.js';

export * from './files.js';
export * from './findings.js';

const TOGETHER = ['errors', 'reads', 'writes', 'services'] as const;
type Together = (typeof TOGETHER)[number];
const packageOf = (files: readonly SourceFile[]): Record<string, unknown> => {
  try {
    const { text = '{}' } = files.find(({ path }) => path === 'package.json') ?? {};
    return { ...(JSON.parse(text) as Record<string, unknown> | null) };
  } catch {
    return {};
  }
};

/** What nearly every route can do says nothing about one of them, unless its own function does it. */
function withoutCommon(routes: BackendRoute[], own: (index: number, key: Together) => Set<string>): void {
  if (routes.length < 20) return;
  for (const key of TOGETHER) {
    const counts = new Map<string, number>();
    for (const route of routes) for (const name of route[key]) counts.set(name, (counts.get(name) ?? 0) + 1);
    routes.forEach((route, index) => {
      const kept = own(index, key);
      route[key] = route[key].filter((name) => kept.has(name) || counts.get(name)! * 2 <= routes.length);
    });
  }
}

/** Finds out what a backend can do, by reading its source files as text. Nothing in them is ever run. */
export function readBackend(files: readonly SourceFile[]): Backend {
  const program = new Program(files);
  const { name, dependencies } = packageOf(files);
  const modules = program.open(/\bexpress\b|\.listen\(/);
  const { routes: every, unreadable } = findRoutes(program, modules);
  const routes = every.slice(0, BACKEND_LIMITS.routes);
  const all = [...new Set([...modules, ...program.open(/\bcreateTable\b|\bmongoose\b|\bCREATE TABLE\b/)])];
  const written = findTables([...sqlInCode(all), ...files]);
  const made = tablesInCode(program, all);
  const tables = [...written.tables, ...made.tables];
  const states = [...written.states, ...made.states];
  const work = new Work(program, tables);

  const facts = routes.map((route) => work.reach(route));
  const uses = new Map<Node, number>();
  for (const all of facts) {
    const [own] = all;
    for (const node of new Set(own?.uses.map((fn) => fn.node))) uses.set(node, (uses.get(node) ?? 0) + 1);
  }
  const found = routes.map((route, index): BackendRoute => {
    const all = (key: Together) => [...new Set(facts[index]!.flatMap((one) => [...one[key]]))];

    return {
      method: route.method,
      path: route.path,
      at: lineOf(route.place),
      does: work.nameOf(route, (fn) => uses.get(fn) ?? 0),
      body: work.inputOf(route, 'body'),
      query: work.inputOf(route, 'query'),
      gives: work.answerOf(route),
      errors: all('errors'),
      reads: all('reads'),
      writes: all('writes'),
      services: all('services'),
    };
  });

  withoutCommon(found, (index, key) => new Set(work.own(routes[index]!).flatMap((one) => [...one[key]])));

  const wanted = (dependencies as Record<string, unknown> | undefined)?.express;
  const version = typeof wanted === 'string' ? /\d+\.\d+\.\d+/.exec(wanted)?.[0] : undefined;
  return clean({
    name: typeof name === 'string' ? name : null,
    framework: found.length > 0 ? { name: 'express', version: version ?? null } : null,
    files: program.opened.length,
    routes: found,
    unreadableRoutes: unreadable + every.length - routes.length,
    errors: work.errors(),
    tables,
    states,
    services: work.services(),
    jobs: findJobs(files, program),
  });
}

function findJobs(files: readonly SourceFile[], program: Program): Job[] {
  const jobs: Job[] = [];
  try {
    const { crons } = JSON.parse(files.find(({ path }) => path === 'vercel.json')?.text ?? '{}') as {
      crons?: { path?: unknown; schedule?: unknown }[];
    };
    for (const { path, schedule } of Array.isArray(crons) ? crons : [])
      // What follows the question mark is often a secret: /api/cron?key=…
      if (typeof path === 'string' && typeof schedule === 'string')
        jobs.push({ schedule, path: path.replace(/[?#][\s\S]*/, '') });
  } catch {
    // Not valid JSON.
  }
  for (const module of program.opened) {
    for (const call of module.calls) {
      const [first] = call.arguments;
      const from = program.external(module, call.callee)?.from;
      if (from !== 'node-cron' && from !== 'cron') continue;
      const [schedule] = (first && program.texts(module, first)) ?? [];
      if (schedule) jobs.push({ schedule, path: null });
    }
  }
  return jobs;
}
