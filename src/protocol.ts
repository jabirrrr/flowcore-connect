/**
 * What this package and FlowCore say to each other. FlowCore has its own copy of these rules; both sides
 * test against test/connect.samples.json, so a change here needs the same change there.
 */
export const PROTOCOL = 1;
export const KEY_PATTERN = /^fcapp_[\w-]{43}$/;
export const LIMITS = {
  routes: 1_000,
  pathLength: 300,
  nameLength: 100,
  versionLength: 60,
  /** The whole description, as JSON. */
  manifestBytes: 100 * 1024,
} as const;
/** Stands in an address instead of a part that looks like a secret. */
export const HIDDEN = '[hidden]';

export const ENVIRONMENTS = ['production', 'staging', 'development'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'] as const;
export type Method = (typeof METHODS)[number] | 'ALL';

export interface Route {
  /** ALL when the app answers every method there. */
  method: Method;
  /** As the app wrote it, such as /api/clients/:id. */
  path: string;
}

/** What an app says about itself. Names only: never a value, a setting or anything from its data. */
export interface Manifest {
  name: string | null;
  node: string;
  framework: { name: 'express'; version: string | null };
  routes: Route[];
  /** Routes that were found but aren't in the list: a pattern in code, an odd text, or more than fits. */
  unreadableRoutes: number;
}

/** The whole message, exactly as it is sent. */
export interface RegisterMessage {
  protocol: typeof PROTOCOL;
  sdk: { name: 'flowcore-connect'; version: string };
  environment?: Environment;
  manifest: Manifest;
}

const KNOWN_SECRETS = [
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)[-_]/i,
  /\brzp_(?:live|test)_/i,
  /\bwhsec_/i,
  /\bgh[opusr]_\w{16}/,
  /\bgithub_pat_/,
  /\bxox[a-z]-/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{12}/,
  /\bAIza[\w-]{16}/,
  /\bEAA[0-9A-Za-z]{16}/,
  /\beyJ[\w-]{10}/,
  /\bfc(?:app)?_[\w-]{16}/,
  /-----BEGIN/,
  /[^@\s]@[^@\s:/]+\.[a-z]{2}/i, // no key, but an email address: personal data doesn't belong there either
];
const kindOf = (character: string) =>
  character >= '0' && character <= '9' ? 'digit' : character === character.toLowerCase() ? 'small' : 'large';

const LONG_RUN = /[0-9A-Za-z]{16,}/g;

/** Only with a digit: a name of short words, such as getOrderByIdOrSku, changes its letters as often. */
function takesTurns(run: string): boolean {
  let turns = 0;
  for (let i = 1; i < run.length; i++) if (kindOf(run[i]!) !== kindOf(run[i - 1]!)) turns++;
  return /\d/.test(run) && turns / (run.length - 1) >= 0.4;
}

/**
 * Whether a text looks like a key, a token or a random id. Words don't: neither appointments-by-day nor
 * createPaymentLink2. In random text, small letters, large letters and digits take turns all the time.
 */
export function looksSecret(text: string): boolean {
  // An address can have hundreds of parts this short, and no secret has.
  if (text.length < 5) return false;
  if (KNOWN_SECRETS.some((pattern) => pattern.test(text))) return true;
  // Hexadecimal, also in groups as in a UUID.
  const hex = [/[0-9a-f]{16,}/gi, /(?:[0-9a-f][-_]?){24,}/gi].flatMap((runs) => text.match(runs) ?? []);
  if (hex.some((run) => /\d/.test(run) && /[a-f]/i.test(run))) return true;
  // First without joining anything, because words around a random part water it down.
  const runs = text.match(LONG_RUN) ?? [];
  if (runs.some((run) => /\d\D+\d+\D+\d/.test(run) || takesTurns(run))) return true;
  return (text.replace(/[-_.~]/g, '').match(LONG_RUN) ?? []).some(takesTurns);
}

/** An address without the parts that look like a secret. */
export const hideSecrets = (path: string): string =>
  path
    .split('/')
    .map((part) => (looksSecret(part) ? HIDDEN : part))
    .join('/');

/** Control characters, others that can't be seen or that turn the direction of a text, and broken ones. */
const UNSEEN = '[\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}]';
const ODD_TEXT = new RegExp(`${UNSEEN}|\\{\\{`, 'u');
const ALL_UNSEEN = new RegExp(`${UNSEEN}+`, 'gu');

/** Whether FlowCore would refuse a name or an address with this text. It writes its expressions as {{ … }}. */
export const isOdd = (text: string): boolean => ODD_TEXT.test(text);

/** A text of somebody else, for one line of a log: it can't start a second line or change colours. */
export const printable = (text: string): string => text.replace(ALL_UNSEEN, ' ');
