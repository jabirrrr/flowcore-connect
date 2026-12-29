import { joinPaths as join } from '../express.js';
import { type Method, METHODS } from '../protocol.js';
import { BACKEND_LIMITS as LIMITS } from './findings.js';
import {
  bare,
  isCall,
  isFn,
  isMember,
  keyOf,
  type Module,
  type Node,
  type Program,
  type Value,
} from './program.js';

/** A route as it is written, before anybody looks at what it does. */
export interface FoundRoute {
  method: Method;
  path: string;
  /** Where it is written. */
  place: Value;
  /** What runs for it, in order: checks first, the work last. */
  handlers: Node[];
  /** What runs before it because of `use`, such as a check of the sign-in. */
  before: Value[];
}

type Entry =
  | { kind: 'route'; method: Method; paths: string[] | undefined; place: Value; handlers: Node[] }
  | { kind: 'mount'; paths: string[] | undefined; router: Node }
  | { kind: 'before'; paths: string[] | undefined; check: Value };

const VERBS = new Map<string, Method>([
  ...METHODS.map((method) => [method.toLowerCase(), method] as [string, Method]),
  ['del', 'DELETE'],
  ['all', 'ALL'],
]);

/** Whether this code makes an Express app or router, and which of the two. */
function madeBy(program: Program, module: Module, node: Node): 'app' | 'router' | undefined {
  if (!isCall(node) && node.type !== 'NewExpression') return undefined;
  const made = program.external(module, node.callee);
  if (made?.from === 'express-promise-router') return 'router';
  if (made?.from !== 'express') return undefined;
  return made.name === 'Router' ? 'router' : /^(default|\*)$/.test(made.name) ? 'app' : undefined;
}

/** The Express apps and routers that this code can stand for: the places where they are made. */
function routersOf(program: Program, module: Module, code: Node, depth = 0): Value[] {
  if (depth > 12) return [];
  const given = program.binding(module, bare(code))?.kind === 'param';
  const found = given ? undefined : program.resolve(module, code);
  if (found) {
    if (madeBy(program, found.module, found.node)) return [found];
    if (!isCall(found.node)) return [];
    const { callee } = found.node;
    // app.use(…).use(…): each of them gives the app back.
    if (
      isMember(callee) &&
      /^(use|get|post|put|patch|delete|all|set|disable|enable)$/.test(keyOf(callee) ?? '')
    ) {
      const same = routersOf(program, found.module, callee.object, depth + 1);
      if (same.length > 0) return same;
    }
    const maker = program.function(found.module, callee);
    return (maker ? program.returned(maker) : []).flatMap((returned) => {
      const node = bare(returned);
      // return { app, server }
      return node.type === 'ObjectExpression' ? [] : routersOf(program, maker!.module, node, depth + 1);
    });
  }
  // A function that gets the app: every app that it is called with.
  const node = bare(code);
  const binding = program.binding(module, node);
  if (binding?.kind === 'param') {
    return program.callers(binding.fn).flatMap(({ module: from, call }) => {
      const given = call.arguments[binding.index];
      if (!given) return [];
      if (binding.property === undefined) return routersOf(program, from, given, depth + 1);
      const part = program.member(program.resolve(from, given), binding.property);
      return part ? routersOf(program, part.module, part.node, depth + 1) : [];
    });
  }
  if (binding?.kind === 'value' && binding.property !== undefined) {
    // const { app } = createApp()
    const made = bare(binding.node);
    const maker = isCall(made) ? program.function(module, made.callee) : undefined;
    for (const returned of maker ? program.returned(maker) : []) {
      const value = bare(returned);
      if (value.type !== 'ObjectExpression') continue;
      const part = value.properties.find(
        (item) => item.type === 'ObjectProperty' && keyOf(item) === binding.property,
      );
      if (part?.type === 'ObjectProperty') return routersOf(program, maker!.module, part.value, depth + 1);
    }
  }
  return [];
}

/** Everything handed over, with lists taken apart: app.get('/x', [check, limit], handler) */
function flat(program: Program, module: Module, nodes: readonly Node[]): Node[] {
  return nodes.flatMap((node) => {
    const { type } = bare(node);
    if (type === 'SpreadElement') return program.list(module, (node as { argument: Node }).argument) ?? [];
    return /^(ArrayExpression|Identifier)$/.test(type) ? (program.list(module, node) ?? [node]) : [node];
  });
}

