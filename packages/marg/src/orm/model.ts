// biome-ignore-all lint/complexity/noThisInStatic: static methods use `this`, the model class they are called on (`Post.query()` queries posts).
import type { DatabaseTables } from '../db/manager.js'
import { ModelError, ModelNotFoundException } from './errors.js'
import type { FactoryFor } from './factory.js'
// Sets up `Model.factory()`, also for apps that import models only from marg/auth.
import './factory.js'
import { callRelation, modelMeta, runningRelationName, setModelBase } from './model-meta.js'
import { runtime, snapshot, stateOf } from './model-state.js'
import type { Paginator } from './paginator.js'
import { type KeyOf, ModelQuery, type Operator, type Query, type Scopes } from './query.js'
import {
  BelongsTo,
  BelongsToMany,
  HasMany,
  HasOne,
  type RelatedClass,
  type Relation,
  relationDefaults,
} from './relations.js'
import {
  attributesToRow,
  executor,
  freshTimestamp,
  type ModelClassLike,
  rowToAttributes,
  tableInfo,
} from './table-info.js'
import {
  type AnyModel,
  type Attributes,
  type ChangedAttributes,
  type ColumnOf,
  type ColumnValue,
  type KnownTable,
  type Loaded,
  type NewAttributes,
  policyMark,
  type RelationPath,
  type TableName,
  type TableOf,
  tableMark,
} from './types.js'

/** A model class: `Post` itself (not a post). */
export interface ModelClass<M extends AnyModel = AnyModel> extends ModelStatics {
  new (attributes?: never): M
}

/** The settings a model class can change. */
export interface ModelStatics {
  /** The table, when it is not the plural of the class name (`static override table = 'people'`). */
  table?: string | undefined
  /** Fill `createdAt` and `updatedAt` when saving. Default: true (when the table has them). */
  timestamps: boolean
  /** Fields left out of JSON: `static override hidden = ['password', 'rememberToken']`. */
  hidden: readonly string[]
  /** The column route model binding looks up (`/posts/:post`), and `route()` puts in URLs. */
  routeKey: string
}

type Key = string | number
type Nullable<T extends TableName, K> = K extends keyof Attributes<T>
  ? null extends Attributes<T>[K]
    ? true
    : false
  : false
type PivotColumn<P> = [P] extends [never]
  ? string
  : P extends keyof DatabaseTables
    ? keyof DatabaseTables[P] & string
    : string

/**
 * The model base. Use it as `Model<'posts'>`: the table name gives the fields their types (from
 * `database/types.ts`), so a model has no field list. A model with a policy names it second:
 * `Model<'posts', PostPolicy>`.
 */
class ModelBase<T extends TableName, Policy = never> {
  declare readonly [tableMark]: T
  /** The model's policy, for the types only: `user.can('update', post)` checks its methods. */
  declare readonly [policyMark]?: Policy

  /** The table, when it is not the plural of the class name. */
  static table: string | undefined = undefined
  /** Fill `createdAt` and `updatedAt` when saving (when the table has them). */
  static timestamps = true
  /** Fields left out of JSON, like Laravel's `$hidden`. */
  static hidden: readonly string[] = []
  /**
   * The column a route parameter is looked up by (`/posts/:post` in `show(post: Post)`), and the
   * one `route('posts.show', { post })` puts in the URL: `static override routeKey = 'slug'`.
   * Like Laravel's `getRouteKeyName()`. Default: `id`.
   */
  static routeKey = 'id'

  /** A new model, not saved yet: `new Post({ title: 'Hello' })`, then `await post.save()`. */
  constructor(attributes?: Partial<NewAttributes<T>>) {
    modelMeta(new.target)
    if (attributes !== undefined) Object.assign(this, attributes)
  }

  // ----- Saving -----

