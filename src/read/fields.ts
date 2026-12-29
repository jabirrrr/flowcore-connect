import type { Field } from './findings.js';
import { bare, isCall, isMember, keyOf, type Module, type Node, type Program } from './program.js';

const SCHEMA_PACKAGE = /^(zod|joi|yup|@hapi\/joi)(\/|$)/;
const TYPES: Record<string, NonNullable<Field['type']>> = {
  string: 'string',
  email: 'string',
  uuid: 'string',
  url: 'string',
  enum: 'string',
  nativeEnum: 'string',
  valid: 'string',
  number: 'number',
  int: 'number',
  bigint: 'number',
  boolean: 'boolean',
  bool: 'boolean',
  date: 'date',
  iso: 'string',
  array: 'array',
  tuple: 'array',
  object: 'object',
  strictObject: 'object',
  looseObject: 'object',
  record: 'object',
};

/** `z.string().optional()` as its parts: string, optional. Undefined when it is no schema. */
function chainOf(program: Program, module: Module, code: Node) {
  const links: { name: string; given: Node[] }[] = [];
  let where = module;
  let at = bare(code);
  for (let steps = 0; steps < 60; steps++) {
    const given = isCall(at) ? at.arguments : [];
    const callee = isCall(at) ? bare(at.callee) : at;
    if (isMember(callee)) {
      if (SCHEMA_PACKAGE.test(program.external(where, callee.object)?.from ?? '')) {
        links.unshift({ name: keyOf(callee) ?? '', given });
        return { links, module: where };
      }
      if (isCall(at) || links.length > 0) {
        const name = keyOf(callee) ?? '';
        const whole = program.resolve(where, callee);
        if (!isCall(at) && whole && whole.node !== at) {
          ({ module: where, node: at } = whole);
          continue;
        }
        links.unshift({ name, given });
        at = bare(callee.object);
        continue;
      }
    }
    // import { string } from 'yup'
    const direct = isCall(at) ? program.external(where, callee) : undefined;
    if (direct && SCHEMA_PACKAGE.test(direct.from)) {
      links.unshift({ name: direct.name, given });
      return { links, module: where };
    }
    const found = program.resolve(where, at);
    if (!found || found.node === at) return undefined;
    ({ module: where, node: at } = found);
  }
  return undefined;
}

/** The fields of a schema made with zod, Joi or yup. Undefined when this code is no such schema. */
export function schemaFields(program: Program, module: Module, code: Node, depth = 0): Field[] | undefined {
  if (depth > 6) return undefined;
  const chain = chainOf(program, module, code);
  const [first] = chain?.links ?? [];
  if (!chain || !first || !/^(object|strictObject|looseObject)$/.test(first.name)) return undefined;
  // Joi wants nothing unless it says required(); zod wants everything unless it says optional().
  const optionalFirst = chain.links.some(({ name }) => name === 'keys') || usesJoi(program, module, code);
  const fields = new Map<string, Field>();
  const take = (given: Node | undefined) => {
    const shape = given && program.resolve(chain.module, given);
    if (shape?.node.type !== 'ObjectExpression') return;
    for (const property of shape.node.properties) {
      if (property.type === 'SpreadElement') {
        const { argument } = property;
        const inner = isMember(argument) && keyOf(argument) === 'shape' ? argument.object : argument;
        for (const field of schemaFields(program, shape.module, inner, depth + 1) ?? [])
          fields.set(field.name, field);
        take(argument);
        continue;
      }
      const name = keyOf(property);
      if (!name || property.type !== 'ObjectProperty') continue;
      const links = chainOf(program, shape.module, property.value)?.links ?? [];
      const names = links.map((link) => link.name);
      const kind = names.find((link) => Object.hasOwn(TYPES, link));
      const literal = links[0]?.name === 'literal' ? links[0].given[0]?.type : undefined;
      const has = (...wanted: string[]) => names.some((link) => wanted.includes(link));
      const free = has('optional', 'default', 'nullish', 'notRequired', 'prefault', 'catch');
      fields.set(name, {
        name,
        type: kind
          ? TYPES[kind]!
          : (({ StringLiteral: 'string', NumericLiteral: 'number', BooleanLiteral: 'boolean' } as const)[
              literal as 'StringLiteral'
            ] ?? null),
        required: links.length === 0 ? null : optionalFirst ? has('required') : !free,
      });
    }
  };
  take(first.given[0]);
  for (const { name, given } of chain.links.slice(1)) {
    if (/^(extend|safeExtend|keys|append|shape)$/.test(name)) take(given[0]);
    else if (/^(merge|concat)$/.test(name) && given[0]) {
      for (const field of schemaFields(program, chain.module, given[0], depth + 1) ?? [])
        fields.set(field.name, field);
    } else if (name === 'partial' && given.length === 0) {
      for (const field of fields.values()) field.required = false;
    } else if (/^(pick|omit)$/.test(name) && given[0]?.type === 'ObjectExpression') {
      const named = given[0].properties.map((property) => keyOf(property));
      for (const field of [...fields.keys()])
        if (named.includes(field) !== (name === 'pick')) fields.delete(field);
    }
  }
  return [...fields.values()];
}

function usesJoi(program: Program, module: Module, code: Node): boolean {
  const found = program.resolve(module, code);
  for (let at = found?.node; at;) {
    const next = isCall(at) ? at.callee : isMember(at) ? at.object : undefined;
    if (!next) return /joi|yup/.test(program.external(found!.module, at)?.from ?? '');
    at = bare(next);
  }
  return false;
}

/**
 * The names at the top level of an object that this code gives, or undefined when that can't be told.
 * `row` answers for one row of a table.
 */
export function namesOf(
  program: Program,
  module: Module,
  code: Node,
  row: (module: Module, node: Node) => string[] | undefined,
  depth = 0,
): string[] | undefined {
  if (depth > 6) return undefined;
  const node = bare(code);
  const next = (part: Node, where = module) => namesOf(program, where, part, row, depth + 1);
  const saved = row(module, node);
  if (saved) return saved;
  if (node.type === 'ObjectExpression') {
    const names = node.properties.flatMap((property) =>
      property.type === 'SpreadElement' ? (next(property.argument) ?? []) : (keyOf(property) ?? []),
    );
    return names.length > 0 ? [...new Set(names)] : undefined;
  }
  if (node.type === 'ConditionalExpression') return next(node.consequent) ?? next(node.alternate);
  if (node.type === 'LogicalExpression') return next(node.left) ?? next(node.right);
  if (isCall(node)) {
    const maker = program.function(module, node.callee);
    for (const returned of maker ? program.returned(maker) : []) {
      const found = next(returned, maker!.module);
      if (found) return found;
    }
    return undefined;
  }
  const found = program.resolve(module, node);
  return found && found.node !== node && found.node.type !== 'Program'
    ? next(found.node, found.module)
    : undefined;
}
