// The tables of the app, from the migrations in database/migrations (`marg db:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a migration changes;
// `marg db:types --check` fails when it is out of date. Names are the database names (snake_case).

import type { Generated } from 'marg/db'

/** A Date on PostgreSQL, MySQL and MariaDB; text on SQLite. Models give a Date. */
export type Timestamp = Date | string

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
  users: UsersTable
}

/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */
export interface Casts {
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
