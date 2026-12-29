import type { Method } from '../protocol.js';

/** What FlowCore takes. More than that is left out. */
export const BACKEND_LIMITS = {
  routes: 1_000,
  /** Errors, tables, and columns with fixed words: this many of each. */
  entries: 500,
  /** Names in one list, such as the columns of a table. */
  names: 100,
  nameLength: 100,
  pathLength: 300,
  messageLength: 300,
  /** All of it, as JSON. */
  bytes: 300 * 1024,
} as const;

/**
 * What can be found by reading the source of a backend. Names only: no code, no value, nothing from a
 * database. `null` always means "couldn't be told", never "there is none".
 */
export interface Backend {
  /** From package.json. */
  name: string | null;
  framework: { name: 'express'; version: string | null } | null;
  /** How many files were read. */
  files: number;
  routes: BackendRoute[];
  /** Routes that were seen but can't be written down, because their address is a pattern or made at run time. */
  unreadableRoutes: number;
  /** The errors that the app gives a name to. */
  errors: BackendError[];
  tables: Table[];
  /** Columns that only take certain words, such as a status. */
  states: States[];
  /** Names of the servers that the app calls. */
  services: string[];
  jobs: Job[];
}

export interface BackendRoute {
  method: Method;
  /** As the app wrote it, such as /api/clients/:id. */
  path: string;
  /** File and line, such as src/routes/clients.js:41. */
  at: string;
  /** The function that does the work. */
  does: string | null;
  /** The fields that it reads from the body. */
  body: Field[] | null;
  /** The fields that it reads from the address, after the question mark. */
  query: Field[] | null;
  /** The names in the answer. */
  gives: string[] | null;
  /** The named errors that this route can answer with. What nearly every route can do is left out. */
  errors: string[];
  reads: string[];
  writes: string[];
  services: string[];
}

export interface Field {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'object' | 'array' | null;
  required: boolean | null;
}

export interface BackendError {
  name: string;
  status: number | null;
  message: string | null;
}

export interface Table {
  name: string;
  columns: string[];
}

export interface States {
  table: string;
  column: string;
  values: string[];
}

/** Something that the clock starts. */
export interface Job {
  /** Five fields, as in cron. */
  schedule: string;
  /** The address that is called, or null for a function in the app. */
  path: string | null;
}

/** One file of the backend: its path from the folder of the backend, with /, and its text. */
export interface SourceFile {
  path: string;
  text: string;
}