  /**
   * Saves the model: inserts it when it is new (then it has its id and the database's defaults),
   * else updates the fields that changed. Fills `createdAt` / `updatedAt`.
   */
  async save(): Promise<this> {
    const model = this.constructor as ModelClassLike
    const info = await tableInfo(model)
    const state = stateOf(this)
    const timestamps = model.timestamps !== false
    const now = freshTimestamp()
    const fields = this as unknown as Record<string, unknown>

    if (!state.exists) {
      if (timestamps && info.columns.has('createdAt')) fields.createdAt ??= now
      if (timestamps && info.columns.has('updatedAt')) fields.updatedAt ??= now
      const row = attributesToRow(info, ownFields(this), model.name)
      const db = executor()
      const insert =
        Object.keys(row).length === 0
          ? db.insertInto(info.table).defaultValues()
          : db.insertInto(info.table).values(row)
      let saved: Record<string, unknown> | undefined
      if (info.family === 'mysql') {
        // MySQL has no RETURNING: read the row back by its id (a table with no id: as written).
        const result = await insert.executeTakeFirst()
        const id = row.id ?? (result.insertId === undefined ? undefined : Number(result.insertId))
        if (info.byName.has('id') && id !== undefined && id !== 0) {
          saved = await db
            .selectFrom(info.table)
            .selectAll()
            .where('id', '=', id)
            .executeTakeFirst()
        }
      } else {
        saved = await insert.returningAll().executeTakeFirst()
      }
      if (saved !== undefined) Object.assign(this, rowToAttributes(info, saved))
      state.exists = true
      state.original = snapshot(ownFields(this))
      return this
    }

    const changed = dirtyFields(this, state.original)
    if (Object.keys(changed).length === 0) return this
    if (timestamps && info.columns.has('updatedAt') && !('updatedAt' in changed)) {
      fields.updatedAt = now
      changed.updatedAt = now
    }
    await executor()
      .updateTable(info.table)
      .set(attributesToRow(info, changed, model.name))
      .where('id', '=', this.keyForSave())
      .execute()
    state.original = snapshot(ownFields(this))
    return this
  }

  /** Changes fields and saves: `await post.update({ title: 'New title' })`. */
  async update(attributes: ChangedAttributes<T>): Promise<this> {
    Object.assign(this, attributes)
    return this.save()
  }

  /** Deletes the model's row. */
  async delete(): Promise<void> {
    const model = this.constructor as ModelClassLike
    const info = await tableInfo(model)
    await executor().deleteFrom(info.table).where('id', '=', this.keyForSave()).execute()
    stateOf(this).exists = false
  }

  /** Reads the model again from the database (and its loaded relations). */
  async refresh(): Promise<this> {
    const model = this.constructor as ModelClassLike
    const info = await tableInfo(model)
    const row = await executor()
      .selectFrom(info.table)
      .selectAll()
      .where('id', '=', this.keyForSave())
      .executeTakeFirst()
    if (row === undefined) throw new ModelNotFoundException(model.name, [this.keyForSave()])
    const state = stateOf(this)
    Object.assign(this, rowToAttributes(info, row))
    state.original = snapshot(ownFields(this))
    const loaded = [...state.relations.keys()]
    if (loaded.length > 0) await runtime.loadRelations?.([this], loaded)
    return this
  }

  /** Loads relations on this model (one query each): `await post.load('author', 'comments')`. */
  async load<P extends RelationPath<this>>(...relations: P[]): Promise<Loaded<this, P>> {
    await runtime.loadRelations?.([this], relations)
    return this as unknown as Loaded<this, P>
  }

  /** True when the relation is loaded. */
  relationLoaded(relation: RelationPath<this>): boolean {
    return stateOf(this).relations.has(relation)
  }

