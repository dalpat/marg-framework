/**
 * The types of models. They come from `database/types.ts` (written by `marg db:types`), one table
 * at a time: a model only knows its own table, so type checks stay fast with many tables.
 */
import type { Insertable, Selectable, Updateable } from 'kysely'
import type { DatabaseCasts, DatabaseTables } from '../db/manager.js'

/** The name of a table in `database/types.ts`. */
export type TableName = keyof DatabaseTables & string

/**
 * Checks a table name where an app names its table (`Model<'posts'>`). A name that is not in
 * `database/types.ts` gives a type error that says what to do:
 * `Type '"posts"' does not satisfy the constraint '"Table 'posts' is not in database/types.ts. Run: marg db:types"'`.
 */
export type KnownTable<T extends string> = [T] extends [TableName]
  ? unknown
  : `Table '${T}' is not in database/types.ts. Run: marg db:types`

/** Marks a model instance with its table (for the types; nothing is stored under it). */
export const tableMark: unique symbol = Symbol('marg.table')
/**
 * Marks a model instance with its policy, the second type argument of `Model<'posts', PostPolicy>`
 * (for the types; nothing is stored under it).
 */
export const policyMark: unique symbol = Symbol('marg.policy')
/** Marks a relation with what it loads (for the types; nothing is stored under it). */
export const relationMark: unique symbol = Symbol('marg.relation')

/** Any model instance. */
export interface AnyModel {
  readonly [tableMark]: TableName
}

/** The table of a model instance: `TableOf<Post>` is `'posts'`. */
export type TableOf<M> = M extends { readonly [tableMark]: infer T extends TableName } ? T : never

/**
 * The policy a model names in its `extends` line: `PolicyOf<Post>` is `PostPolicy` for
 * `class Post extends Model<'posts', PostPolicy>`, and `never` for a model without one.
 */
export type PolicyOf<M> = M extends { readonly [policyMark]?: infer Policy }
  ? unknown extends Policy
    ? never
    : Policy
  : never

/** `author_id` → `authorId` (the same rule the models use at run time). */
export type CamelCase<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<CamelCase<Tail>>}`
  : S

/** Any JSON value: what a `json` column gives. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

type Raw<T extends TableName> = DatabaseTables[T]
type CastsOf<T extends TableName> = T extends keyof DatabaseCasts
  ? DatabaseCasts[T]
  : Record<never, never>

interface ReadCasts {
  boolean: boolean
  date: Date
  json: JsonValue
  decimal: string
}
interface WriteCasts {
  boolean: boolean
  date: Date | string
  json: JsonValue
  decimal: number | string
}

type Cast<T extends TableName, K, Value, Casts> = K extends keyof CastsOf<T>
  ? Casts[CastsOf<T>[K] & keyof Casts] | Extract<Value, null | undefined>
  : Value

/** The fields of a model as it is read: camelCase names, casts applied. */
export type Attributes<T extends TableName> = {
  -readonly [K in keyof Selectable<Raw<T>> as K extends string ? CamelCase<K> : never]: Cast<
    T,
    K,
    Selectable<Raw<T>>[K],
    ReadCasts
  >
}

/** What `Post.create()` takes: required fields are required; ids, defaults and nulls are optional. */
export type NewAttributes<T extends TableName> = {
  [K in keyof Insertable<Raw<T>> as K extends string ? CamelCase<K> : never]: Cast<
    T,
    K,
    Insertable<Raw<T>>[K],
    WriteCasts
  >
}

/** What `post.update()` and `query.update()` take: any of the fields. */
export type ChangedAttributes<T extends TableName> = {
  [K in keyof Updateable<Raw<T>> as K extends string ? CamelCase<K> : never]?: Cast<
    T,
    K,
    Updateable<Raw<T>>[K],
    WriteCasts
  >
}

/** The column names of a model (camelCase): `ColumnOf<Post>` is `'id' | 'title' | …`. */
export type ColumnOf<M> = keyof Attributes<TableOf<M>> & string

/** The value of a column, as a `where` compares it (dates may be strings). */
export type ColumnValue<M, K extends ColumnOf<M>> = WhereValue<Attributes<TableOf<M>>[K]>
type WhereValue<V> = V extends Date ? Date | string : V

/**
 * What a relation loads, for the types. `Nullable` is `'fromName'` for a `belongsTo` whose key is
 * guessed from the method name (`author()` → `authorId`): the key column decides.
 */
export interface RelationInfo<
  Kind extends RelationKind,
  Related,
  Nullable extends boolean | 'fromName',
> {
  readonly kind: Kind
  readonly related: Related
  readonly nullable: Nullable
}
export type RelationKind = 'one' | 'many'

/** Anything a relation method returns. */
export interface AnyRelation {
  readonly [relationMark]: RelationInfo<RelationKind, AnyModel, boolean | 'fromName'>
}

/** The methods every model has (never relations). */
export type ModelMethodName =
  | 'save'
  | 'update'
  | 'delete'
  | 'refresh'
  | 'load'
  | 'relationLoaded'
  | 'toJSON'

/** The names of a model's relation methods: `RelationName<Post>` is `'author' | 'comments'`. */
export type RelationName<M> = {
  [K in keyof M]-?: K extends ModelMethodName ? never : M[K] extends () => AnyRelation ? K : never
}[keyof M] &
  string

/** The model a relation of `M` loads. */
export type RelatedOf<M, K extends keyof M> = M[K] extends () => {
  readonly [relationMark]: RelationInfo<RelationKind, infer Related, boolean | 'fromName'>
}
  ? Related
  : never

type Depth = [never, 0, 1, 2, 3]

/**
 * What `.with()` accepts: a relation name, or a path to a relation of a relation
 * (`'comments.author'`), up to four levels deep.
 */
export type RelationPath<M, D extends number = 3> = [D] extends [never]
  ? never
  : {
      [K in RelationName<M>]: K | `${K}.${RelationPath<RelatedOf<M, K>, Depth[D]>}`
    }[RelationName<M>]

type Head<P extends string> = P extends `${infer H}.${string}` ? H : P
type Tail<P extends string, H extends string> = P extends `${H}.${infer T}` ? T : never

type LoadedValue<M, K extends keyof M, Rest extends string> = M[K] extends () => {
  readonly [relationMark]: RelationInfo<infer Kind, infer Related, infer Nullable>
}
  ? Kind extends 'many'
    ? Loaded<Related, Rest>[]
    : IsNullable<M, K, Nullable> extends true
      ? Loaded<Related, Rest> | null
      : Loaded<Related, Rest>
  : never

/** A `belongsTo` with a guessed key (`author` → `authorId`) is nullable when that column is. */
type IsNullable<M, K, Nullable> = Nullable extends 'fromName'
  ? `${K & string}Id` extends keyof Attributes<TableOf<M>>
    ? null extends Attributes<TableOf<M>>[`${K & string}Id`]
      ? true
      : false
    : false
  : Nullable

/**
 * A model with relations loaded: `Loaded<Post, 'author' | 'comments.author'>` has `post.author`
 * (a `User`) and `post.comments` (comments, each with its `author`). `.with()` gives this type.
 */
export type Loaded<M, P extends string> = [P] extends [never]
  ? M
  : Omit<M, Head<P>> & { readonly [tableMark]: TableOf<M> } & {
      [K in Head<P> & keyof M]: LoadedValue<M, K, Tail<P, K & string>>
    }
