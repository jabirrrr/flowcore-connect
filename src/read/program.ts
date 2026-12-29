import { type ParserOptions, parse } from '@babel/parser';
import type * as t from '@babel/types';
import { BACKEND_LIMITS, type SourceFile } from './findings.js';

export type Node = t.Node;
export type Fn =
  t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | t.ObjectMethod | t.ClassMethod;

/** What a name stands for. `property`: taken out of the value, as in `const { a } = value` or `const [a] = value`. */
type Binding =
  | { kind: 'value'; node: Node; property?: string | undefined }
  | { kind: 'element'; of: Node }
  | { kind: 'param'; fn: Fn; index: number; property?: string | undefined }
  | { kind: 'import'; from: string; name: string };

type Export = { node: Node } | { from: string; name: string };

export interface Module {
  path: string;
  program: t.Program;
  names: Map<Node, Map<string, Binding>>;
  exports: Map<string, Export>;
  /** From `export * from`. */
  stars: string[];
  imports: Set<string>;
  calls: t.CallExpression[];
  functions: Fn[];
  objects: t.ObjectExpression[];
}

/** A piece of code, and the file it is in. A whole file stands for everything that it exports. */
export interface Value {
  module: Module;
  node: Node;
}

export interface Caller {
  module: Module;
  call: t.CallExpression;
}

const SKIPPED = new Set(['loc', 'start', 'end', 'range', 'extra', 'errors', 'comments', 'tokens']);
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

const known = new WeakMap<Node, Node[]>();

export function children(node: Node): readonly Node[] {
  const before = known.get(node);
  if (before) return before;
  const found: Node[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED.has(key) || key.endsWith('Comments')) continue;
    if (isNode(value)) found.push(value);
    else if (Array.isArray(value)) for (const item of value) if (isNode(item)) found.push(item);
  }
  known.set(node, found);
  return found;
}

/** Every piece of code in this one, itself included, in the order of the file. */
export function* inside(node: Node, enter: (node: Node) => boolean = () => true): Generator<Node> {
  const open = [node];
  for (let next = open.pop(); next; next = open.pop()) {
    yield next;
    if (next !== node && !enter(next)) continue;
    const parts = children(next);
    for (let at = parts.length - 1; at >= 0; at--) open.push(parts[at]!);
  }
}

export const isFn = (node: Node | null | undefined): node is Fn =>
  node != null &&
  /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod)$/.test(
    node.type,
  );

/** The name after the dot, or in the brackets when it is written out there. */
export function keyOf(node: Node): string | undefined {
  const { key, computed } =
    node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
      ? { key: node.property, computed: node.computed }
      : (node as { key?: Node; computed?: boolean });
  if (key?.type === 'StringLiteral') return key.value;
  return key?.type === 'Identifier' && !computed ? key.name : undefined;
}
export const isMember = (node: Node | null | undefined): node is t.MemberExpression =>
  node?.type === 'MemberExpression' || node?.type === 'OptionalMemberExpression';
export const isCall = (node: Node | null | undefined): node is t.CallExpression =>
  node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression';

/** Without what TypeScript, brackets and `await` put around it. */
export function bare(node: Node): Node {
  for (let at = node; ;) {
    if (/^(TS(As|Satisfies|NonNull)Expression|TSTypeAssertion|ParenthesizedExpression)$/.test(at.type)) {
      at = (at as t.TSAsExpression).expression;
    } else if (at.type === 'AwaitExpression') at = at.argument;
    else return at;
  }
}

const EXTENSIONS = ['.ts', '.js', '.mjs', '.cjs', '.mts', '.cts'];
const isScript = (path: string) => /\.[cm]?[jt]s$/.test(path) && !path.endsWith('.d.ts');
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

const OPTIONS: ParserOptions = {
  sourceType: 'unambiguous',
  errorRecovery: true,
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
  allowUndeclaredExports: true,
};

/** The source files of a backend, parsed when they are needed. Nothing in them is ever run. */
export class Program {
  readonly #texts: Map<string, string>;
  readonly #modules = new Map<string, Module | null>();
  readonly #parents = new WeakMap<Node, Node>();
  readonly #aliases: [start: string, folder: string][] = [];
  readonly #places = new Map<string, string | undefined>();
  readonly #resolved = new Map<Node, Value | undefined>();
  readonly #resolving = new Set<Node>();
  /** The texts of a piece of code, one entry for each depth at which somebody asked. */
  readonly #written = new Map<Node, (string[] | undefined)[]>();
  /** The names that are looked up in a piece of code right now. */
  readonly #asked = new Map<Node, Set<string>>();
  /** While the callers are listed, nobody can ask for them. */
  #listing = false;
  #callers: Map<Node, Caller[]> | undefined;

