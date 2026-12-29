import type { SourceFile, States, Table } from './findings.js';
import { bare, inside, isCall, isMember, keyOf, type Module, type Node, type Program } from './program.js';

const NAME = '(?:ONLY\\s+)?(?:["`[]?\\w+["`\\]]?\\.)?["`[]?(\\w+)["`\\]]?';
const quoted = (text: string) =>
  [...text.matchAll(/'([^']*(?:''[^']*)*)'/g)].map(([, value = '']) => value.replaceAll("''", "'"));
/** One or more words in quotes: 'a', 'b'. PostgreSQL adds a type to each when it writes them back. */
const WORDS = "'[^']*(?:''[^']*)*'(?:::[\\w ]+)?";
const LIST = `(${WORDS}(?: ?, ?${WORDS})*)`;
/** status IN ('a', 'b'), or as PostgreSQL writes it back: status = ANY (ARRAY['a', 'b']) */
const CHECK = new RegExp(
  `CHECK ?\\( ?\\(*["\`]?(\\w+)["\`]?\\)?(?:::\\w+)? ?(?:IN ?\\(|= ?ANY ?\\(+ ?ARRAY ?\\[) ?${LIST} ?[)\\]]`,
  'gi',
);
const NO_COLUMN = /^(primary|foreign|unique|constraint|check|exclude|key|index|fulltext|like|period)$/i;

/** Cuts at commas that aren't inside brackets or quotes. */
function parts(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const character = text[at]!;
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === "'" || character === '"' || character === '`') quote = character;
    else if (character === '(') depth++;
    else if (character === ')') depth--;
    else if (character === ',' && depth === 0) {
      found.push(text.slice(from, at));
      from = at + 1;
    }
  }
  return [...found, text.slice(from)].map((part) => part.trim()).filter(Boolean);
}

/** Where each bracket that opens is closed again. Those that never are, are left out. */
function brackets(text: string): Map<number, number> {
  const closed = new Map<number, number>();
  const open: number[] = [];
  for (let at = 0; at < text.length; at++) {
    if (text[at] === '(') open.push(at);
    else if (text[at] === ')' && open.length > 0) closed.set(open.pop()!, at);
  }
  return closed;
}

/** SQL without comments, and with single spaces only. No pattern has to try a long run of them twice. */
function plain(sql: string): string {
  const text = sql.replace(/--.*$/gm, '');
  let kept = '';
  let from = 0;
  for (let open = text.indexOf('/*'); open >= 0; open = text.indexOf('/*', from)) {
    const end = text.indexOf('*/', open + 2);
    if (end < 0) break;
    kept += text.slice(from, open);
    from = end + 2;
  }
  return (kept + text.slice(from)).replace(/\s+/g, ' ');
}

/** SQL that is written in the code, such as the CREATE TABLE at the start of a small app. */
export const sqlInCode = (modules: readonly Module[]): SourceFile[] =>
  modules.flatMap(({ path, program }) =>
    [...inside(program)].flatMap((node) => {
      const text =
        node.type === 'StringLiteral'
          ? node.value
          : node.type === 'TemplateLiteral'
            ? node.quasis.map(({ value }) => value.raw).join('')
            : '';
      return /\b(CREATE|ALTER)\s+TABLE\b/i.test(text) ? [{ path: `${path}.sql`, text }] : [];
    }),
  );

/** Tables that are made by code: mongoose models, and migrations written with knex. */
export function tablesInCode(
  program: Program,
  modules: readonly Module[],
): { tables: Table[]; states: States[] } {
  const tables = new Map<string, Set<string>>();
  const states: States[] = [];
  const words = (module: Module, node: Node | undefined) => {
    const list = node && program.resolve(module, node);
    return list?.node.type === 'ArrayExpression'
      ? list.node.elements.flatMap((item) => (item?.type === 'StringLiteral' ? [item.value] : []))
      : [];
  };
  for (const module of modules) {
    for (const call of module.calls) {
      const model = modelMadeBy(program, module, call);
      if (model) {
        const schema = call.arguments[1] && program.resolve(module, call.arguments[1]);
        const made = schema?.node.type === 'NewExpression' ? schema.node.arguments[0] : schema?.node;
        const shape = made && program.resolve(schema!.module, made);
        if (shape?.node.type !== 'ObjectExpression') continue;
        const columns = shape.node.properties.flatMap((property) => keyOf(property) ?? []);
        tables.set(model, new Set(columns));
        for (const property of shape.node.properties) {
          if (property.type !== 'ObjectProperty') continue;
          const settings = program.resolve(shape.module, property.value);
          const allowed =
            settings?.node.type === 'ObjectExpression'
              ? settings.node.properties.find((item) => keyOf(item) === 'enum')
              : undefined;
          const values = allowed?.type === 'ObjectProperty' ? words(settings!.module, allowed.value) : [];
          if (values.length > 0) states.push({ table: model, column: keyOf(property)!, values });
        }
        continue;
      }
      if (
        !isMember(call.callee) ||
        !/^(createTable|createTableIfNotExists|alterTable|table)$/.test(keyOf(call.callee) ?? '')
      )
        continue;
      const [first, build] = call.arguments;
      const [table] = (first && program.texts(module, first)) ?? [];
      const builder = build && program.function(module, build);
      const [parameter] = builder?.node.params ?? [];
      if (!table || !builder || parameter?.type !== 'Identifier') continue;
      const columns = tables.get(table) ?? new Set<string>();
      tables.set(table, columns);
      for (const node of inside(builder.node.body)) {
        if (!isCall(node) || !isMember(node.callee)) continue;
        const { object } = node.callee;
        if (object.type !== 'Identifier' || object.name !== parameter.name) continue;
        const type = keyOf(node.callee) ?? '';
        const [column, ...others] = node.arguments;
        if (/^(foreign|index|unique|primary|drop\w*|check\w*|rename\w*|comment)$/.test(type)) continue;
        if (type === 'timestamps') for (const name of ['created_at', 'updated_at']) columns.add(name);
        else if (column?.type === 'StringLiteral') {
          columns.add(column.value);
          const values = /^enu/.test(type) ? words(builder.module, others[0]) : [];
          if (values.length > 0) states.push({ table, column: column.value, values });
        } else if (/^(increments|bigIncrements)$/.test(type)) columns.add('id');
      }
    }
  }
  return { tables: [...tables].map(([name, columns]) => ({ name, columns: [...columns] })), states };
}

