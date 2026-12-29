import { hideSecrets, isOdd, looksSecret, printable } from '../protocol.js';
import { type Backend, BACKEND_LIMITS as LIMITS, type BackendRoute, type Field } from './findings.js';

const isName = (text: string) =>
  text !== '' && text.length <= LIMITS.nameLength && !isOdd(text) && !looksSecret(text);
const isPath = (path: string) => path.length <= LIMITS.pathLength && !isOdd(path);
const names = (list: Iterable<string>) => [...new Set(list)].filter(isName).slice(0, LIMITS.names);
const fields = (list: Field[] | null) =>
  list && list.filter(({ name }) => isName(name)).slice(0, LIMITS.names);

const route = (found: BackendRoute): BackendRoute => ({
  method: found.method,
  path: hideSecrets(found.path),
  at: hideSecrets(found.at),
  does: found.does && isName(found.does) ? found.does : null,
  body: fields(found.body),
  query: fields(found.query),
  gives: found.gives && names(found.gives),
  errors: names(found.errors),
  reads: names(found.reads),
  writes: names(found.writes),
  services: names(found.services),
});

/** A sentence of the app, in one line. Null when something in it must not leave the app. */
function sentence(text: string | null): string | null {
  const line = printable(text ?? '').trim();
  if (line === '' || isOdd(line) || looksSecret(line)) return null;
  if (line.length <= LIMITS.messageLength) return line;
  // Never through the middle of an emoji: half of one can't be saved.
  return `${line.slice(0, LIMITS.messageLength - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * Leaves out what FlowCore would refuse: what looks like a secret, text that nobody can read, and more
 * than fits. So one odd name never costs all the rest.
 */
export function clean(found: Backend): Backend {
  // Room for the names of the parts themselves.
  let left = LIMITS.bytes - 1_024;
  const fitting = <Entry>(list: Entry[], most: number) =>
    list.slice(0, most).filter((entry) => {
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes > left) return false;
      left -= bytes;
      return true;
    });

  const services = fitting(names(found.services), LIMITS.names);
  const routes = fitting(
    found.routes.map(route).filter(({ path, at }) => isPath(path) && isPath(at)),
    LIMITS.routes,
  );
  const version = found.framework?.version;
  const unread = found.unreadableRoutes + found.routes.length - routes.length;
  return {
    name: found.name && isName(found.name) ? found.name : null,
    framework: found.framework && { name: 'express', version: version && isName(version) ? version : null },
    files: found.files,
    routes,
    unreadableRoutes: Math.min(unread, LIMITS.routes),
    errors: fitting(
      found.errors
        .filter(({ name }) => isName(name))
        .map(({ name, status, message }) => ({ name, status, message: sentence(message) })),
      LIMITS.entries,
    ),
    tables: fitting(
      found.tables
        .filter(({ name }) => isName(name))
        .map((table) => ({ ...table, columns: names(table.columns) })),
      LIMITS.entries,
    ),
    states: fitting(
      found.states
        .filter(({ table, column }) => isName(table) && isName(column))
        .map((state) => ({ ...state, values: names(state.values) })),
      LIMITS.entries,
    ),
    services,
    jobs: fitting(
      found.jobs
        .map(({ schedule, path }) => ({ schedule, path: path && hideSecrets(path) }))
        .filter(
          ({ schedule, path }) =>
            isName(schedule) && (path === null || (path.startsWith('/') && isPath(path))),
        ),
      LIMITS.names,
    ),
  };
}
