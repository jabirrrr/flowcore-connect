import { Failure, post } from './api.js';
import { findRoutes } from './express.js';
import { type Log, reasonIn, writeLine } from './log.js';
import { describeProject, isEnvironment, ownVersion, projectFolder, readSettings } from './project.js';
import { type Environment, printable, PROTOCOL, type RegisterMessage } from './protocol.js';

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
const SECOND = 1_000;
/** After a failure that can pass. The last one is repeated. */
const PAUSES_MS = [10 * SECOND, 60 * SECOND, 600 * SECOND, 3_600 * SECOND];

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
      const { application, saved } = await post(
        '/connect/register',
        this.preview(app),
        this.#options,
        TIMEOUT_MS,
      );
      const name = printable(application.name);
      const { version, changed } = saved;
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

  #log(line: string): void {
    const { log } = this.#options;
    if (log !== false) writeLine(line, log);
  }
}