/** The name in `mongoose.model('Order', schema)`. */
export function modelMadeBy(program: Program, module: Module, code: Node): string | undefined {
  const node = bare(code);
  if (!isCall(node)) return undefined;
  const [first] = node.arguments;
  const made = program.external(module, node.callee);
  return made?.from === 'mongoose' && made.name === 'model' && first?.type === 'StringLiteral'
    ? first.value
    : undefined;
}

/** Tables, and columns that only take certain words, from SQL files and Prisma schemas. */
export function findTables(files: readonly SourceFile[]): { tables: Table[]; states: States[] } {
  const tables = new Map<string, Set<string>>();
  /** The words of each column, under its table: a table with thousands of others is renamed at once. */
  const states = new Map<string, Map<string, string[]>>();
  const enums = new Map<string, string[]>();
  const typed: { table: string; column: string; type: string }[] = [];
  const state = (table: string, column: string, values: string[]) => {
    if (values.length === 0) return;
    const columns = states.get(table) ?? new Map<string, string[]>();
    states.set(table, columns.set(column, [...new Set(values)]));
  };
  const checks = (table: string, text: string) => {
    for (const [, column = '', list = ''] of text.matchAll(CHECK)) state(table, column, quoted(list));
  };
  const column = (table: string, text: string) => {
    const [, name = '', type = ''] = /^["`[]?(\w+)["`\]]?\s+["`]?(\w+)/.exec(text) ?? [];
    if (!name || NO_COLUMN.test(name)) return;
    tables.get(table)?.add(name);
    if (/^enum$/i.test(type)) state(table, name, quoted(/^[^(]*\(([^)]*)\)/.exec(text)?.[1] ?? ''));
    else typed.push({ table, column: name, type });
  };

  const sql = files.filter(({ path }) => path.endsWith('.sql')).sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const { text } of sql) {
    const script = plain(text);
    const closed = brackets(script);
    const words = new RegExp(
      [
        `CREATE\\s+(?:(?:UNLOGGED|TEMP|TEMPORARY)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s*\\(`,
        `ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${NAME}([^;]*)`,
        `DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${NAME}`,
        `CREATE\\s+TYPE\\s+${NAME}\\s+AS\\s+ENUM\\s*\\(\\s*${LIST}`,
      ].join('|'),
      'gi',
    );
    for (let match = words.exec(script); match; match = words.exec(script)) {
      const [whole, created, altered, changes = '', dropped, type, values = ''] = match;
      if (created) {
        tables.set(created, new Set());
        const open = match.index + whole.length;
        const inner = script.slice(open, closed.get(open - 1) ?? open);
        for (const part of parts(inner)) column(created, part);
        checks(created, inner);
        // There is no table inside the brackets of another.
        words.lastIndex = open + inner.length;
      } else if (altered) {
        const renamed = new RegExp(`^\\s*RENAME\\s+TO\\s+${NAME}`, 'i').exec(changes)?.[1];
        if (renamed && tables.has(altered)) {
          const [columns, allowed] = [tables.get(altered)!, states.get(altered)];
          tables.delete(altered);
          states.delete(altered);
          tables.set(renamed, columns);
          if (allowed) states.set(renamed, allowed);
          continue;
        }
        for (const part of parts(changes)) {
          const added = /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)/i.exec(part)?.[1];
          const removed = /^DROP\s+(?:COLUMN\s+)(?:IF\s+EXISTS\s+)?["`]?(\w+)/i.exec(part)?.[1];
          if (added) column(altered, added);
          if (removed) {
            tables.get(altered)?.delete(removed);
            states.get(altered)?.delete(removed);
          }
        }
        checks(altered, changes);
      } else if (dropped) {
        tables.delete(dropped);
        states.delete(dropped);
      } else if (type) enums.set(type, quoted(values));
    }
  }

  for (const { text } of files.filter(({ path }) => path.endsWith('.prisma'))) {
    // Prisma wants each field on a line of its own, and the closing bracket too.
    const blocks = { enum: new Map<string, string[]>(), model: new Map<string, string[]>() };
    let lines: string[] | undefined;
    for (const line of text.split('\n').map((written) => written.trim())) {
      const [, kind, name = ''] = /^(enum|model)\s+(\w+)\s*\{/.exec(line) ?? [];
      if (kind) blocks[kind as 'enum' | 'model'].set(name, (lines = []));
      else if (line.startsWith('}')) lines = undefined;
      else lines?.push(line);
    }
    for (const [name, values] of blocks.enum)
      enums.set(
        name,
        values.flatMap((line) => /^\w+/.exec(line)?.[0] ?? []),
      );
    for (const [name, fields] of blocks.model) {
      const columns = new Set<string>();
      tables.set(name, columns);
      for (const line of fields) {
        const [, field, type = ''] = /^(\w+)\s+(\w+)/.exec(line) ?? [];
        if (!field || blocks.model.has(type)) continue;
        columns.add(field);
        typed.push({ table: name, column: field, type });
      }
    }
  }
  for (const { table, column: name, type } of typed) state(table, name, enums.get(type) ?? []);

  return {
    tables: [...tables].map(([name, columns]) => ({ name, columns: [...columns] })),
    states: [...states].flatMap(([table, columns]) =>
      tables.has(table) ? [...columns].map(([column, values]) => ({ table, column, values })) : [],
    ),
  };
}