/** All routes of the Express apps in these files, in the order in which Express knows them. */
export function findRoutes(
  program: Program,
  modules: readonly Module[],
): { routes: FoundRoute[]; unreadable: number } {
  const entries = new Map<Node, Entry[]>();
  const makers = new Map<Node, 'app' | 'router'>();
  const mounted = new Set<Node>();

  const add = (router: Value, entry: Entry) => {
    makers.set(router.node, madeBy(program, router.module, router.node)!);
    const list = entries.get(router.node);
    if (list) list.push(entry);
    else entries.set(router.node, [entry]);
  };
  const isText = (module: Module, node: Node) =>
    !isFn(bare(node)) &&
    (program.texts(module, node) !== undefined ||
      /^(RegExp|String|Template)Literal$|^BinaryExpression$/.test(
        program.resolve(module, node)?.node.type ?? '',
      ));
  /** One or more addresses, or undefined when one of them can't be told. */
  const pathsOf = (module: Module, node: Node): string[] | undefined => {
    const list = program.list(module, node);
    if (!list) return program.texts(module, node);
    const all = list.map((item) => program.texts(module, item));
    return all.every((item) => item !== undefined) ? all.flat() : undefined;
  };

  for (const module of modules) {
    for (const call of [...module.calls].sort((a, b) => (a.end ?? 0) - (b.end ?? 0))) {
      if (!isMember(call.callee)) continue;
      const name = keyOf(call.callee) ?? '';
      const [first, ...rest] = call.arguments;
      if (!first) continue;
      const method = VERBS.get(name);
      const place = { module, node: call };
      if (method) {
        // router.route('/x').get(…).post(…)
        let at = bare(call.callee.object);
        while (isCall(at) && isMember(at.callee) && VERBS.has(keyOf(at.callee) ?? ''))
          at = bare(at.callee.object);
        const chained = isCall(at) && isMember(at.callee) && keyOf(at.callee) === 'route' ? at : undefined;
        if (chained?.arguments[0] && isMember(chained.callee)) {
          const paths = pathsOf(module, chained.arguments[0]);
          const handlers = flat(program, module, call.arguments);
          for (const router of routersOf(program, module, chained.callee.object))
            add(router, { kind: 'route', method, paths, place, handlers });
          continue;
        }
        // With one argument, app.get() reads a setting.
        if (rest.length === 0) continue;
        const routers = routersOf(program, module, call.callee.object);
        if (routers.length === 0) continue;
        const entry: Entry = {
          kind: 'route',
          method,
          paths: pathsOf(module, first),
          place,
          handlers: flat(program, module, rest),
        };
        for (const router of routers) add(router, entry);
      } else if (name === 'use') {
        const routers = routersOf(program, module, call.callee.object);
        if (routers.length === 0) continue;
        const list = program.list(module, first);
        const prefixed = list
          ? list.length > 0 && list.every((item) => isText(module, item))
          : isText(module, first);
        const paths = prefixed ? pathsOf(module, first) : [''];
        for (const handler of flat(program, module, prefixed ? rest : call.arguments)) {
          const inside = routersOf(program, module, handler);
          if (inside.length === 0)
            for (const router of routers)
              add(router, { kind: 'before', paths, check: { module, node: handler } });
          for (const inner of inside) {
            mounted.add(inner.node);
            makers.set(inner.node, madeBy(program, inner.module, inner.node)!);
            for (const router of routers) add(router, { kind: 'mount', paths, router: inner.node });
          }
        }
      }
    }
  }

  const found = new Map<string, FoundRoute>();
  let unreadable = 0;
  // Routers inside routers can stand for more addresses than anybody could read.
  let left = 20_000;
  type Check = { paths: string[]; check: Value };
  const read = (router: Node, prefixes: string[] | undefined, above: Node[], outer: Check[]) => {
    const checks = [...outer];
    for (const entry of entries.get(router) ?? []) {
      const { paths } = entry;
      left -= (paths?.length ?? 1) * (prefixes?.length ?? 1);
      if (left < 0) {
        unreadable++;
        return;
      }
      let full = paths && prefixes?.flatMap((prefix) => paths.map((path) => join(prefix, path)));
      if (full?.some((path) => path.length > LIMITS.pathLength)) full = undefined;
      if (entry.kind === 'mount') {
        if (!above.includes(entry.router)) read(entry.router, full, [...above, entry.router], checks);
      } else if (entry.kind === 'before') {
        if (full) checks.push({ paths: full, check: entry.check });
      } else if (!full) unreadable++;
      else {
        const { method, place, handlers } = entry;
        for (const path of full) {
          // Express takes the first one that answers.
          const key = `${method} ${path}`;
          if (found.has(key)) continue;
          const before = checks.filter(({ paths: starts }) =>
            starts.some((start) => start === '/' || path === start || path.startsWith(`${start}/`)),
          );
          found.set(key, { method, path, place, handlers, before: before.map(({ check }) => check) });
        }
      }
    }
  };
  // An app that nobody mounts is a start. Without any, a router that nobody mounts, as in one file of a host.
  const free = [...makers].filter(([node]) => !mounted.has(node));
  const starts = free.some(([, kind]) => kind === 'app') ? free.filter(([, kind]) => kind === 'app') : free;
  for (const [node] of starts) read(node, [''], [node], []);
  return { routes: [...found.values()], unreadable };
}
