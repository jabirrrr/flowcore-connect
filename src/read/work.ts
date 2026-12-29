import type { BackendError, Field, Table } from './findings.js';
import { columnsGiven, modelMadeBy, tablesIn } from './data.js';
import { namesOf, schemaFields } from './fields.js';
import {
  bare,
  type Fn,
  inside,
  isCall,
  isClass,
  isFn,
  isMember,
  keyOf,
  type Module,
  type Node,
  type Program,
  type Value,
} from './program.js';
import type { FoundRoute } from './routes.js';

/** Packages that call an outside service, and the server behind each. */
const SERVICES: Record<string, string> = {
  stripe: 'api.stripe.com',
  razorpay: 'api.razorpay.com',
  twilio: 'api.twilio.com',
  resend: 'api.resend.com',
  postmark: 'api.postmarkapp.com',
  '@sendgrid/mail': 'api.sendgrid.com',
  openai: 'api.openai.com',
  '@anthropic-ai/sdk': 'api.anthropic.com',
  '@google/genai': 'generativelanguage.googleapis.com',
  '@google/generative-ai': 'generativelanguage.googleapis.com',
  '@slack/web-api': 'slack.com',
  '@octokit/rest': 'api.github.com',
  cloudinary: 'api.cloudinary.com',
};
/** An address up to its path: a name and password can stand in it, and the server comes last. */
const ADDRESS = /https?:\/\/([^\s/?#'"`\\]*)/gi;
/** What follows a colon is a port, or else a password, and then this is no server. */
const SERVER = /^[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,20}(?!\.?(?:[\w-]|:(?!\d{1,5}$)))/i;
const CALLS_OUT =
  /^(axios|got|node-fetch|undici|ky|superagent|needle|request|request-promise|https?|node:https?)$/;
/** ORDER_NOT_FOUND or order_not_found: a name for an error, not a sentence. */
const NAMED = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;
const WORD = /^[A-Z]{4,}$/;
const ERROR_CLASS = /(Error|Exception|Problem|Fault)$/;
/** What holds a sentence for people. A header or a setting next to it can hold anything. */
const SENTENCE_KEY = /^(message|msg|error|errors|description|title|text|details?|reason|hint|userMessage)$/;
const ERROR_KEY = /^(code|error|errorCode|error_code|type|reason|name)$/;
/** DB_PASSWORD, but not WRONG_PASSWORD: a setting among the errors, and its text can be a password. */
const SECRET =
  /(^|_)(PASS(WORD|WD|PHRASE|CODE)?|PWD|PHRASE|SECRET|TOKEN|KEY|PIN|SALT)S?(_(\d+|PROD\w*|DEV\w*|STAGING|TEST|LIVE|LOCAL|OLD|NEW))*$/i;
const COMPLAINT =
  /(^|_)(INVALID|WRONG|INCORRECT|BAD|WEAK|MALFORMED|MISSING|EMPTY|NO|NOT|WITHOUT|UNKNOWN|EXPIRED|REVOKED|DUPLICATE|SAME|USED|REUSED|UNSUPPORTED|UNAUTHORIZED|FORBIDDEN|DENIED|REJECTED|REQUIRES?|NEEDS?)_/i;
const isSetting = (name: string) => SECRET.test(name) && !COMPLAINT.test(name);
const HTTP_STATUS = (value: unknown): value is number =>
  typeof value === 'number' && value >= 400 && value <= 599;
const GUARD =
  /^(..?$|parse|validate|check|assert|require|ensure|verify|is[A-Z]|has[A-Z]|can[A-Z]|must[A-Z]|allow|wrap|async|to[A-Z]|log|now)|(Only|Allowed|Required)$/;

/** What is known about a value by its name. */
type Hints = Map<string, { type?: Field['type']; required?: boolean }>;

/** What one function does by itself, and which others it uses. */
interface Facts {
  uses: (Value & { node: Fn })[];
  reads: Set<string>;
  writes: Set<string>;
  errors: Set<string>;
  services: Set<string>;
}

/** `Number.isInteger` */
const callName = ({ callee }: { callee: Node }): string =>
  isMember(callee)
    ? `${(bare(callee.object) as { name?: string }).name ?? ''}.${keyOf(callee)}`
    : ((callee as { name?: string }).name ?? '');
const typeOf = ({ type }: Node): Field['type'] | undefined =>
  ({
    StringLiteral: 'string',
    NumericLiteral: 'number',
    BooleanLiteral: 'boolean',
    ArrayExpression: 'array',
  })[type as string] as Field['type'] | undefined;
const lower = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);
const READING = /^(find\w*|count\w*|aggregate|groupBy|exists|distinct|estimatedDocumentCount)$/;
const WRITING =
  /^(create\w*|update\w*|upsert\w*|delete\w*|insert\w*|replaceOne|bulkWrite|findOneAnd\w+|findByIdAnd\w+)$/;
/** In a query that is built step by step, as with knex. */
const BUILT_WRITING = /^(insert|update|delete|del|truncate|increment|decrement|upsert)$/;
/** What every text, list and buffer has. Asked of a body, it is no field. */
const BUILT_IN = /^(length|byteLength|size)$/;
/** What a schema of zod, yup or joi throws. */
const REFUSED = /^(ZodError|ValidationError|YupError)$/;

export class Work {
  readonly #program: Program;
  readonly #all: readonly Table[];
  readonly #tables: Set<string>;
  readonly #models: Map<string, string>;
  readonly #facts = new Map<Node, Facts>();
  readonly #makers = new Map<Node, boolean>();
  readonly #hinted = new Map<Node, Hints>();
  readonly #errors = new Map<string, BackendError>();
  /** Errors with more than one message. */
  readonly #varied = new Set<string>();
  readonly #refused: string[];

  constructor(program: Program, tables: readonly Table[]) {
    this.#program = program;
    this.#all = tables;
    this.#tables = new Set(tables.map(({ name }) => name));
    this.#models = new Map(tables.map(({ name }) => [lower(name), name]));
    this.#refused = this.#whenRefused();
  }

  /** The errors that the app answers with when a schema refuses the input: if (err instanceof ZodError) … */
  #whenRefused(): string[] {
    const found: string[] = [];
    for (const module of this.#program.opened)
      for (const fn of module.functions) {
        if (fn.params.length !== 4) continue;
        for (const node of inside(fn.body)) {
          if (node.type !== 'IfStatement') continue;
          const about = [...inside(node.test)].some(
            (part) =>
              (part.type === 'Identifier' && REFUSED.test(part.name)) ||
              (part.type === 'StringLiteral' && REFUSED.test(part.value)),
          );
          if (about)
            for (const part of inside(node.consequent)) found.push(this.#errorIn(module, part) ?? '');
        }
      }
    return found.filter(Boolean);
  }

  /** What the last function of a route does by itself. */
  own(route: FoundRoute): Facts[] {
    return this.functionsOf(route.place.module, route.handlers.at(-1)!).map((fn) => this.#of(fn));
  }

  /** Every function that can run for a route, the route's own first. */
  reach(route: FoundRoute): Facts[] {
    const seen = new Set<Node>();
    const found: Facts[] = [];
    let level = [
      ...route.handlers.flatMap((handler) => this.functionsOf(route.place.module, handler)),
      // With four parameters, it only runs after an error.
      ...route.before
        .flatMap(({ module, node }) => this.functionsOf(module, node))
        .filter(({ node }) => node.params.length < 4),
    ];
    for (let depth = 0; depth < 8 && level.length > 0; depth++) {
      const next: Facts['uses'] = [];
      for (const fn of level) {
        if (seen.has(fn.node)) continue;
        seen.add(fn.node);
        const facts = this.#of(fn);
        found.push(facts);
        next.push(...facts.uses);
      }
      level = next;
    }
    return found;
  }

  /** The functions in what a route was given: a function, or wrap(function), or check(schema). */
  functionsOf(module: Module, code: Node): (Value & { node: Fn })[] {
    const own = this.#program.function(module, code);
    if (own) return [own];
    const found = this.#program.resolve(module, code);
    if (!found || !isCall(found.node)) return [];
    const inner = found.node.arguments.flatMap((given) => this.functionsOf(found.module, given));
    const wrapper = this.#program.function(found.module, found.node.callee);
    return [...inner, ...(wrapper ? [wrapper] : [])];
  }

  #of({ module, node }: Value & { node: Fn }): Facts {
    const known = this.#facts.get(node);
    if (known) return known;
    const facts: Facts = {
      uses: [],
      reads: new Set(),
      writes: new Set(),
      errors: new Set(),
      services: new Set(),
    };
    this.#facts.set(node, facts);
    for (const part of inside(node)) this.#look(module, part, facts);
    return facts;
  }

  #look(module: Module, node: Node, facts: Facts): void {
    const program = this.#program;
    if (node.type === 'StringLiteral' || node.type === 'TemplateLiteral') this.#statement(node, facts);
    if (isMember(node) || (node.type === 'Identifier' && !this.#isName(node))) {
      const found = program.resolve(module, node);
      if (found && isFn(found.node)) facts.uses.push(found as Value & { node: Fn });
      // A statement that is kept in a constant, or prepared: const all = db.prepare('SELECT …')
      const kept = found && isCall(found.node) ? found.node.arguments[0] : found?.node;
      if (kept && /^(StringLiteral|TemplateLiteral)$/.test(kept.type)) this.#statement(kept, facts);
    }
    if (node.type === 'NewExpression') {
      const made = program.resolve(module, node.callee);
      const maker =
        made && isClass(made.node)
          ? made.node.body.body.find((item) => item.type === 'ClassMethod' && item.kind === 'constructor')
          : undefined;
      if (maker) facts.uses.push({ module: made!.module, node: maker as Fn });
    }
    if (isCall(node)) {
      this.#model(module, node, facts);
      this.#callOut(module, node, facts);
      if (
        this.#refused.length > 0 &&
        isMember(node.callee) &&
        /^(parse|parseAsync|validate|validateAsync|validateSync)$/.test(keyOf(node.callee) ?? '') &&
        (program.binding(module, node.callee.object)?.kind === 'param' ||
          schemaFields(program, module, node.callee.object))
      )
        for (const name of this.#refused) facts.errors.add(name);
    }
    if (isCall(node) || node.type === 'NewExpression' || node.type === 'ThrowStatement') {
      const error = this.#errorIn(module, node);
      if (error) facts.errors.add(error);
    }
  }

  /** The key of an object or the part after a dot, which is no use of that name. */
  #isName(node: Node): boolean {
    const around = this.#program.parent(node);
    if (!around) return true;
    if (isMember(around)) return around.property === node && !around.computed;
    return 'key' in around && around.key === node && !(around.type === 'ObjectProperty' && around.shorthand);
  }

  #statement(node: Node, facts: Facts): void {
    const text =
      node.type === 'StringLiteral'
        ? node.value
        : (node as { quasis: { value: { raw: string } }[] }).quasis.map(({ value }) => value.raw).join(' ? ');
    const { reads, writes } = tablesIn(text);
    // With the tables known, words in ordinary sentences don't count.
    const real = (name: string) =>
      this.#tables.size > 0 ? this.#tables.has(name) : /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\s/.test(text);
    for (const name of reads) if (real(name)) facts.reads.add(name);
    for (const name of writes) if (real(name)) facts.writes.add(name);
  }

  /** prisma.order.create(…), Order.create(…), order.save() and db('orders').insert(…) */
  #model(module: Module, call: Node & { arguments: Node[]; callee: Node }, facts: Facts): void {
    const { callee } = call;
    const [first] = call.arguments;
    if (
      first?.type === 'StringLiteral' &&
      call.arguments.length === 1 &&
      this.#tables.has(first.value) &&
      (callee.type === 'Identifier' || /^(from|into|table)$/.test(keyOf(callee) ?? ''))
    ) {
      const steps = this.#steps(call);
      if (steps.some(({ name }) => BUILT_WRITING.test(name))) facts.writes.add(first.value);
      else if (steps.length > 0 || callee.type === 'Identifier') facts.reads.add(first.value);
      return;
    }
    if (!isMember(callee)) return;
    const action = keyOf(callee) ?? '';
    const model = this.#modelOf(module, callee.object);
    if (model && WRITING.test(action)) facts.writes.add(model);
    else if (model && READING.test(action)) facts.reads.add(model);
    else if (/^(save|deleteOne|remove)$/.test(action)) {
      const changed = this.#rowOf(module, callee.object);
      if (changed) facts.writes.add(changed);
    }
  }

  /** What is called on a call, one after the other: db('orders').where(…).update(…) */
  #steps(call: Node): { name: string; given: Node[] }[] {
    const steps: { name: string; given: Node[] }[] = [];
    for (let at = call; ;) {
      const member = this.#program.parent(at);
      const next = member && this.#program.parent(member);
      if (!isMember(member) || member.object !== at || !isCall(next) || next.callee !== member) return steps;
      steps.push({ name: keyOf(member) ?? '', given: next.arguments });
      at = next;
    }
  }

  /** The table behind `prisma.order`, or behind a mongoose model. */
  #modelOf(module: Module, code: Node): string | undefined {
    const at = bare(code);
    const found = this.#program.resolve(module, at);
    const made = found && modelMadeBy(this.#program, found.module, found.node);
    if (made) return made;
    return isMember(at) && !found ? this.#models.get(keyOf(at) ?? '') : undefined;
  }

  /** The model of a document: const order = await Order.findById(id) */
  #rowOf(module: Module, code: Node): string | undefined {
    const found = this.#program.resolve(module, code);
    let at = found?.node;
    while (at && isCall(at) && isMember(at.callee)) {
      const model = this.#modelOf(found!.module, at.callee.object);
      if (model) return model;
      at = bare(at.callee.object);
    }
    return at?.type === 'NewExpression' ? this.#modelOf(found!.module, at.callee) : undefined;
  }

  /** The columns of one row that this code gives, from a query or a model. */
  #row(module: Module, node: Node): string[] | undefined {
    const program = this.#program;
    // rows[0], or the first of what a query gives: const [order] = …
    const binding = program.binding(module, node);
    const first =
      isMember(node) && node.computed && node.property.type === 'NumericLiteral'
        ? node.object
        : binding?.kind === 'value' && binding.property === '0'
          ? binding.node
          : undefined;
    if (first) {
      const steps = bare(first);
      if (isCall(steps) && isMember(steps.callee) && keyOf(steps.callee) === 'returning')
        return program
          .list(module, steps.arguments[0] ?? steps)
          ?.flatMap((item) => (item.type === 'StringLiteral' ? [item.value] : []));
      // mysql2 gives [rows, fields]; pg gives { rows }
      const rows = program.binding(module, bare(first));
      const query = rows?.kind === 'value' ? rows.node : isMember(first) ? first.object : first;
      return this.#selected(module, query);
    }
    if (!isCall(node) || !isMember(node.callee)) return undefined;
    if (keyOf(node.callee) === 'first') {
      // db('orders').where({ id }).first()
      let chosen = node.arguments;
      for (let at: Node = bare(node.callee.object); isCall(at); at = bare(at.callee.object)) {
        const [table] = at.arguments;
        if (!isMember(at.callee))
          return table?.type !== 'StringLiteral'
            ? undefined
            : chosen.length > 0
              ? chosen.flatMap((item) => (item.type === 'StringLiteral' ? [item.value] : []))
              : this.#all.find(({ name }) => name === table.value)?.columns;
        if (keyOf(at.callee) === 'select') chosen = at.arguments;
      }
    }
    const model = this.#modelOf(module, node.callee.object);
    if (
      !model ||
      !/^(create|update|upsert|delete|find(Unique|First|One|ById)\w*)$/.test(keyOf(node.callee) ?? '')
    )
      return undefined;
    const options = node.arguments[0] && program.resolve(module, node.arguments[0]);
    const chosen = (name: string) => {
      const found = program.member(options, name);
      return found?.node.type === 'ObjectExpression'
        ? found.node.properties.flatMap((item) => keyOf(item) ?? [])
        : [];
    };
    const only = chosen('select');
    const columns = this.#all.find(({ name }) => name === model)?.columns ?? [];
    return only.length > 0 ? only : [...columns, ...chosen('include')];
  }

  /** The columns that the statement in this call asks for. */
  #selected(module: Module, code: Node): string[] | undefined {
    const call = bare(code);
    if (!isCall(call)) return undefined;
    const given = call.arguments[0] && this.#program.resolve(module, call.arguments[0]);
    const text =
      given?.node.type === 'StringLiteral'
        ? given.node.value
        : given?.node.type === 'TemplateLiteral'
          ? given.node.quasis.map(({ value }) => value.raw).join(' ? ')
          : undefined;
    return text === undefined ? undefined : columnsGiven(text, this.#all);
  }

  #callOut(module: Module, call: Node & { arguments: Node[]; callee: Node }, facts: Facts): void {
    const program = this.#program;
    let root = bare(call.callee);
    while (isMember(root) || (isCall(root) && isMember(root.callee)))
      root = bare(isMember(root) ? root.object : (root.callee as { object: Node }).object);
    const direct = program.external(module, call.callee) ?? program.external(module, root);
    // const stripe = new Stripe(…); stripe.checkout.sessions.create(…)
    let kept: Value | undefined;
    let made: { from: string } | undefined;
    for (let at: Node = bare(call.callee); !made; at = bare(at.object)) {
      kept = program.resolve(module, at);
      if (kept && (kept.node.type === 'NewExpression' || isCall(kept.node)))
        made = program.external(kept.module, kept.node.callee);
      if (!isMember(at)) break;
    }
    const from = made?.from ?? direct?.from;
    if (from && Object.hasOwn(SERVICES, from)) facts.services.add(SERVICES[from]!);
    const global = root.type === 'Identifier' && root.name === 'fetch' && !program.binding(module, root);
    if (!global && !(from && CALLS_OUT.test(from))) return;
    const hosts = [
      ...this.#hosts(module, call.arguments[0]),
      // axios.create({ baseURL })
      ...(made && kept && isCall(kept.node) ? this.#hosts(kept.module, kept.node.arguments[0]) : []),
    ];
    for (const host of hosts) facts.services.add(host);
  }

  /** Names of servers in an address, followed through constants, settings and the callers of a function. */
  #hosts(module: Module, code: Node | undefined, depth = 0, seen = new Set<Node>()): string[] {
    if (!code || depth > 6 || seen.has(code)) return [];
    seen.add(code);
    const program = this.#program;
    const found: string[] = [];
    for (const node of inside(code, (inner) => !isFn(inner))) {
      if (node.type === 'StringLiteral' || node.type === 'TemplateElement') {
        // The $ stands for the value that follows here.
        const text = node.type === 'StringLiteral' ? node.value : node.value.raw + (node.tail ? '' : '$');
        for (const [, address = ''] of text.matchAll(ADDRESS)) {
          const host = SERVER.exec(address.slice(address.lastIndexOf('@') + 1))?.[0];
          if (host && !/^[\d.]+$/.test(host)) found.push(host.toLowerCase());
        }
      } else if (isMember(node) || (node.type === 'Identifier' && !this.#isName(node))) {
        const binding = program.binding(module, node);
        if (binding?.kind === 'param') {
          for (const { module: from, call } of program.callers(binding.fn))
            found.push(...this.#hosts(from, call.arguments[binding.index], depth + 1, seen));
          continue;
        }
        // const { url } = addressOf(shop), where each way through the function gives another one
        const whole =
          binding?.kind === 'value' && binding.property ? program.resolve(module, binding.node) : undefined;
        const maker =
          whole && isCall(whole.node) ? program.function(whole.module, whole.node.callee) : undefined;
        const ways = maker ? program.returned(maker) : [];
        for (const way of ways) {
          const given = program.member(
            program.resolve(maker!.module, way),
            (binding as { property: string }).property,
          );
          if (given) found.push(...this.#hosts(given.module, given.node, depth + 1, seen));
        }
        if (ways.length > 0) continue;
        const value = program.resolve(module, node);
        if (value && value.node !== node && !isFn(value.node) && value.node.type !== 'Program')
          found.push(...this.#hosts(value.module, value.node, depth + 1, seen));
      } else if (isCall(node)) {
        const maker = program.function(module, node.callee);
        for (const returned of maker ? program.returned(maker) : [])
          found.push(...this.#hosts(maker!.module, returned, depth + 1, seen));
      }
    }
    return [...new Set(found)];
  }

  /** Whether a function only makes an error: fail('ORDER_NOT_FOUND') */
  #makesError({ module, node }: Value & { node: Fn }): boolean {
    const known = this.#makers.get(node);
    if (known !== undefined) return known;
    this.#makers.set(node, false);
    const last = node.body.type === 'BlockStatement' ? node.body.body.at(-1) : undefined;
    const made = [
      ...this.#program.returned({ node }),
      ...(last?.type === 'ThrowStatement' ? [last.argument] : []),
    ];
    const makes = made.some((item) => {
      const value = this.#program.resolve(module, item);
      if (!value) return false;
      if (value.node.type === 'NewExpression') return this.#isErrorClass(value.module, value.node.callee);
      if (!isCall(value.node)) return false;
      const inner = this.#program.function(value.module, value.node.callee);
      if (inner) return this.#makesError(inner);
      // Object.assign(new Error(message), { status, code })
      const [first] = value.node.arguments;
      return first?.type === 'NewExpression' && this.#isErrorClass(value.module, first.callee);
    });
    this.#makers.set(node, makes);
    return makes;
  }

  #isErrorClass(module: Module, callee: Node): boolean {
    const name = callee.type === 'Identifier' ? callee.name : isMember(callee) ? (keyOf(callee) ?? '') : '';
    if (ERROR_CLASS.test(name)) return true;
    const found = this.#program.resolve(module, callee);
    return Boolean(
      found &&
      isClass(found.node) &&
      found.node.superClass &&
      this.#isErrorClass(found.module, found.node.superClass),
    );
  }

  /** The name of the error that this code throws, makes or answers with. */
  #errorIn(module: Module, node: Node): string | undefined {
    if (node.type === 'ThrowStatement') {
      const thrown = bare(node.argument);
      return thrown.type === 'ObjectExpression' ? this.#note(module, [thrown], undefined) : undefined;
    }
    if (node.type === 'NewExpression')
      return this.#isErrorClass(module, node.callee)
        ? this.#note(module, node.arguments, undefined)
        : undefined;
    if (!isCall(node)) return undefined;
    if (node.callee.type === 'Super') {
      const owner = this.#program.around(node, isClass);
      const above = owner && isClass(owner) ? owner.superClass : undefined;
      return above && this.#isErrorClass(module, above)
        ? this.#note(module, node.arguments, undefined)
        : undefined;
    }
    if (isMember(node.callee) && /^(json|send)$/.test(keyOf(node.callee) ?? '')) {
      // res.status(404).json({ error: 'ORDER_NOT_FOUND' })
      const before = bare(node.callee.object);
      const status =
        isCall(before) && isMember(before.callee) && /^(status|code)$/.test(keyOf(before.callee) ?? '')
          ? this.#number(module, before.arguments[0])
          : undefined;
      const answer = node.arguments[0] && this.#program.resolve(module, node.arguments[0]);
      if (answer?.node.type !== 'ObjectExpression') return undefined;
      return this.#note(answer.module, [answer.node], status ?? 0);
    }
    const maker = this.#program.function(module, node.callee);
    return maker && this.#makesError(maker) ? this.#note(module, node.arguments, undefined) : undefined;
  }

  #number(module: Module, node: Node | undefined): number | undefined {
    const found = node && this.#program.resolve(module, node);
    return found?.node.type === 'NumericLiteral' ? found.node.value : undefined;
  }

  /** Finds the name among what an error is made of, and keeps its status and message. `status` 0: an answer. */
  #note(module: Module, given: readonly Node[], status: number | undefined): string | undefined {
    let name: string | undefined;
    let code = HTTP_STATUS(status) ? status : null;
    let message: string | null = null;
    const text = (value: string, key?: string) => {
      const named = NAMED.test(value) || (WORD.test(value) && (key === undefined || ERROR_KEY.test(key)));
      if (named && (key === undefined || ERROR_KEY.test(key))) name ??= value;
      else if (/\s/.test(value.trim()) && (key === undefined || SENTENCE_KEY.test(key)))
        message ??= value.trim();
    };
    const take = (where: Module, node: Node, key?: string, depth = 0) => {
      const at = bare(node);
      // ERRORS.ORDER_NOT_FOUND, also when what it stands for has no name of its own
      const last = isMember(at) ? keyOf(at) : undefined;
      if (last && (NAMED.test(last) || WORD.test(last)) && last === last.toUpperCase()) name ??= last;
      const found = isMember(at) || at.type === 'Identifier' ? this.#program.resolve(where, at) : undefined;
      const value = found?.node ?? at;
      if (value.type === 'StringLiteral') text(value.value, key);
      else if (value.type === 'TemplateLiteral' && value.expressions.length === 0)
        text(value.quasis[0]!.value.raw, key);
      else if (value.type === 'NumericLiteral' && HTTP_STATUS(value.value)) code ??= value.value;
      else if (value.type === 'ObjectExpression' && depth < 2)
        for (const property of value.properties)
          if (property.type === 'ObjectProperty')
            take(found?.module ?? where, property.value, keyOf(property) ?? '', depth + 1);
    };
    for (const part of given) take(module, part);
    // { status: 'order_created' } in a good answer is no error.
    if (!name || (status === 0 && !code)) return undefined;
    const known = this.#errors.get(name);
    if (known?.message && message && known.message !== message) this.#varied.add(name);
    this.#errors.set(name, {
      name,
      status: known?.status ?? code,
      message: known?.message ?? message,
    });
    return name;
  }

  /** The servers that any function calls, also those that no route uses. */
  services(): string[] {
    return this.#program.opened.flatMap((module) =>
      module.functions.flatMap((node) => [...this.#of({ module, node }).services]),
    );
  }

  /** All named errors, with what the tables of the app say about them: { ORDER_NOT_FOUND: 404 } */
  errors(): BackendError[] {
    for (const module of this.#program.opened) {
      for (const node of module.functions) this.#of({ module, node });
    }
    for (const module of this.#program.opened) {
      for (const { properties } of module.objects) {
        const entries = properties.flatMap((property) => {
          const name = property.type === 'ObjectProperty' ? keyOf(property) : undefined;
          return name && (NAMED.test(name) || WORD.test(name)) && property.type === 'ObjectProperty'
            ? [{ name, value: property.value }]
            : [];
        });
        const known = entries.filter(({ name }) => this.#errors.has(name)).length;
        if (known < 2 || known * 2 < entries.length) continue;
        for (const { name, value } of entries) {
          const error = this.#errors.get(name) ?? { name, status: null, message: null };
          const take = (part: Node, key?: string) => {
            if (part.type === 'NumericLiteral' && HTTP_STATUS(part.value)) error.status ??= part.value;
            else if (part.type === 'StringLiteral') {
              if (/\s/.test(part.value.trim()) && (key === undefined || SENTENCE_KEY.test(key)))
                error.message ??= part.value;
            } else if (part.type === 'ObjectExpression')
              for (const property of part.properties)
                if (property.type === 'ObjectProperty') take(property.value, keyOf(property) ?? '');
          };
          take(value);
          this.#errors.set(name, error);
        }
      }
    }
    return [...this.#errors.values()].map((error) =>
      this.#varied.has(error.name) || isSetting(error.name) ? { ...error, message: null } : error,
    );
  }

  /** Whether a function, or one that it uses, changes a table or calls an outside service. */
  #changes(fn: Value & { node: Fn }, seen = new Set<Node>()): boolean {
    if (seen.has(fn.node) || seen.size > 200) return false;
    seen.add(fn.node);
    const facts = this.#of(fn);
    return (
      facts.writes.size + facts.services.size > 0 || facts.uses.some((next) => this.#changes(next, seen))
    );
  }

  /** The function that does the work, going by its name. `common` tells which are used all over the app. */
  nameOf(route: FoundRoute, common: (fn: Node) => number): string | null {
    const { module } = route.place;
    const last = route.handlers.at(-1);
    if (!last) return null;
    const named = (code: Node): string | undefined => {
      const at = bare(code);
      if (at.type === 'Identifier') return at.name;
      if (isMember(at)) return keyOf(at) === 'bind' ? named(at.object) : keyOf(at);
      if (isCall(at) && isMember(at.callee) && keyOf(at.callee) === 'bind') return named(at.callee.object);
      return undefined;
    };
    const wrapped = (code: Node): Node => {
      const at = bare(code);
      const inner =
        isCall(at) && !named(at)
          ? at.arguments.find((given) => this.functionsOf(module, given).length > 0)
          : undefined;
      return inner ? wrapped(inner) : at;
    };
    const main = wrapped(last);
    if (!isFn(main)) return named(main) ?? null;
    if ('id' in main && main.id?.type === 'Identifier') return main.id.name;
    // An unnamed function that hands the work on: to the first one that it waits for, and that changes something.
    const own = this.#of({ module, node: main });
    if (route.method !== 'GET' && own.writes.size > 0) return null;
    for (const node of inside(main)) {
      if (!isCall(node)) continue;
      const name = named(node.callee);
      const target = this.#program.function(module, node.callee);
      if (!name || !target || GUARD.test(name) || this.#makesError(target)) continue;
      const waits = target.node.async || this.#program.parent(node)?.type === 'AwaitExpression';
      if (waits && common(target.node) <= 5 && (route.method === 'GET' || this.#changes(target))) return name;
    }
    return null;
  }

  /** The names in the good answer of a route. */
  answerOf(route: FoundRoute): string[] | null {
    const seen = new Set<Node>();
    const look = (fn: Value & { node: Fn }, answer: number, depth: number): string[] | undefined => {
      if (seen.has(fn.node) || depth > 3) return undefined;
      seen.add(fn.node);
      for (const node of inside(fn.node)) {
        if (!isCall(node)) continue;
        if (isMember(node.callee) && /^(json|send|end|sendStatus)$/.test(keyOf(node.callee) ?? '')) {
          const before = bare(node.callee.object);
          const [given] = node.arguments;
          const status =
            keyOf(node.callee) === 'sendStatus'
              ? this.#number(fn.module, given)
              : isCall(before)
                ? this.#number(fn.module, before.arguments[0])
                : undefined;
          if (HTTP_STATUS(status)) continue;
          // No content, or plain text
          if (status === 204 || given?.type === 'StringLiteral') return [];
          if (!given || status === given) continue;
          const names = namesOf(this.#program, fn.module, given, (module, part) => this.#row(module, part));
          if (names && !(names.length <= 2 && names.includes('error'))) return names;
        }
        // The answer is handed on: list(req, res)
        const at = node.arguments.findIndex((given) => this.#isParameter(fn, given, answer));
        const next = at < 0 ? undefined : this.#program.function(fn.module, node.callee);
        const found = next && look(next, at, depth + 1);
        if (found) return found;
      }
      return undefined;
    };
    const [main] = this.functionsOf(route.place.module, route.handlers.at(-1)!);
    return (main && look(main, 1, 0)) ?? null;
  }

  #isParameter(fn: { module: Module; node: Fn }, code: Node, index: number): boolean {
    const binding = this.#program.binding(fn.module, bare(code));
    return (
      binding?.kind === 'param' && binding.fn === fn.node && binding.index === index && !binding.property
    );
  }

  /** What a function says about its values by how it checks them. */
  #hints({ module, node: fn }: Value & { node: Fn }): Hints {
    const known = this.#hinted.get(fn);
    if (known) return known;
    const hints: Hints = new Map();
    this.#hinted.set(fn, hints);
    const hint = (code: Node | undefined, about: { type?: Field['type']; required?: boolean }) => {
      if (!code) return;
      const at = bare(code);
      const name = at.type === 'Identifier' ? at.name : isMember(at) ? keyOf(at) : undefined;
      if (name) hints.set(name, { ...about, ...hints.get(name) });
    };
    for (const node of inside(fn)) {
      if (node.type === 'IfStatement') {
        // if (!name) return …, or fail(…)
        const ends = [...inside(node.consequent)].some((part) => {
          if (/^(Return|Throw)Statement$/.test(part.type)) return true;
          const maker = isCall(part) ? this.#program.function(module, part.callee) : undefined;
          return maker !== undefined && this.#makesError(maker);
        });
        for (const test of ends ? inside(node.test) : []) {
          if (test.type === 'BinaryExpression' && /^={2,3}$/.test(test.operator)) {
            // if (price === undefined) return …
            const { right } = test;
            if (right.type === 'NullLiteral' || (right.type === 'Identifier' && right.name === 'undefined'))
              hint(test.left, { required: true });
          }
          const guarded = this.#program.parent(test);
          if (guarded?.type !== 'LogicalExpression' || guarded.operator === '||') {
            // if (typeof price !== 'number' || isNaN(stock)) return …
            if (test.type === 'BinaryExpression' && /^!={1,2}$/.test(test.operator)) {
              const { left } = test;
              if (left.type === 'UnaryExpression' && left.operator === 'typeof')
                hint(left.argument, { required: true });
            }
            if (isCall(test) && /^(isNaN|Number\.isNaN)$/.test(callName(test)))
              hint(test.arguments[0], { required: true, type: 'number' });
          }
          if (test.type !== 'UnaryExpression' || test.operator !== '!') continue;
          const inner = bare(test.argument);
          // if (status && !allowed.includes(status)): only checked when it is there
          if (guarded?.type === 'LogicalExpression' && guarded.operator === '&&') continue;
          if (isCall(inner)) for (const given of inner.arguments) hint(given, { required: true });
          else hint(inner, { required: true });
        }
        if (!ends) hint(node.test, { required: false });
        if (node.test.type === 'LogicalExpression' && node.test.operator === '&&')
          hint(node.test.left, { required: false });
      } else if (node.type === 'LogicalExpression' && node.operator !== '&&') {
        const type = typeOf(node.right);
        if (this.#program.parent(node)?.type !== 'IfStatement' && node.right.type !== 'LogicalExpression') {
          const left = isCall(node.left) ? node.left.arguments[0] : node.left;
          const around = this.#program.around(node, (outer) => /Statement$|^Program$/.test(outer.type));
          // req.body.text || '' only avoids a crash. It doesn't say that the text can be missing.
          const empty = node.right.type === 'StringLiteral' && node.right.value === '';
          if (around?.type !== 'IfStatement')
            hint(left, { ...(!empty && { required: false }), ...(type && { type }) });
        }
      } else if (isCall(node)) {
        const name = callName(node);
        if (/^(Number|parseInt|parseFloat|Number\.\w+)$/.test(name))
          hint(node.arguments[0], { type: 'number' });
        else if (name === 'Array.isArray') hint(node.arguments[0], { type: 'array' });
        else if (/\.(trim|toLowerCase|toUpperCase|startsWith|endsWith)$/.test(name) && isMember(node.callee))
          hint(node.callee.object, { type: 'string' });
        else if (/\.includes$/.test(name) && isMember(node.callee)) {
          const words = this.#program.list(module, node.callee.object);
          if (words?.length && words.every(({ type }) => type === 'StringLiteral'))
            hint(node.arguments[0], { type: 'string' });
        }
      } else if (
        node.type === 'BinaryExpression' &&
        node.left.type === 'UnaryExpression' &&
        node.left.operator === 'typeof'
      ) {
        const { right } = node;
        if (right.type === 'StringLiteral' && /^(string|number|boolean|object)$/.test(right.value))
          hint(node.left.argument, { type: right.value as Field['type'] });
      }
    }
    return hints;
  }

  /** The fields that a route reads from the body or the query. Null when that can't be told. */
  inputOf(route: FoundRoute, part: 'body' | 'query'): Field[] | null {
    const program = this.#program;
    const checked = new Map<string, Field>();
    const used = new Map<string, Field>();
    let unknown = false;
    const seen = new Set<Node>();
    const check = (fields: Field[] | undefined) => {
      for (const field of fields ?? []) checked.set(field.name, field);
      return fields !== undefined;
    };

    type Role = 'request' | 'part';
    const look = (fn: Value & { node: Fn }, roles: Map<number, Role>, depth: number) => {
      if (depth > 6 || seen.has(fn.node)) return;
      seen.add(fn.node);
      const { module } = fn;
      const roleOf = (code: Node, steps = 0): Role | undefined => {
        const at = bare(code);
        if (steps > 8) return undefined;
        if (at.type === 'LogicalExpression') return roleOf(at.left, steps + 1);
        if (isMember(at))
          return keyOf(at) === part && roleOf(at.object, steps + 1) === 'request' ? 'part' : undefined;
        const binding = program.binding(module, at);
        if (binding?.kind === 'param' && binding.fn === fn.node) {
          const role = roles.get(binding.index);
          if (binding.property === undefined) return role;
          return role === 'request' && binding.property === part ? 'part' : undefined;
        }
        if (binding?.kind !== 'value') return undefined;
        const role = roleOf(binding.node, steps + 1);
        if (binding.property === undefined) return role;
        return role === 'request' && binding.property === part ? 'part' : undefined;
      };
      const hints = this.#hints(fn);
      const use = (name: string, local = name, given?: Node) => {
        const known = used.get(name);
        const hint = { ...hints.get(name), ...hints.get(local) };
        const usual = given && typeOf(given);
        used.set(name, {
          name,
          type: known?.type ?? usual ?? hint?.type ?? null,
          required: known?.required ?? (given ? false : (hint?.required ?? null)),
        });
      };
      const pattern = (target: Node) => {
        if (target.type !== 'ObjectPattern') return;
        for (const property of target.properties) {
          const name = property.type === 'ObjectProperty' ? keyOf(property) : undefined;
          if (property.type !== 'ObjectProperty' || !name) unknown = true;
          else {
            const { value } = property;
            const target = value.type === 'AssignmentPattern' ? value.left : value;
            use(
              name,
              target.type === 'Identifier' ? target.name : name,
              value.type === 'AssignmentPattern' ? value.right : undefined,
            );
          }
        }
      };
      fn.node.params.forEach((parameter, index) => {
        const target = parameter.type === 'AssignmentPattern' ? parameter.left : parameter;
        if (roles.get(index) === 'part') pattern(target);
        if (roles.get(index) !== 'request' || target.type !== 'ObjectPattern') return;
        for (const property of target.properties)
          if (property.type === 'ObjectProperty' && keyOf(property) === part) pattern(property.value);
      });
      for (const node of inside(fn.node)) {
        if (node.type === 'VariableDeclarator' && node.init && node.id.type === 'ObjectPattern') {
          const role = roleOf(node.init);
          if (role === 'part') pattern(node.id);
          if (role === 'request')
            for (const property of node.id.properties)
              if (property.type === 'ObjectProperty' && keyOf(property) === part) pattern(property.value);
        } else if (isMember(node) && roleOf(node.object) === 'part') {
          const name = keyOf(node);
          const around = program.parent(node);
          // req.body.toString() asks the body to do something. It is no field.
          const called = isCall(around) && around.callee === node;
          if (name && !called && !BUILT_IN.test(name)) {
            // const text = req.body.text
            const outside = program.around(node, (outer) => !/^(Logical|Call|Member|Await)/.test(outer.type));
            use(
              name,
              outside?.type === 'VariableDeclarator' && outside.id.type === 'Identifier'
                ? outside.id.name
                : name,
            );
          } else unknown = true;
        } else if (node.type === 'SpreadElement' && roleOf(node.argument) === 'part') unknown = true;
        else if (isCall(node)) {
          const given = node.arguments.map((argument) => roleOf(argument));
          if (!given.some(Boolean)) continue;
          if (given.includes('part')) {
            const own =
              isMember(node.callee) &&
              /^(safe)?(parse|validate)(Async|Sync)?$/i.test(keyOf(node.callee) ?? '');
            if (own && check(schemaFields(program, module, (node.callee as { object: Node }).object)))
              continue;
            // parse(schema, req.body)
            if (
              node.arguments.some(
                (argument, index) => !given[index] && check(schemaFields(program, module, argument)),
              )
            )
              continue;
          }
          const next = program.function(module, node.callee);
          if (next) {
            const inner = new Map(given.flatMap((role, index) => (role ? [[index, role] as const] : [])));
            look(next, inner, depth + 1);
          } else if (
            given.includes('part') &&
            !/^(String|Number|Boolean)$/.test((node.callee as { name?: string }).name ?? '')
          )
            unknown = true;
        }
      }
    };

    const { module } = route.place;
    let read = false;
    for (const handler of route.handlers) {
      // validate(schema), validate({ body: schema }), validate(schema, 'query')
      const at = program.resolve(module, handler);
      if (at && isCall(at.node)) {
        const about = `${keyOf(at.node.callee) ?? (at.node.callee as { name?: string }).name ?? ''} ${at.node.arguments
          .map((argument) => (argument.type === 'StringLiteral' ? argument.value : ''))
          .join(' ')}`;
        const other = part === 'body' ? /query|param/i : /body/i;
        for (const argument of at.node.arguments) {
          const shape = program.resolve(at.module, argument);
          const named = shape?.node.type === 'ObjectExpression' ? program.member(shape, part) : undefined;
          if (named) check(schemaFields(program, named.module, named.node));
          else if (part === 'body' ? !other.test(about) : /query/i.test(about))
            check(schemaFields(program, at.module, argument));
        }
      }
      for (const fn of this.functionsOf(module, handler)) {
        read = true;
        look(fn, new Map([[0, 'request']]), 0);
      }
    }
    // requireFields('title', 'seats')
    for (const handler of route.handlers) {
      const at = bare(handler);
      if (!isCall(at) || !at.arguments.every(({ type }) => type === 'StringLiteral')) continue;
      for (const given of at.arguments) {
        const field = given.type === 'StringLiteral' ? used.get(given.value) : undefined;
        if (field) field.required ??= true;
      }
    }
    // A schema for { body, query, params } together
    const whole = checked.get(part);
    if (checked.size > 0 && !(whole?.type === 'object' && checked.size <= 3)) return [...checked.values()];
    if (used.size > 0) return [...used.values()];
    return unknown || !read ? null : [];
  }
}
