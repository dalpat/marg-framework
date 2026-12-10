// The tables of the database (sqlite), as `marg db:types` read them.
// Generated: do not edit. Run `marg db:types` after changing the database (`marg serve`
// does it for you after migrations). Names are the database names (snake_case).

import type { Generated } from 'marg/db'

export interface UsersTable {
  id: Generated<number>
  name: string
  email: string
  email_verified_at: string | null
  password: string
  remember_token: string | null
  created_at: string | null
  updated_at: string | null
}

/** Every table, by name. */
export interface DB {
  users: UsersTable
}

declare module 'marg/db' {
  interface DatabaseTables extends DB {}
}