  /** The model as JSON: its fields (camelCase) and its loaded relations, without `hidden` fields. */
  toJSON(): Record<string, unknown> {
    const model = this.constructor as ModelClassLike
    const hidden = new Set(model.hidden ?? [])
    const json: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(this)) {
      if (!hidden.has(key)) json[key] = value
    }
    for (const [key, value] of stateOf(this).relations) {
      if (!hidden.has(key)) json[key] = value
    }
    return json
  }

  // ----- Relations -----

  /**
   * This model points to another: `posts.author_id` holds a user's id. The key is guessed from the
   * method name (`author()` → `authorId`); give it when it differs: `belongsTo(User, 'userId')`.
   */
  protected belongsTo<
    R extends AnyModel,
    F extends (keyof Attributes<T> & string) | undefined = undefined,
  >(
    related: ModelClass<R>,
    foreignKey?: F,
    ownerKey?: ColumnOf<R>,
  ): BelongsTo<R, F extends string ? Nullable<T, F> : 'fromName'> & Scopes<R> {
    return new BelongsTo(
      this,
      related as unknown as RelatedClass,
      runningRelationName(),
      foreignKey,
      ownerKey ?? 'id',
    ) as BelongsTo<R, F extends string ? Nullable<T, F> : 'fromName'> & Scopes<R>
  }

  /** One row of another table points to this model: `user.profile()` (`profiles.user_id`). */
  protected hasOne<R extends AnyModel>(
    related: ModelClass<R>,
    foreignKey?: ColumnOf<R>,
    localKey?: keyof Attributes<T> & string,
  ): HasOne<R> & Scopes<R> {
    return new HasOne<R>(
      this,
      related as unknown as RelatedClass,
      runningRelationName(),
      foreignKey ?? relationDefaults.foreignKeyFor(this.constructor),
      localKey ?? 'id',
    ) as HasOne<R> & Scopes<R>
  }

  /** Rows of another table point to this model: `post.comments()` (`comments.post_id`). */
  protected hasMany<R extends AnyModel>(
    related: ModelClass<R>,
    foreignKey?: ColumnOf<R>,
    localKey?: keyof Attributes<T> & string,
  ): HasMany<R> & Scopes<R> {
    return new HasMany<R>(
      this,
      related as unknown as RelatedClass,
      runningRelationName(),
      foreignKey ?? relationDefaults.foreignKeyFor(this.constructor),
      localKey ?? 'id',
    ) as HasMany<R> & Scopes<R>
  }

  /**
   * Many to many, through a pivot table: `post.tags()` uses `post_tag` (`post_id`, `tag_id`).
   * Give the table and keys (database names) when they differ.
   */
  protected belongsToMany<R extends AnyModel, P extends TableName = never>(
    related: ModelClass<R>,
    table?: P,
    foreignPivotKey?: PivotColumn<P>,
    relatedPivotKey?: PivotColumn<P>,
  ): BelongsToMany<R> & Scopes<R> {
    return new BelongsToMany<R>(
      this,
      related as unknown as RelatedClass,
      runningRelationName(),
      table ?? relationDefaults.pivotTable(this.constructor, related),
      foreignPivotKey ?? relationDefaults.pivotKey(this.constructor),
      relatedPivotKey ?? relationDefaults.pivotKey(related),
    ) as BelongsToMany<R> & Scopes<R>
  }

  private keyForSave(): unknown {
    const id = (this as unknown as { id?: unknown }).id
    if (id === undefined || id === null) {
      throw new ModelError(`This ${this.constructor.name} has no id: it was never saved.`)
    }
    return id
  }

  // ----- Static: start a query -----

  /** A new query: `Post.query().where('published', true).get()`. */
  static query<M extends AnyModel>(this: ModelClass<M>): Query<M> {
    return new ModelQuery<M>(this, modelMeta(this).scopes) as Query<M>
  }

  /** Every row of the table. */
  static all<M extends AnyModel>(this: ModelClass<M>): Promise<M[]> {
    return newQuery(this).get()
  }

  /** The model with this id, or `null`. */
  static find<M extends AnyModel>(this: ModelClass<M>, id: KeyOf<M>): Promise<M | null> {
    return newQuery(this).find(id)
  }

  /** The model with this id; Nest answers 404 when there is none. */
  static findOrFail<M extends AnyModel>(this: ModelClass<M>, id: KeyOf<M>): Promise<M> {
    return newQuery(this).findOrFail(id)
  }

  /** The first row (by id), or `null`. */
  static first<M extends AnyModel>(this: ModelClass<M>): Promise<M | null> {
    return newQuery(this).first()
  }

  /** The first row where the condition holds: `User.firstWhere('email', email)`. */
  static firstWhere<M extends AnyModel, K extends ColumnOf<M>>(
    this: ModelClass<M>,
    column: K,
    value: ColumnValue<M, K> | null,
  ): Promise<M | null>
  static firstWhere<M extends AnyModel, K extends ColumnOf<M>>(
    this: ModelClass<M>,
    column: K,
    operator: Operator,
    value: ColumnValue<M, K> | null,
  ): Promise<M | null>
  static firstWhere(this: ModelClass, ...args: unknown[]): Promise<AnyModel | null> {
    const query = newQuery(this) as unknown as { where(...args: unknown[]): ModelQuery<AnyModel> }
    return query.where(...args).first()
  }

  /** A query with a condition: `Post.where('published', true).get()`. */
  static where<M extends AnyModel, K extends ColumnOf<M>>(
    this: ModelClass<M>,
    column: K,
    value: ColumnValue<M, K> | null,
  ): Query<M>
  static where<M extends AnyModel, K extends ColumnOf<M>>(
    this: ModelClass<M>,
    column: K,
    operator: Operator,
    value: ColumnValue<M, K> | null,
  ): Query<M>
  static where<M extends AnyModel>(
    this: ModelClass<M>,
    conditions: { [K in ColumnOf<M>]?: ColumnValue<M, K> | null },
  ): Query<M>
  static where(this: ModelClass, ...args: unknown[]): unknown {
    return (newQuery(this) as unknown as { where(...args: unknown[]): unknown }).where(...args)
  }

  /** A query where the column is one of the values. */
  static whereIn<M extends AnyModel, K extends ColumnOf<M>>(
    this: ModelClass<M>,
    column: K,
    values: readonly ColumnValue<M, K>[],
  ): Query<M> {
    return newQuery(this).whereIn(column, values)
  }

  /** A query where the column is empty. */
  static whereNull<M extends AnyModel>(this: ModelClass<M>, column: ColumnOf<M>): Query<M> {
    return newQuery(this).whereNull(column)
  }

  /** A query where the column has a value. */
  static whereNotNull<M extends AnyModel>(this: ModelClass<M>, column: ColumnOf<M>): Query<M> {
    return newQuery(this).whereNotNull(column)
  }

  /** A query that loads relations: `Post.with('author').get()`. */
  static with<M extends AnyModel, P extends RelationPath<M>>(
    this: ModelClass<M>,
    ...relations: P[]
  ): Query<Loaded<M, P>, M> {
    return newQuery(this).with(...relations)
  }

  /** A sorted query. */
  static orderBy<M extends AnyModel>(
    this: ModelClass<M>,
    column: ColumnOf<M>,
    direction: 'asc' | 'desc' = 'asc',
  ): Query<M> {
    return newQuery(this).orderBy(column, direction)
  }

  /** Newest first (by `createdAt`, or the column you give). */
  static latest<M extends AnyModel>(this: ModelClass<M>, column?: ColumnOf<M>): Query<M> {
    return newQuery(this).latest(column)
  }

  /** Oldest first (by `createdAt`, or the column you give). */
  static oldest<M extends AnyModel>(this: ModelClass<M>, column?: ColumnOf<M>): Query<M> {
    return newQuery(this).oldest(column)
  }

  /** At most this many rows. */
  static take<M extends AnyModel>(this: ModelClass<M>, count: number): Query<M> {
    return newQuery(this).take(count)
  }

  /** How many rows the table has. */
  static count<M extends AnyModel>(this: ModelClass<M>): Promise<number> {
    return newQuery(this).count()
  }

  /** One page of rows (see `paginate` on a query). */
  static paginate<M extends AnyModel>(
    this: ModelClass<M>,
    perPage?: number,
    page?: number,
  ): Promise<Paginator<M>> {
    return newQuery(this).paginate(perPage, page)
  }

  // ----- Static: write -----

  /** Creates and saves a model: `await Post.create({ title: 'Hello', authorId: 1 })`. */
  static async create<M extends AnyModel>(
    this: ModelClass<M>,
    attributes: NewAttributes<TableOf<M>>,
  ): Promise<M> {
    const model = new (this as unknown as new (attributes: object) => M)(attributes)
    await (model as unknown as { save(): Promise<unknown> }).save()
    return model
  }

  /** Deletes rows by id: `await Post.destroy([1, 2, 3])`. Returns how many were deleted. */
  static async destroy<M extends AnyModel>(
    this: ModelClass<M>,
    ids: KeyOf<M> | readonly KeyOf<M>[],
  ): Promise<number> {
    const list = (Array.isArray(ids) ? ids : [ids]) as Key[]
    if (list.length === 0) return 0
    return newQuery(this)
      .whereIn('id' as ColumnOf<M>, list as never)
      .delete()
  }

  /**
   * The model's factory (in `database/factories/`), for seeders and tests:
   * `await User.factory().count(10).create()`.
   */
  static factory<M extends AnyModel>(this: ModelClass<M>): FactoryFor<M> {
    return runtime.factoryFor?.(this) as FactoryFor<M>
  }
}