  constructor(files: readonly SourceFile[]) {
    this.#texts = new Map(files.filter(({ path }) => isScript(path)).map(({ path, text }) => [path, text]));
    const config = files.find(({ path }) => path === 'tsconfig.json')?.text ?? '';
    for (const [, name = '', folder = ''] of config.matchAll(/"([^"]+)\/\*"\s*:\s*\[\s*"([^"]+)\/\*"/g)) {
      this.#aliases.push([`${name}/`, `${folder}/`]);
    }
  }

  /** Reads the files that mention a word, and all that they import. */
  open(word: RegExp): Module[] {
    const waiting = [...this.#texts].filter(([, text]) => word.test(text)).map(([path]) => path);
    const found = new Set<Module>();
    for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
      const module = this.#module(path);
      if (!module || found.has(module)) continue;
      found.add(module);
      for (const from of module.imports) {
        const target = this.#locate(module, from);
        if (target) waiting.push(target);
      }
    }
    return [...found];
  }

  get opened(): Module[] {
    return [...this.#modules.values()].filter((module) => module !== null);
  }

  parent(node: Node): Node | undefined {
    return this.#parents.get(node);
  }

  /** The nearest piece of code around this one that fits. */
  around(node: Node, fits: (node: Node) => boolean): Node | undefined {
    let at = this.parent(node);
    while (at && !fits(at)) at = this.parent(at);
    return at;
  }

  #locate(from: Module, name: string): string | undefined {
    const place = `${folderOf(from.path)} ${name}`;
    if (!this.#places.has(place)) this.#places.set(place, this.#find(from, name));
    return this.#places.get(place);
  }

  #find(from: Module, name: string): string | undefined {
    const alias = this.#aliases.find(([start]) => name.startsWith(start));
    if (!alias && !name.startsWith('.')) return undefined;
    const path = normalize(alias ? alias[1] + name.slice(alias[0].length) : folderOf(from.path) + name);
    const stem = path.replace(/\.[cm]?js$/, '');
    return [
      path,
      ...EXTENSIONS.map((extension) => stem + extension),
      ...EXTENSIONS.map((extension) => path + extension),
      ...EXTENSIONS.map((extension) => normalize(`${path}/index${extension}`)),
    ].find((candidate) => this.#texts.has(candidate));
  }

  #module(path: string): Module | undefined {
    const known = this.#modules.get(path);
    if (known !== undefined) return known ?? undefined;
    let module: Module | null = null;
    try {
      const typed = /\.[cm]?ts$/.test(path);
      const { program } = parse(this.#texts.get(path)!, {
        ...OPTIONS,
        plugins: typed ? ['typescript', 'decorators'] : ['jsx', 'decorators'],
      });
      module = this.#index(path, program);
    } catch {
      // Not valid code. The other files can still be read.
    }
    this.#modules.set(path, module);
    this.#callers = undefined;
    this.#resolved.clear();
    this.#written.clear();
    return module ?? undefined;
  }

  /** Goes through a file once, and notes every name, export and call. */
  #index(path: string, program: t.Program): Module {
    const module: Module = {
      path,
      program,
      names: new Map([[program, new Map()]]),
      exports: new Map(),
      stars: [],
      imports: new Set(),
      calls: [],
      functions: [],
      objects: [],
    };
    const declare = (scope: Node, name: string, binding: Binding) => {
      let names = module.names.get(scope);
      if (!names) module.names.set(scope, (names = new Map()));
      names.set(name, binding);
    };
    const pattern = (scope: Node, target: Node | null | undefined, make: (property?: string) => Binding) => {
      if (target?.type === 'AssignmentPattern') pattern(scope, target.left, make);
      else if (target?.type === 'TSParameterProperty') pattern(scope, target.parameter, make);
      else if (target?.type === 'Identifier') declare(scope, target.name, make());
      else if (target?.type === 'ObjectPattern') {
        for (const property of target.properties) {
          const name = property.type === 'ObjectProperty' ? keyOf(property) : undefined;
          const value = property.type === 'ObjectProperty' ? property.value : property.argument;
          const inner = value.type === 'AssignmentPattern' ? value.left : value;
          if (inner.type === 'Identifier') declare(scope, inner.name, make(name ?? '...'));
        }
      } else if (target?.type === 'ArrayPattern') {
        target.elements.forEach((item, index) => {
          if (item?.type === 'Identifier') declare(scope, item.name, make(String(index)));
        });
      }
    };

    const visit = (node: Node, scope: Node) => {
      let inner = scope;
      if (isFn(node)) {
        module.functions.push(node);
        if (node.type === 'FunctionDeclaration' && node.id)
          declare(scope, node.id.name, { kind: 'value', node });
        inner = node;
        node.params.forEach((parameter, index) =>
          pattern(node, parameter, (property) => ({ kind: 'param', fn: node, index, property })),
        );
      } else if (/^(BlockStatement|For(Of|In)?Statement|CatchClause|SwitchStatement)$/.test(node.type)) {
        inner = node;
      }
      switch (node.type) {
        case 'ClassDeclaration':
          if (node.id) declare(scope, node.id.name, { kind: 'value', node });
          break;
        case 'VariableDeclarator': {
          const loop = this.around(node, () => true);
          const around = loop && this.parent(loop);
          const from = node.init;
          if (from) pattern(scope, node.id, (property) => ({ kind: 'value', node: from, property }));
          else if (around?.type === 'ForOfStatement')
            pattern(scope, node.id, () => ({ kind: 'element', of: around.right }));
          break;
        }
        case 'ImportDeclaration':
          module.imports.add(node.source.value);
          for (const item of node.specifiers) {
            const name =
              item.type === 'ImportDefaultSpecifier'
                ? 'default'
                : item.type === 'ImportNamespaceSpecifier'
                  ? '*'
                  : item.imported.type === 'Identifier'
                    ? item.imported.name
                    : item.imported.value;
            declare(program, item.local.name, { kind: 'import', from: node.source.value, name });
          }
          break;
        case 'ExportAllDeclaration':
          module.imports.add(node.source.value);
          module.stars.push(node.source.value);
          break;
        case 'ExportNamedDeclaration': {
          const { declaration, source } = node;
          if (source) module.imports.add(source.value);
          if (declaration?.type === 'VariableDeclaration') {
            for (const { id } of declaration.declarations)
              if (id.type === 'Identifier') module.exports.set(id.name, { node: id });
          } else if (declaration && 'id' in declaration && declaration.id?.type === 'Identifier') {
            module.exports.set(declaration.id.name, { node: declaration });
          }
          for (const item of node.specifiers) {
            const name = item.exported.type === 'Identifier' ? item.exported.name : item.exported.value;
            if (item.type === 'ExportNamespaceSpecifier')
              module.exports.set(name, { from: source!.value, name: '*' });
            else if (item.type === 'ExportSpecifier')
              module.exports.set(
                name,
                source ? { from: source.value, name: item.local.name } : { node: item.local },
              );
          }
          break;
        }
        case 'ExportDefaultDeclaration':
          module.exports.set('default', { node: node.declaration });
          break;
        case 'AssignmentExpression': {
          // module.exports = …, module.exports.name = …, exports.name = …
          if (!isMember(node.left)) break;
          const { object } = node.left;
          const name = keyOf(node.left);
          const whole = isMember(object)
            ? object.object.type === 'Identifier' &&
              object.object.name === 'module' &&
              keyOf(object) === 'exports'
            : object.type === 'Identifier' && object.name === 'exports';
          if (whole && name) module.exports.set(name, { node: node.right });
          else if (object.type === 'Identifier' && object.name === 'module' && name === 'exports')
            module.exports.set('=', { node: node.right });
          break;
        }
        case 'CallExpression':
        case 'OptionalCallExpression': {
          module.calls.push(node as t.CallExpression);
          const from = requested(node as t.CallExpression);
          if (from) module.imports.add(from);
          break;
        }
        case 'ObjectExpression':
          module.objects.push(node);
          break;
      }
      for (const child of children(node)) {
        this.#parents.set(child, node);
        visit(child, inner);
      }
    };
    visit(program, program);
    return module;
  }

  binding(module: Module, name: Node): Binding | undefined {
    if (name.type !== 'Identifier') return undefined;
    for (let at: Node | undefined = name; at; at = this.parent(at)) {
      const found = module.names.get(at)?.get(name.name);
      if (found) return found;
    }
    return undefined;
  }

  /** What this code stands for, followed through names, files, objects and classes. */
  resolve(module: Module, code: Node): Value | undefined {
    const node = bare(code);
    // Only a whole answer is kept, not one that was cut short because the code goes round in a circle.
    const whole = this.#resolving.size === 0 && !this.#listing;
    if (whole && this.#resolved.has(node)) return this.#resolved.get(node);
    const found = this.#follow(module, node);
    if (whole) this.#resolved.set(node, found);
    return found;
  }

  #follow(module: Module, node: Node): Value | undefined {
    if (this.#resolving.has(node) || this.#resolving.size > 200) return undefined;
    this.#resolving.add(node);
    try {
      if (node.type === 'Identifier') {
        const found = this.binding(module, node);
        if (found?.kind === 'value') {
          if (found.property === undefined) return this.resolve(module, found.node);
          return this.member(this.resolve(module, found.node), found.property);
        }
        if (found?.kind === 'import') return this.#imported(module, found.from, found.name);
        // Handed over by the only place that calls this function: createRouter({ db })
        const [caller, another] = found?.kind === 'param' && !this.#listing ? this.callers(found.fn) : [];
        const given = found?.kind === 'param' && !another ? caller?.call.arguments[found.index] : undefined;
        if (!given || found?.kind !== 'param') return undefined;
        const value = this.resolve(caller!.module, given);
        return found.property === undefined ? value : this.member(value, found.property);
      }
      if (isMember(node)) {
        const name = keyOf(node);
        if (!name) return undefined;
        if (node.object.type === 'ThisExpression') return this.#ofThis(module, node, name);
        return this.member(this.resolve(module, node.object), name);
      }
      if (isCall(node)) {
        const from = requested(node);
        if (from) return this.#imported(module, from, node.callee.type === 'Import' ? '*' : '=');
        if (isMember(node.callee) && keyOf(node.callee) === 'bind')
          return this.resolve(module, node.callee.object);
      }
      return { module, node };
    } finally {
      this.#resolving.delete(node);
    }
  }

  /** The function behind this code, if there is one. */
  function(module: Module, code: Node): (Value & { node: Fn }) | undefined {
    const found = this.resolve(module, code);
    return found && isFn(found.node) ? (found as Value & { node: Fn }) : undefined;
  }

  #imported(from: Module, name: string, wanted: string): Value | undefined {
    const path = this.#locate(from, name);
    const module = path === undefined ? undefined : this.#module(path);
    return module && this.#exported(module, wanted);
  }

  #exported(module: Module, name: string, seen: Module[] = []): Value | undefined {
    const follow = (found: Export | undefined): Value | undefined =>
      found &&
      ('node' in found ? this.#declared(module, found.node) : this.#imported(module, found.from, found.name));
    const whole = module.exports.get('=');
    if (name === '=' || name === '*' || (name === 'default' && !module.exports.has('default'))) {
      return whole ? follow(whole) : { module, node: module.program };
    }
    const own = module.exports.get(name);
    if (own) return follow(own);
    if (whole) return this.member(follow(whole), name);
    for (const star of module.stars) {
      const path = this.#locate(module, star);
      const target = path === undefined ? undefined : this.#module(path);
      if (!target || seen.includes(target)) continue;
      const found = this.#exported(target, name, [...seen, module]);
      if (found) return found;
    }
    return undefined;
  }

  #declared(module: Module, node: Node): Value | undefined {
    return isFn(node) || node.type === 'ClassDeclaration' ? { module, node } : this.resolve(module, node);
  }

  /** `value.name` */
  member(value: Value | undefined, name: string): Value | undefined {
    if (!value) return undefined;
    // const all = { ...all } never ends.
    const names = this.#asked.get(value.node) ?? new Set();
    if (names.has(name) || this.#asked.size > 200) return undefined;
    this.#asked.set(value.node, names.add(name));
    try {
      return this.#part(value, name);
    } finally {
      names.delete(name);
      if (names.size === 0) this.#asked.delete(value.node);
    }
  }

  #part({ module, node }: Value, name: string): Value | undefined {
    if (node.type === 'Program') return this.#exported(module, name);
    if (node.type === 'ObjectExpression') {
      for (const property of [...node.properties].reverse()) {
        if (property.type === 'SpreadElement') {
          const found = this.member(this.resolve(module, property.argument), name);
          if (found) return found;
        } else if (keyOf(property) === name) {
          return property.type === 'ObjectMethod'
            ? { module, node: property }
            : this.resolve(module, property.value);
        }
      }
      return undefined;
    }
    if (node.type === 'NewExpression') {
      const made = this.resolve(module, node.callee);
      return made && isClass(made.node) ? this.#ofClass(made.module, made.node, name) : undefined;
    }
    if (isClass(node)) return this.#ofClass(module, node, name);
    if (isCall(node)) {
      const maker = this.function(module, node.callee);
      for (const returned of maker ? this.returned(maker) : []) {
        const found = this.member(this.resolve(maker!.module, returned), name);
        if (found) return found;
      }
    }
    return undefined;
  }

  #ofThis(module: Module, node: Node, name: string): Value | undefined {
    const owner = this.around(node, isClass);
    return owner && this.#ofClass(module, owner as t.ClassDeclaration, name);
  }

  #ofClass(module: Module, owner: t.ClassDeclaration, name: string): Value | undefined {
    for (const item of owner.body.body) {
      if (item.type === 'ClassMethod' && keyOf(item) === name) return { module, node: item };
      if (item.type === 'ClassProperty' && keyOf(item) === name) {
        if (item.value) return this.resolve(module, item.value);
      }
    }
    const maker = owner.body.body.find(
      (item) => item.type === 'ClassMethod' && item.kind === 'constructor',
    ) as t.ClassMethod | undefined;
    // constructor() { this.name = … }
    for (const node of maker ? inside(maker.body) : []) {
      if (
        node.type === 'AssignmentExpression' &&
        isMember(node.left) &&
        node.left.object.type === 'ThisExpression' &&
        keyOf(node.left) === name
      ) {
        const found = this.resolve(module, node.right);
        if (found) return found;
        const typed = node.right.type === 'Identifier' ? this.binding(module, node.right) : undefined;
        if (typed?.kind === 'param') return this.#typed(module, maker!.params[typed.index]);
      }
    }
    // constructor(private name: Type) {}
    const given = maker?.params.find(
      (item) =>
        item.type === 'TSParameterProperty' &&
        item.parameter.type === 'Identifier' &&
        item.parameter.name === name,
    );
    if (given?.type === 'TSParameterProperty') return this.#typed(module, given.parameter);
    const above = owner.superClass && this.resolve(module, owner.superClass);
    return above && isClass(above.node) ? this.#ofClass(above.module, above.node, name) : undefined;
  }

  /** An object of the class that a parameter is typed with. */
  #typed(module: Module, parameter: Node | undefined): Value | undefined {
    const type = (parameter as t.Identifier | undefined)?.typeAnnotation;
    if (type?.type !== 'TSTypeAnnotation' || type.typeAnnotation.type !== 'TSTypeReference') return undefined;
    return this.resolve(module, type.typeAnnotation.typeName);
  }

  /** What a function gives back, as written there. */
  returned({ node }: { node: Fn }): Node[] {
    if (node.type === 'ArrowFunctionExpression' && node.body.type !== 'BlockStatement') return [node.body];
    const found: Node[] = [];
    for (const item of inside(node.body, (child) => !isFn(child)))
      if (item.type === 'ReturnStatement' && item.argument) found.push(item.argument);
    return found;
  }

  /** Every call of a function, in the files that are open. */
  callers(fn: Node): readonly Caller[] {
    if (!this.#callers) {
      const callers = new Map<Node, Caller[]>();
      this.#listing = true;
      for (const module of this.opened) {
        for (const call of module.calls) {
          const target = this.function(module, call.callee)?.node;
          if (!target) continue;
          const list = callers.get(target);
          if (list) list.push({ module, call });
          else callers.set(target, [{ module, call }]);
        }
      }
      this.#listing = false;
      this.#callers = callers;
    }
    return this.#callers.get(fn) ?? [];
  }

  /** The package that this code comes from, and the name of the export: `default` for the whole of it. */
  external(module: Module, code: Node): { from: string; name: string } | undefined {
    const node = bare(code);
    if (isCall(node)) {
      const from = requested(node);
      return from && !from.startsWith('.') ? { from, name: 'default' } : undefined;
    }
    if (isMember(node)) {
      const whole = this.external(module, node.object);
      const name = keyOf(node);
      return whole && name && /^(default|\*)$/.test(whole.name) ? { from: whole.from, name } : undefined;
    }
    const found = this.binding(module, node);
    if (found?.kind === 'import' && !this.#locate(module, found.from))
      return { from: found.from, name: found.name };
    if (found?.kind !== 'value') return undefined;
    const whole = this.external(module, found.node);
    return whole && found.property !== undefined ? { from: whole.from, name: found.property } : whole;
  }

  /**
   * The texts that this code can be: more than one in a loop, undefined if that is only known at run time,
   * or longer than any address.
   */
  texts(module: Module, code: Node, depth = 0): string[] | undefined {
    if (depth > 8) return undefined;
    const node = bare(code);
    const known = this.#written.get(node) ?? [];
    if (!(depth in known)) {
      known[depth] = this.#textsOf(module, node, depth);
      this.#written.set(node, known);
    }
    return known[depth];
  }

  #textsOf(module: Module, node: Node, depth: number): string[] | undefined {
    const next = (part: Node, where = module) => this.texts(where, part, depth + 1);
    // Short pieces can add up to more than the memory holds, so this stops as soon as it is too much.
    const fits = (text: string) => text.length <= BACKEND_LIMITS.pathLength;
    const together = (parts: (string[] | undefined)[]): string[] | undefined => {
      let all: string[] = [''];
      for (const part of parts) {
        if (!part || all.length * part.length > 1_000) return undefined;
        all = all.flatMap((start) => part.map((end) => start + end));
        if (!all.every(fits)) return undefined;
      }
      return all;
    };
    if (node.type === 'StringLiteral') return fits(node.value) ? [node.value] : undefined;
    if (node.type === 'TemplateLiteral')
      return together(
        node.quasis.flatMap(({ value }, index) => {
          const expression = node.expressions[index];
          return [[value.cooked ?? value.raw], ...(expression ? [next(expression)] : [])];
        }),
      );
    if (node.type === 'BinaryExpression' && node.operator === '+')
      return together([next(node.left), next(node.right)]);
    if (node.type === 'LogicalExpression') return next(node.right) ?? next(node.left);
    if (node.type === 'Identifier') {
      const found = this.binding(module, node);
      if (found?.kind === 'element') return this.list(module, found.of)?.flatMap((item) => next(item) ?? []);
      if (found?.kind === 'param' && found.property === undefined) {
        // ['a', 'b'].forEach((name) => …), or a function that gets the text
        const call = this.parent(found.fn);
        if (isCall(call) && isMember(call.callee) && /^(forEach|map)$/.test(keyOf(call.callee) ?? ''))
          return found.index === 0
            ? this.list(module, call.callee.object)?.flatMap((item) => next(item) ?? [])
            : undefined;
        const given = this.callers(found.fn).flatMap(({ module: from, call: { arguments: values } }) =>
          values[found.index] ? (next(values[found.index]!, from) ?? []) : [],
        );
        return given.length > 0 ? given : undefined;
      }
    }
    const found = this.resolve(module, node);
    return found && found.node !== node ? next(found.node, found.module) : undefined;
  }

  /** The parts of a list that is written out in the code. */
  list(module: Module, code: Node): Node[] | undefined {
    const found = this.resolve(module, code);
    if (found?.node.type !== 'ArrayExpression' || found.module !== module) return undefined;
    return found.node.elements.filter((item) => item !== null);
  }
}

export const isClass = (node: Node): node is t.ClassDeclaration =>
  node.type === 'ClassDeclaration' || node.type === 'ClassExpression';

/** What `require('x')` or `import('x')` asks for. */
function requested({ callee, arguments: [first] }: t.CallExpression): string | undefined {
  const asks = callee.type === 'Import' || (callee.type === 'Identifier' && callee.name === 'require');
  return asks && first?.type === 'StringLiteral' ? first.value : undefined;
}

export const lineOf = ({ module, node }: Value): string => `${module.path}:${node.loc?.start.line ?? 1}`;
