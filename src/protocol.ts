/**
 * What this package and FlowCore say to each other. FlowCore has its own copy of these rules; both sides
 * test against test/connect.samples.json, so a change here needs the same change there.
 */
export const PROTOCOL = 1;
export const KEY_PATTERN = /^fcapp_[\w-]{43}$/;
export const LIMITS = { routes: 1_000, pathLength: 300, nameLength: 100 } as const;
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
  /** Routes that were found but can't be written down, because their address is a pattern in code. */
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
];
const kindOf = (character: string) =>
  character >= '0' && character <= '9' ? 'digit' : character === character.toLowerCase() ? 'small' : 'large';

/**
 * Whether a text looks like a key, a token or a random id. Words don't: neither appointments-by-day nor
 * createPaymentLink2. In random text, small letters, large letters and digits take turns all the time.
 */
export function looksSecret(text: string): boolean {
  if (KNOWN_SECRETS.some((pattern) => pattern.test(text))) return true;
  return (text.replace(/[-_.~]/g, '').match(/[0-9A-Za-z]{16,}/g) ?? []).some((run) => {
    if (/^[0-9a-f]{24,}$/i.test(run) && /\d/.test(run)) return true;
    let turns = 0;
    for (let i = 1; i < run.length; i++) if (kindOf(run[i]!) !== kindOf(run[i - 1]!)) turns++;
    return turns / (run.length - 1) >= 0.4;
  });
}

/** An address without the parts that look like a secret. */
export const hideSecrets = (path: string): string =>
  path
    .split('/')
    .map((part) => (looksSecret(part) ? HIDDEN : part))
    .join('/');