setModelBase(ModelBase.prototype)

function newQuery<M extends AnyModel>(model: ModelClass<M>): Query<M> {
  return new ModelQuery<M>(model, modelMeta(model).scopes) as Query<M>
}

/** The model's own fields (its attributes), without Marg's hidden state. */
function ownFields(model: object): Record<string, unknown> {
  return { ...model } as Record<string, unknown>
}

function dirtyFields(model: object, original: Record<string, unknown>) {
  const changed: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(model)) {
    if (!(key in original) || !sameValue(value, original[key])) changed[key] = value
  }
  return changed
}

function sameValue(a: unknown, b: unknown) {
  if (a === b) return true
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b)
  }
  return false
}

/** Loads relation paths (`'author'`, `'comments.author'`) into models: one query per relation. */
async function loadRelations(models: readonly object[], paths: readonly string[]) {
  if (models.length === 0) return
  const byHead = new Map<string, string[]>()
  for (const path of paths) {
    const [head = '', ...rest] = path.split('.')
    const nested = byHead.get(head) ?? []
    if (rest.length > 0) nested.push(rest.join('.'))
    byHead.set(head, nested)
  }
  const first = models[0] as object
  const meta = modelMeta(first.constructor as { prototype: object })
  for (const [name, nested] of byHead) {
    const method = meta.relations.get(name)
    if (method === undefined) {
      const known = [...meta.relations.keys()].join(', ') || 'none'
      throw new ModelError(
        `${first.constructor.name} has no relation '${name}'. Its relations are: ${known}. ` +
          'A relation is a method that returns this.belongsTo(…), this.hasOne(…), this.hasMany(…) or this.belongsToMany(…).',
      )
    }
    const relation = callRelation(first, name, method) as Relation<AnyModel, never>
    await relation.loadInto(models, name, nested)
  }
}
runtime.loadRelations = loadRelations

/**
 * The model base: `export class Post extends Model<'posts'> {}`. The fields come from
 * `database/types.ts` (camelCase), so there is no field list. Relations are methods; queries
 * start with `Post.query()`. A model with a policy names it second:
 * `export class Post extends Model<'posts', PostPolicy> {}` (Marg reads that line at start-up).
 */
export type Model<T extends TableName, Policy = never> = ModelBase<T, Policy> & Attributes<T>

/**
 * The `Model` class, with the table name (and the policy, if any) as its type arguments. A table
 * that is not in `database/types.ts` is a type error that says to run `marg db:types`.
 */
export interface ModelConstructor extends Omit<typeof ModelBase, 'prototype'> {
  new <T extends string & KnownTable<T>, Policy = never>(
    attributes?: Partial<NewAttributes<T & TableName>>,
  ): Model<T & TableName, Policy>
}

export const Model = ModelBase as unknown as ModelConstructor
