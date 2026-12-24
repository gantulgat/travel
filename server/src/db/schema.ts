import type { ColumnType, Generated, Insertable, JSONColumnType, Selectable, Updateable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
/** bigint identity columns are returned by node-postgres as strings. */
type BigIntId = ColumnType<string, never, never>;

export interface UserPreferences {
  timezone?: string;
  units?: 'metric' | 'imperial';
  /** Per-metric ordered list of preferred source keys, e.g. { steps: ['apple_health:com.apple.health'] }. */
  sourcePriority?: Record<string, string[]>;
}

export interface UsersTable {
  id: Generated<string>;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  /** Written as a JSON string (JSON.stringify), read back as an object. */
  preferences: JSONColumnType<UserPreferences, string | undefined, string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UserIdentitiesTable {
  id: Generated<string>;
  user_id: string;
  provider: 'google' | 'microsoft' | 'apple';
  subject: string;
  email: string | null;
  created_at: Generated<Date>;
  last_login_at: Generated<Date>;
  /** Provider refresh token (TokenCipher envelope); kept for Apple so it can be revoked. */
  provider_refresh_token_enc: string | null;
  /** Client ID the provider refresh token was issued to (needed to revoke it). */
  provider_client_id: string | null;
}

export interface RefreshTokensTable {
  id: Generated<string>;
  user_id: string;
  family_id: string;
  token_hash: string;
  expires_at: Timestamp;
  created_at: Generated<Date>;
  revoked_at: NullableTimestamp;
  replaced_by: string | null;
  user_agent: string | null;
}

export interface DevicesTable {
  id: Generated<string>;
  user_id: string;
  platform: string;
  model: string | null;
  os_version: string | null;
  app_version: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  last_sync_at: NullableTimestamp;
}

export interface HealthSamplesTable {
  id: BigIntId;
  user_id: string;
  type: string;
  value: number;
  unit: string;
  start_time: Timestamp;
  end_time: Timestamp;
  source_platform: string;
  source_app: string | null;
  source_device: string | null;
  external_id: string;
  metadata: JSONColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface WorkoutsTable {
  id: Generated<string>;
  user_id: string;
  source_platform: string;
  source_app: string | null;
  external_id: string;
  activity_type: string;
  name: string | null;
  start_time: Timestamp;
  end_time: Timestamp;
  duration_seconds: number;
  distance_meters: number | null;
  energy_kcal: number | null;
  avg_heart_rate: number | null;
  max_heart_rate: number | null;
  elevation_gain_meters: number | null;
  metadata: JSONColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type ConnectionStatus = 'active' | 'reauth_required' | 'error';

export interface IntegrationConnectionsTable {
  id: Generated<string>;
  user_id: string;
  provider: string;
  external_user_id: string | null;
  access_token_enc: string;
  refresh_token_enc: string | null;
  token_expires_at: NullableTimestamp;
  scopes: string | null;
  status: ColumnType<ConnectionStatus, ConnectionStatus | undefined, ConnectionStatus>;
  last_sync_at: NullableTimestamp;
  /** Upper bound of the last successful sync window. */
  last_sync_cursor: NullableTimestamp;
  last_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface OAuthStatesTable {
  state: string;
  user_id: string;
  provider: string;
  code_verifier: string | null;
  app_redirect_uri: string;
  expires_at: Timestamp;
  created_at: Generated<Date>;
}

export interface AuditEventsTable {
  id: BigIntId;
  user_id: string | null;
  action: string;
  ip: string | null;
  user_agent: string | null;
  details: JSONColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
}

export interface Database {
  users: UsersTable;
  user_identities: UserIdentitiesTable;
  refresh_tokens: RefreshTokensTable;
  devices: DevicesTable;
  health_samples: HealthSamplesTable;
  workouts: WorkoutsTable;
  integration_connections: IntegrationConnectionsTable;
  oauth_states: OAuthStatesTable;
  audit_events: AuditEventsTable;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserIdentity = Selectable<UserIdentitiesTable>;
export type UserUpdate = Updateable<UsersTable>;
export type Workout = Selectable<WorkoutsTable>;
export type HealthSample = Selectable<HealthSamplesTable>;
export type IntegrationConnection = Selectable<IntegrationConnectionsTable>;
