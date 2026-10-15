import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_initial.js';

/** Ordered list of schema migrations. Never edit a migration that has shipped; add a new one. */
export const migrations: Record<string, Migration> = {
  '0001_initial': m0001,
};
