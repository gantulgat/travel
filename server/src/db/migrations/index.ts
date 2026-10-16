import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_initial.js';
import * as m0002 from './0002_apple_identity_tokens.js';

/** Ordered list of schema migrations. Never edit a migration that has shipped; add a new one. */
export const migrations: Record<string, Migration> = {
  '0001_initial': m0001,
  '0002_apple_identity_tokens': m0002,
};
