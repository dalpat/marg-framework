// The tables of the app, from the migrations in database/migrations (`marg db:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a migration changes;
// `marg db:types --check` fails when it is out of date. Names are the database names (snake_case).

import type { ColumnType, Generated } from 'marg/db'

export type JsonValue = JsonArray | JsonObject | JsonPrimitive
export type JsonArray = JsonValue[]
export type JsonObject = { [key: string]: JsonValue | undefined }
export type JsonPrimitive = boolean | number | string | null

/** A Date on PostgreSQL, MySQL and MariaDB; text on SQLite. Models give a Date. */
export type Timestamp = Date | string
/** The parsed value on PostgreSQL and MySQL; text on SQLite. Written as JSON text. Models give the value. */
export type Json = ColumnType<JsonValue, string, string>

export interface CacheTable {
  key: string
  value: string
  expiration: number
}

export interface CacheLocksTable {
  key: string
  owner: string
  expiration: number
}

export interface PersonalAccessTokensTable {
  id: Generated<number>
  tokenable_type: string
  tokenable_id: number
  name: string
  token: string
  abilities: Json | null
  last_used_at: Timestamp | null
  expires_at: Timestamp | null
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

export interface SessionsTable {
  id: string
  user_id: number | null
  ip_address: string | null
  user_agent: string | null
  payload: string
  last_activity: number
}

export interface UsersTable {
  id: Generated<number>
  name: string
  email: string
  email_verified_at: Timestamp | null
  password: string
  remember_token: string | null
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

/** Every table, by name. */
export interface DB {
  cache: CacheTable
  cache_locks: CacheLocksTable
  personal_access_tokens: PersonalAccessTokensTable
  sessions: SessionsTable
  users: UsersTable
}

/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */
export interface Casts {
  personal_access_tokens: {
    abilities: 'json'
    last_used_at: 'date'
    expires_at: 'date'
    created_at: 'date'
    updated_at: 'date'
  }
  users: {
    email_verified_at: 'date'
    created_at: 'date'
    updated_at: 'date'
  }
}

declare module 'marg/db' {
  interface DatabaseTables extends DB {}
  interface DatabaseCasts extends Casts {}
}
