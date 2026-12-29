import { checkAddress, projectFolder, readSettings } from './project.js';
import { HIDDEN, KEY_PATTERN } from './protocol.js';

/** FlowCore's answers are far shorter. */
const ANSWER_BYTES = 64 * 1024;
const MESSAGE_LENGTH = 500;
const SECOND = 1_000;
/** These can pass. Every other refusal needs a person, so repeating the same call would be useless. */
const PASSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export class Failure extends Error {
  constructor(
    message: string,
    readonly passes: boolean,
    readonly afterMs = 0,
  ) {
    super(message);
  }
}

export interface Target {
  apiKey?: string | undefined;
  url?: string | undefined;
}

export interface Answer {
  application: { name: string; environment: string };
  /** What FlowCore saved: the version, and whether that is a new one. */
  saved: { version: number; changed: boolean };
}
/** What each message is called in the answer. */
const PARTS = { '/connect/register': 'manifest', '/connect/backend': 'backend' } as const;
interface Body {
  data?: unknown;
  error?: { message?: unknown; details?: { path?: unknown; message?: unknown }[] };
}

/** Sends one message to FlowCore, with the key of this app. */
export async function post(
  path: keyof typeof PARTS,
  message: unknown,
  { apiKey, url: given }: Target,
  timeoutMs: number,
): Promise<Answer> {
  const settings = readSettings(projectFolder());
  const key = apiKey ?? settings.FLOWCORE_API_KEY;
  const address = given ?? settings.FLOWCORE_URL;
  if (!key) throw new Error('FLOWCORE_API_KEY is not set');
  if (!KEY_PATTERN.test(key)) throw new Error('FLOWCORE_API_KEY is not an app key. One begins with fcapp_');
  if (!address) throw new Error('FLOWCORE_URL is not set');
  const url = `${checkAddress(address)}/api/v1${path}`;

  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      // The key must not travel on to wherever an answer points.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Some servers repeat what they got when something goes wrong. The key would end up in a log.
    text = (await startOf(response)).replaceAll(key, HIDDEN);
  } catch (error) {
    throw new Failure(reasonOf(error, timeoutMs), true);
  }
  const answer = parse(text);
  const { application, [PARTS[path]]: saved } = (answer?.data ?? {}) as Record<string, unknown>;
  if (response.ok && isAnswer({ application, saved })) return { application, saved } as Answer;
  const seconds = Number(response.headers.get('retry-after')) || 0;
  const passes = PASSES.has(response.status);
  throw new Failure(refusal(response.status, answer), passes, Math.min(seconds, 3_600) * SECOND);
}

/** Reads no further than an answer of FlowCore can be, whatever is at the address. */
async function startOf(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk);
    bytes += chunk.length;
    if (bytes > ANSWER_BYTES) break; // This also ends the connection.
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parse(text: string): Body | undefined {
  try {
    return JSON.parse(text) as Body;
  } catch {
    return undefined;
  }
}

const isAnswer = ({ application, saved }: { application: unknown; saved: unknown }): boolean =>
  typeof (application as Partial<Answer['application']> | undefined)?.name === 'string' &&
  typeof (saved as Partial<Answer['saved']> | undefined)?.version === 'number';

function reasonOf(error: unknown, timeoutMs: number): string {
  const { name, cause } = error as Error & { cause?: { code?: unknown } };
  if (name === 'TimeoutError') return `FlowCore didn't answer within ${timeoutMs / SECOND} seconds`;
  return `FlowCore can't be reached${typeof cause?.code === 'string' ? ` (${cause.code})` : ''}`;
}

/** What FlowCore says about a refused message, in one line. */
function refusal(status: number, answer: Body | undefined): string {
  const { message, details } = answer?.error ?? {};
  if (typeof message !== 'string') return `the address answered with status ${status}, not as FlowCore does`;
  if (status === 401)
    return "FlowCore doesn't know this key. It may have been replaced or removed. To give your app a new one: npx flowcore-connect init --new-key";
  const [first] = Array.isArray(details) ? details : [];
  const whole = first ? `${message} (${String(first.path)}: ${String(first.message)})` : message;
  return whole.length > MESSAGE_LENGTH ? `${whole.slice(0, MESSAGE_LENGTH)}…` : whole;
}
