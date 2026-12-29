import { hideSecrets, LIMITS, type Method, METHODS, type Route } from './protocol.js';

/** What this file reads of an Express app or router. Express keeps it to itself, so all of it may be missing. */
interface Layer {
  route?: { path?: unknown; methods?: Record<string, boolean> };
  handle?: unknown;
  name?: string;
  /** Express 5: what the app passed to `use`. */
  rawPath?: unknown;
  /** Express 4: the pattern made of it, and the names of its parameters. */
  regexp?: RegExp & { fast_slash?: boolean };
  keys?: { name: string | number }[];
  /** Express 5: mounted at the root. */
  slash?: boolean;
}
type WithStack = { stack: Layer[] };

export interface FoundRoutes {
  routes: Route[];
  unreadableRoutes: number;
}

const hasStack = (value: unknown): value is WithStack =>
  (typeof value === 'function' || (typeof value === 'object' && value !== null)) &&
  Array.isArray((value as Partial<WithStack>).stack);

/** The router of an Express app, or undefined for anything else. */
function routerOf(app: unknown): WithStack | undefined {
  if (typeof app !== 'function') return undefined;
  const { _router } = app as { _router?: unknown };
  if (hasStack(_router)) return _router; // Express 4. Its `router` throws when it is read.
  const { handle, set } = app as { handle?: unknown; set?: unknown };
  if (typeof handle !== 'function' || typeof set !== 'function') return hasStack(app) ? app : undefined;
  try {
    const { router } = app as { router?: unknown };
    return hasStack(router) ? router : undefined;
  } catch {
    return { stack: [] }; // Express 4 without any route yet.
  }
}

export const isExpressApp = (app: unknown): boolean => routerOf(app) !== undefined;

/**
 * Where a router is mounted: one or more addresses, or undefined when it can't be written down. Express 4
 * only keeps the pattern, so it is turned back, and checked against the pattern afterwards.
 */
function mountsOf(layer: Layer): string[] | undefined {
  if (layer.slash || layer.regexp?.fast_slash) return [''];
  if ('rawPath' in layer) {
    const paths = [layer.rawPath].flat(Infinity);
    return paths.every((path) => typeof path === 'string') ? (paths as string[]) : undefined;
  }
  const { regexp, keys = [] } = layer;
  if (!regexp) return undefined;
  let parameter = 0;
  const paths = regexp.source.split(/\|(?=\^)/).map((source) => {
    // What Express puts around the address. Anything else was written as a pattern by the app.
    const inner = /^\^(.*?)\\\/\?\(\?=\\\/\|\$\)$/.exec(source)?.[1];
    const path = inner
      ?.replace(/\(\?:(\\\/)?\([^()]+\)\)/g, (_, slash = '') => `${slash}:${keys[parameter++]?.name}`)
      .replace(/\\([/.\-_~])/g, '$1');
    return path && !/[\\()[\]?*+|^$]/.test(path) ? path : undefined;
  });
  const matches = (path?: string) =>
    ['x', '1'].some((value) => path && regexp.test(path.replace(/:\w+/g, value)));
  return parameter === keys.length && paths.every(matches) ? (paths as string[]) : undefined;
}

const join = (...parts: string[]) => {
  const path = parts
    .filter(Boolean)
    .map((part) => (part.startsWith('/') ? part : `/${part}`))
    .join('')
    .replace(/\/{2,}/g, '/');
  return path.length > 1 ? path.replace(/\/$/, '') : '/';
};

function methodsOf(methods: Record<string, boolean> = {}): Method[] {
  if (methods._all) return ['ALL'];
  const known = METHODS.filter((method) => methods[method.toLowerCase()]);
  return known.length === METHODS.length ? ['ALL'] : known;
}

/** Every route that an Express app has right now. Only reads: no handler is ever called. */
export function findRoutes(app: unknown): FoundRoutes {
  const found = new Map<string, Route>();
  let unreadable = 0;

  const read = ({ stack }: WithStack, prefixes: string[] | undefined, above: WithStack[]) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = [layer.route.path].flat(Infinity);
        const methods = methodsOf(layer.route.methods);
        for (const path of paths) {
          if (!prefixes || typeof path !== 'string' || methods.length === 0) {
            unreadable++;
            continue;
          }
          for (const prefix of prefixes) {
            const full = hideSecrets(join(prefix, path));
            if (full.length > LIMITS.pathLength) {
              unreadable++;
              continue;
            }
            for (const method of methods) found.set(`${full} ${method}`, { method, path: full });
          }
        }
      } else if (hasStack(layer.handle)) {
        if (above.includes(layer.handle)) continue;
        const mounts = mountsOf(layer);
        const inside = mounts && prefixes?.flatMap((prefix) => mounts.map((mount) => join(prefix, mount)));
        read(layer.handle, inside, [...above, layer.handle]);
      } else if (layer.name === 'mounted_app') {
        unreadable++; // An Express app inside this one. Express doesn't give it out.
      }
    }
  };

  const router = routerOf(app);
  if (!router) throw new TypeError('This is not an Express app');
  read(router, [''], [router]);
  const routes = [...found.values()];
  return {
    routes: routes.slice(0, LIMITS.routes),
    unreadableRoutes: Math.min(unreadable + Math.max(0, routes.length - LIMITS.routes), LIMITS.routes),
  };
}
