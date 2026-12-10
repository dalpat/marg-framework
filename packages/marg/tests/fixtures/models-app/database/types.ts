// The tables of the app, from the migrations in database/migrations (`marg db:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a migration changes;
// `marg db:types --check` fails when it is out of date. Names are the database names (snake_case).

import type { ColumnType, Generated } from 'marg/db'

export type JsonValue = JsonArray | JsonObject | JsonPrimitive
export type JsonArray = JsonValue[]
export type JsonObject = { [key: string]: JsonValue | undefined }
export type JsonPrimitive = boolean | number | string | null

/** true/false on PostgreSQL; 1/0 on SQLite, MySQL and MariaDB. Models give a boolean. */
export type Bool = boolean | number
/** A Date on PostgreSQL, MySQL and MariaDB; text on SQLite. Models give a Date. */
export type Timestamp = Date | string
/** The parsed value on PostgreSQL and MySQL; text on SQLite. Written as JSON text. Models give the value. */
export type Json = ColumnType<JsonValue, string, string>

export interface CommentsTable {
  id: Generated<number>
  post_id: number
  user_id: number
  body: string
  approved: Generated<Bool>
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

export interface PostTagTable {
  post_id: number
  tag_id: number
}

export interface PostsTable {
  id: Generated<number>
  user_id: number
  editor_id: number | null
  title: string
  body: string | null
  published: Generated<Bool>
  meta: Json | null
  published_at: Timestamp | null
  publish_on: Timestamp | null
  votes: Generated<number>
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

export interface ProfilesTable {
  id: Generated<number>
  user_id: number
  bio: string
}

export interface RoleUserTable {
  role_id: number
  user_id: number
}

export interface RolesTable {
  id: Generated<number>
  name: string
}

export interface TagsTable {
  id: Generated<number>
  name: string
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
  comments: CommentsTable
  post_tag: PostTagTable
  posts: PostsTable
  profiles: ProfilesTable
  role_user: RoleUserTable
  roles: RolesTable
  tags: TagsTable
  users: UsersTable
}

/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */
export interface Casts {
  comments: {
    approved: 'boolean'
    created_at: 'date'
    updated_at: 'date'
  }
  posts: {
    published: 'boolean'
    meta: 'json'
    published_at: 'date'
    publish_on: 'date'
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
