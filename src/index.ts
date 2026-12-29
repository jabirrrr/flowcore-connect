import { findRoutes } from './express.js';
import { type Log, reasonIn, writeLine } from './log.js';
import {
  checkAddress,
  describeProject,
  isEnvironment,
  ownVersion,
  projectFolder,
  readSettings,
} from './project.js';
import { type Environment, KEY_PATTERN, printable, PROTOCOL, type RegisterMessage } from './protocol.js';

export type { Environment, Manifest, Method, RegisterMessage, Route } from './protocol.js';

export interface FlowCoreOptions {
  /** The key of this app. Otherwise FLOWCORE_API_KEY is used. */
  apiKey?: string | undefined;
  /** The address of FlowCore. Otherwise FLOWCORE_URL is used. */
  url?: string | undefined;
  /** Where the app runs. When it is given, a key for another environment is refused. */
  environment?: Environment | undefined;
  /** Where messages go. Normally the console; false for nowhere. */
  log?: Log | false | undefined;
}

export type ConnectResult =
  /** `changed` is false when FlowCore already knew all of it. */
  | { ok: true; application: string; version: number; changed: boolean }
  /** `retries` says whether it is tried again by itself. */
  | { ok: false; reason: string; retries: boolean };

const TIMEOUT_MS = 5_000;
/** FlowCore's answers are far shorter. */
const ANSWER_BYTES = 64 * 1024;
const SECOND = 1_000;
/** After a failure that can pass. The last one is repeated. */
const PAUSES_MS = [10 * SECOND, 60 * SECOND, 600 * SECOND, 3_600 * SECOND];
/** These can pass. Every other refusal needs a person, so repeating the same call would be useless. */
const PASSES = new Set([408, 425, 429, 500, 502, 503, 504]);

class Failure extends Error {
  constructor(
    message: string,
    readonly passes: boolean,
    readonly afterMs = 0,
  ) {
    super(message);
  }
}

/** Connects an app to FlowCore. Whatever goes wrong here, the app goes on: nothing in it throws or waits. */
export class FlowCore {
  readonly #options: FlowCoreOptions;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: FlowCoreOptions = {}) {
    this.#options = options ?? {};
  }

  /** Exactly what `connect` would send. Sends nothing. */
  preview(app: unknown): RegisterMessage {
    const folder = projectFolder();
    const environment = this.#options.environment ?? readSettings(folder).FLOWCORE_ENVIRONMENT;
    if (environment !== undefined && !isEnvironment(environment)) {
      throw new Error('The environment has to be production, staging or development');
    }
    return {
      protocol: PROTOCOL,
      sdk: { name: 'flowcore-connect', version: ownVersion() },
      ...(environment && { environment }),
      manifest: { ...describeProject(folder), ...findRoutes(app) },
    };
  }

  /**
   * Tells FlowCore which routes this app has. Call it after the last route was added. It never throws, and
   * takes 5 seconds at most. If FlowCore can't be reached, it is tried again later, without holding up the
   * process or its end.
   */
  async connect(app: unknown): Promise<ConnectResult> {
    clearTimeout(this.#timer);
    return this.#attempt(app, 0);
  }

  async #attempt(app: unknown, count: number): Promise<ConnectResult> {
    try {
      const { application, manifest } = await this.#send(this.preview(app));
      const name = printable(application.name);
      const { version, changed } = manifest;
      const news = changed ? `version ${version} is new` : 'nothing has changed';
      this.#log(`Connected as "${name}" (${application.environment}), ${news}.`);
      return { ok: true, application: name, version, changed };
    } catch (error) {
      const message = reasonIn(error);
      if (!(error instanceof Failure && error.passes)) {
        this.#log(`Not connected: ${message}. Your app isn't affected.`);
        return { ok: false, reason: message, retries: false };
      }
      const pause = Math.max(PAUSES_MS[Math.min(count, PAUSES_MS.length - 1)]!, error.afterMs);
      // Once is enough: FlowCore can be away for a long time.
      if (count === 0)
        this.#log(`Not connected yet: ${message}. It is tried again. Your app isn't affected.`);
      // Not all at the same moment, when many copies of an app wait for FlowCore.
      this.#timer = setTimeout(() => void this.#attempt(app, count + 1), pause * (1 + Math.random() / 5));
      this.#timer.unref();
      return { ok: false, reason: message, retries: true };
    }
  }

  async #send(message: RegisterMessage): Promise<Answer> {
    const settings = readSettings(projectFolder());
    const key = this.#options.apiKey ?? settings.FLOWCORE_API_KEY;
    const address = this.#options.url ?? settings.FLOWCORE_URL;
    if (!key) throw new Error('FLOWCORE_API_KEY is not set');
    if (!KEY_PATTERN.test(key)) throw new Error('FLOWCORE_API_KEY is not an app key. One begins with fcapp_');
    if (!address) throw new Error('FLOWCORE_URL is not set');
    const url = `${checkAddress(address)}/api/v1/connect/register`;

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
        // The key must not travel on to wherever an answer points.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await startOf(response);
    } catch (error) {
      throw new Failure(reasonOf(error), true);
    }
    const answer = parse(text);
    if (response.ok && isAnswer(answer?.data)) return answer.data;
    const seconds = Number(response.headers.get('retry-after')) || 0;
    const passes = PASSES.has(response.status);
    throw new Failure(refusal(response.status, answer), passes, Math.min(seconds, 3_600) * SECOND);
  }

  #log(line: string): void {
    const { log } = this.#options;
    if (log !== false) writeLine(line, log);
  }
}

interface Answer {
  application: { name: string; environment: string };
  manifest: { version: number; changed: boolean };
}
interface Body {
  data?: unknown;
  error?: { message?: unknown; details?: { path?: unknown; message?: unknown }[] };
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

function isAnswer(data: unknown): data is Answer {
  const { application, manifest } = (data ?? {}) as Partial<Answer>;
  return typeof application?.name === 'string' && typeof manifest?.version === 'number';
}

function reasonOf(error: unknown): string {
  const { name, cause } = error as Error & { cause?: { code?: unknown } };
  if (name === 'TimeoutError') return `FlowCore didn't answer within ${TIMEOUT_MS / SECOND} seconds`;
  return `FlowCore can't be reached${typeof cause?.code === 'string' ? ` (${cause.code})` : ''}`;
}

/** What FlowCore says about a refused message, in one line. */
function refusal(status: number, answer: Body | undefined): string {
  const { message, details } = answer?.error ?? {};
  if (typeof message !== 'string') return `the address answered with status ${status}, not as FlowCore does`;
  if (status === 401)
    return "FlowCore doesn't know this key. It may have been replaced or removed. To give your app a new one: npx flowcore-connect init --new-key";
  const [first] = Array.isArray(details) ? details : [];
  return first ? `${message} (${String(first.path)}: ${String(first.message)})` : message;
}