const NOT_A_TABLE =
  /^(set|select|where|only|lateral|unnest|values|generate_series|skip|nowait|of|the|this|a|an|your|all)$/i;

/** The names of what a SELECT, or a RETURNING at the end, gives. Undefined when that can't be told. */
export function columnsGiven(statement: string, tables: readonly Table[]): string[] | undefined {
  const text = statement.replace(/\s+/g, ' ').trim();
  const returning = /\bRETURNING (.+?);?$/i.exec(text)?.[1];
  const select = /^SELECT (?:DISTINCT )?(.+)$/i.exec(text)?.[1];
  if (!returning && !select) return undefined;
  let list = returning ?? '';
  if (!returning && select) {
    // Up to the FROM that belongs to this SELECT, not to one in brackets.
    let depth = 0;
    let end = select.length;
    for (let at = 0; at < select.length; at++) {
      if (select[at] === '(') depth++;
      else if (select[at] === ')') depth--;
      else if (depth === 0 && /^ FROM /i.test(select.slice(at, at + 6))) {
        end = at;
        break;
      }
    }
    list = select.slice(0, end);
  }
  const { reads, writes } = tablesIn(statement);
  const [only, second] = returning ? writes : reads;
  const names = parts(list).map((part) => {
    if (part === '*') return second ? undefined : tables.find(({ name }) => name === only)?.columns;
    const name = /(?:^|\s|\.)["`]?(\w+)["`]?$/.exec(part)?.[1];
    return name && !/\?$/.test(part) ? [name] : undefined;
  });
  return names.every((name) => name !== undefined) ? names.flat() : undefined;
}

/** The tables that a statement reads and changes. */
export function tablesIn(statement: string): { reads: string[]; writes: string[] } {
  if (!/\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO|JOIN|FROM)\b/i.test(statement))
    return { reads: [], writes: [] };
  const names = (words: string) =>
    [...statement.matchAll(new RegExp(`\\b(?:${words})\\s+${NAME}(?!\\s*\\()`, 'gi'))]
      .map(([, name = '']) => name)
      .filter((name) => !NOT_A_TABLE.test(name));
  const writes = [
    ...names('INSERT\\s+INTO|DELETE\\s+FROM|MERGE\\s+INTO|TRUNCATE(?:\\s+TABLE)?'),
    // Here a bracket can follow, and "FOR UPDATE" or "DO UPDATE SET" changes no table of its own.
    ...[...statement.matchAll(new RegExp(`\\bINSERT\\s+INTO\\s+${NAME}`, 'gi'))].map(([, name = '']) => name),
    ...[...statement.matchAll(new RegExp(`(?<!FOR\\s+|DO\\s+|ON\\s+)\\bUPDATE\\s+${NAME}`, 'gi'))].map(
      ([, name = '']) => name,
    ),
  ].filter((name) => !NOT_A_TABLE.test(name));
  const inWith = new Set(
    [
      ...statement.matchAll(
        /\b(\w+)\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(\s*(?:SELECT|INSERT|UPDATE|DELETE)/gi,
      ),
    ].map(([, name]) => name),
  );
  const removed = new Set(names('DELETE\\s+FROM'));
  const reads = names('FROM|JOIN').filter((name) => !inWith.has(name) && !removed.has(name));
  return { reads: [...new Set(reads)], writes: [...new Set(writes)] };
}
