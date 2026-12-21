import { type Expression, type ExpressionBuilder, type SqlBool, sql } from 'kysely'
import { DB } from '../db/manager.js'
import { ModelError } from './errors.js'
import { modelMeta } from './model-meta.js'
import { stateOf } from './model-state.js'
import { camelCase, snakeCase } from './naming.js'
import { ModelQuery } from './query.js'
import {
  columnOf,
  executor,
  type ModelClassLike,
  type TableInfo,
  tableInfo,
  tableInfoByName,
  tableName,
  writeValue,
} from './table-info.js'
import { type AnyModel, type RelationInfo, relationMark } from './types.js'

// biome-ignore lint/suspicious/noExplicitAny: queries are built for any table at run time.
type AnyExpressionBuilder = ExpressionBuilder<any, any>
// biome-ignore lint/suspicious/noExplicitAny: see above.
type AnySelect = import('kysely').SelectQueryBuilder<any, any, any>

/** A model class with the static methods the relations use. @internal */
export interface RelatedClass extends ModelClassLike {
  create(attributes: object): Promise<object>
}

type Fields = Record<string, unknown>

/** What every relation shares: the model it belongs to, and the model it loads. */
export abstract class Relation<
  R extends AnyModel,
  Info extends RelationInfo<'one' | 'many', AnyModel, boolean | 'fromName'>,
> extends ModelQuery<R> {
  declare readonly [relationMark]: Info

  /** @internal */
  constructor(
    /** @internal The model the relation belongs to (`post` in `post.comments()`). */
    protected readonly parent: object,
    /** @internal The model the relation loads. */
    protected readonly related: RelatedClass,
    /** @internal The relation method's name (`comments`). */
    protected readonly relationName: string | undefined,
  ) {
    super(related, modelMeta(related).scopes)
  }

  /** @internal Loads the relation into each model (one query). */
  abstract loadInto(
    models: readonly object[],
    name: string,
    nested: readonly string[],
  ): Promise<void>

  /** @internal The model class it loads (`Comment` for `post.comments()`). */
  relatedModel(): RelatedClass {
    return this.related
  }

  /** @internal A fresh query of the related model with this relation's conditions and order. */
  protected relatedQuery(): ModelQuery<AnyModel> {
    const query = new ModelQuery<AnyModel>(this.related, modelMeta(this.related).scopes)
    return (query as unknown as { copyFrom(other: unknown): ModelQuery<AnyModel> }).copyFrom(this)
  }

  /** @internal */
  protected get parentName() {
    return this.parent.constructor.name
  }
}

/** A field of a model, by its TypeScript name. */
function fieldOf(model: object, property: string) {
  return (model as Fields)[property]
}

function uniqueKeys(values: readonly unknown[]) {
  return [...new Set(values.filter((value) => value !== null && value !== undefined))]
}

/** A key as a map key: numbers and numeric strings (PostgreSQL bigint) match. */
function keyOf(value: unknown) {
  return typeof value === 'bigint' ? Number(value) : value
}

/**
 * This model points to another one: `post.author()` where `posts.author_id` holds a user's id.
 * The key is guessed from the method name (`author()` → `authorId`), like Laravel.
 */
export class BelongsTo<
  R extends AnyModel,
  Nullable extends boolean | 'fromName' = 'fromName',
> extends Relation<R, RelationInfo<'one', R, Nullable>> {
  /** @internal */
  constructor(
    parent: object,
    related: RelatedClass,
    relationName: string | undefined,
    private readonly foreignKey: string | undefined,
    private readonly ownerKey: string,
  ) {
    super(parent, related, relationName)
  }

  /** @internal The key column on the parent (camelCase). */
  private key(): string {
    if (this.foreignKey !== undefined) return this.foreignKey
    if (this.relationName === undefined) {
      throw new ModelError(
        `${this.parentName}: belongsTo() can't guess its key here. Give it: this.belongsTo(${this.related.name}, 'userId').`,
      )
    }
    return camelCase(`${snakeCase(this.relationName)}_id`)
  }

  /** @internal The key on this model (camelCase), like `authorId`. */
  keyName(): string {
    return this.key()
  }

  /** @internal The key on the related model it points to (camelCase), usually `id`. */
  ownerKeyName(): string {
    return this.ownerKey
  }

  /** Points this model to `model` (sets the key; call `save()` to store it). */
  associate(model: R): object {
    const key = this.key()
    ;(this.parent as Fields)[key] = fieldOf(model, this.ownerKey)
    if (this.relationName !== undefined)
      stateOf(this.parent).relations.set(this.relationName, model)
    return this.parent
  }

  /** Points this model to nothing (sets the key to `null`; call `save()` to store it). */
  dissociate(): object {
    ;(this.parent as Fields)[this.key()] = null
    if (this.relationName !== undefined) stateOf(this.parent).relations.set(this.relationName, null)
    return this.parent
  }

  /** @internal */
  protected override async info(): Promise<TableInfo> {
    await this.checkKey()
    return super.info()
  }

  /** @internal */
  protected override constraints(eb: AnyExpressionBuilder, info: TableInfo) {
    const owner = columnOf(info, this.ownerKey, this.related.name)
    const value = fieldOf(this.parent, this.key())
    if (value === null || value === undefined) return [sql<SqlBool>`1 = 0`]
    return [eb(eb.ref(`${info.table}.${owner.name}`), '=', value)]
  }

  /** @internal */
  async loadInto(models: readonly object[], name: string, nested: readonly string[]) {
    await this.checkKey()
    const key = this.key()
    const keys = uniqueKeys(models.map((model) => fieldOf(model, key)))
    const found = new Map<unknown, object>()
    if (keys.length > 0) {
      const query = this.relatedQuery().whereIn(this.ownerKey as never, keys as never)
      if (nested.length > 0) query.with(...(nested as never[]))
      for (const model of await query.get()) found.set(keyOf(fieldOf(model, this.ownerKey)), model)
    }
    for (const model of models) {
      stateOf(model).relations.set(name, found.get(keyOf(fieldOf(model, key))) ?? null)
    }
  }

  private async checkKey() {
    const key = this.key()
    const info = await tableInfo(this.parent.constructor as ModelClassLike)
    if (!info.columns.has(key)) {
      throw new ModelError(
        `${this.parentName}.${this.relationName ?? 'belongsTo'}(): the table '${info.table}' has no ` +
          `column '${snakeCase(key)}' (${key}). Give the key: this.belongsTo(${this.related.name}, 'theColumnId').`,
      )
    }
  }
}

/** Shared by `hasOne` and `hasMany`: the other table holds this model's id. */
abstract class HasOneOrMany<
  R extends AnyModel,
  Info extends RelationInfo<'one' | 'many', AnyModel, boolean>,
> extends Relation<R, Info> {
  /** @internal */
  constructor(
    parent: object,
    related: RelatedClass,
    relationName: string | undefined,
    /** @internal The key column on the related model (camelCase), like `postId`. */
    protected readonly foreignKey: string,
    /** @internal The key on this model, usually `id`. */
    protected readonly localKey: string,
  ) {
    super(parent, related, relationName)
  }

  /** @internal The key on the related model (camelCase), like `postId`. */
  keyName(): string {
    return this.foreignKey
  }

  /** Creates a related model that points to this one: `user.posts().create({ title: 'Hi' })`. */
  async create(attributes: object): Promise<R> {
    return (await this.related.create({
      ...attributes,
      [this.foreignKey]: this.parentKey(),
    })) as R
  }

  /** Points `model` to this one and saves it. */
  async save(model: R): Promise<R> {
    ;(model as unknown as Fields)[this.foreignKey] = this.parentKey()
    await (model as unknown as { save(): Promise<unknown> }).save()
    return model
  }

  /** @internal */
  protected override constraints(eb: AnyExpressionBuilder, info: TableInfo) {
    const column = columnOf(info, this.foreignKey, this.related.name)
    const value = fieldOf(this.parent, this.localKey)
    if (value === null || value === undefined) return [sql<SqlBool>`1 = 0`]
    return [eb(eb.ref(`${info.table}.${column.name}`), '=', value)]
  }

  /** @internal */
  protected async loadGroups(models: readonly object[], nested: readonly string[]) {
    const keys = uniqueKeys(models.map((model) => fieldOf(model, this.localKey)))
    const groups = new Map<unknown, object[]>()
    if (keys.length === 0) return groups
    const query = this.relatedQuery().whereIn(this.foreignKey as never, keys as never)
    if (nested.length > 0) query.with(...(nested as never[]))
    for (const model of await query.get()) {
      const key = keyOf(fieldOf(model, this.foreignKey))
      const group = groups.get(key)
      if (group === undefined) groups.set(key, [model])
      else group.push(model)
    }
    return groups
  }

  private parentKey() {
    const value = fieldOf(this.parent, this.localKey)
    if (value === null || value === undefined) {
      throw new ModelError(
        `${this.parentName} has no ${this.localKey} yet: save it before adding related models.`,
      )
    }
    return value
  }
}

/** The other table holds this model's id, one row: `user.profile()`. */
export class HasOne<R extends AnyModel> extends HasOneOrMany<R, RelationInfo<'one', R, true>> {
  /** @internal */
  async loadInto(models: readonly object[], name: string, nested: readonly string[]) {
    const groups = await this.loadGroups(models, nested)
    for (const model of models) {
      stateOf(model).relations.set(
        name,
        groups.get(keyOf(fieldOf(model, this.localKey)))?.[0] ?? null,
      )
    }
  }
}

/** The other table holds this model's id, many rows: `post.comments()`. */
export class HasMany<R extends AnyModel> extends HasOneOrMany<R, RelationInfo<'many', R, false>> {
  /** Creates several related models that point to this one. */
  async createMany(list: readonly object[]): Promise<R[]> {
    const created: R[] = []
    for (const attributes of list) created.push(await this.create(attributes))
    return created
  }

  /** @internal */
  async loadInto(models: readonly object[], name: string, nested: readonly string[]) {
    const groups = await this.loadGroups(models, nested)
    for (const model of models) {
      stateOf(model).relations.set(name, groups.get(keyOf(fieldOf(model, this.localKey))) ?? [])
    }
  }
}

/** A model or its id, for `attach`, `detach` and `sync`. */
export type IdOrModel = number | string | { readonly id: unknown }

/**
 * Many to many, through a pivot table: `post.tags()` with the table `post_tag` (`post_id`,
 * `tag_id`). The table and keys are guessed from the class names, like Laravel.
 */
export class BelongsToMany<R extends AnyModel> extends Relation<R, RelationInfo<'many', R, false>> {
  /** @internal */
  constructor(
    parent: object,
    related: RelatedClass,
    relationName: string | undefined,
    private readonly pivotTable: string,
    private readonly foreignPivotKey: string,
    private readonly relatedPivotKey: string,
  ) {
    super(parent, related, relationName)
  }

  /**
   * Links models (or ids) to this one: one row each in the pivot table. `values` are extra pivot
   * columns (`{ isFeatured: true }`, or the database name `is_featured`), cast like a model's.
   */
  async attach(ids: IdOrModel | readonly IdOrModel[], values: Fields = {}): Promise<void> {
    const list = idsOf(ids)
    if (list.length === 0) return
    const info = await this.pivotInfo()
    const extra: Fields = {}
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue
      const column =
        info.byName.get(key) ?? columnOf(info, key, `The pivot table '${this.pivotTable}'`)
      extra[column.name] = writeValue(column, value, info.family, info.timezone)
    }
    const parentId = this.parentId()
    await executor()
      .insertInto(this.pivotTable)
      .values(
        list.map((id) => ({
          ...extra,
          [this.foreignPivotKey]: parentId,
          [this.relatedPivotKey]: id,
        })),
      )
      .execute()
  }

  /** Unlinks models (or ids) from this one; with no argument, every linked model. Returns the count. */
  async detach(ids?: IdOrModel | readonly IdOrModel[]): Promise<number> {
    await this.pivotInfo()
    let query = executor()
      .deleteFrom(this.pivotTable)
      .where(this.foreignPivotKey, '=', this.parentId())
    if (ids !== undefined) {
      const list = idsOf(ids)
      if (list.length === 0) return 0
      query = query.where(this.relatedPivotKey, 'in', list)
    }
    const result = await query.executeTakeFirst()
    return Number(result.numDeletedRows)
  }

  /**
   * Makes the linked models exactly these: links the missing ones and unlinks the others, in one
   * transaction. Returns the ids that were attached and detached.
   */
  async sync(
    ids: readonly IdOrModel[],
  ): Promise<{ attached: (string | number)[]; detached: (string | number)[] }> {
    // Each id once: `sync([1, 1])` links 1 once.
    const wanted = [...new Map(idsOf(ids).map((id) => [keyOf(id), id])).values()]
    return DB.transaction(async () => {
      await this.pivotInfo()
      const rows = await executor()
        .selectFrom(this.pivotTable)
        .select(this.relatedPivotKey)
        .where(this.foreignPivotKey, '=', this.parentId())
        .execute()
      const current = rows.map((row) => keyOf((row as Fields)[this.relatedPivotKey]))
      const wantedKeys = new Set(wanted.map(keyOf))
      const currentKeys = new Set(current)
      const detached = current.filter((id) => !wantedKeys.has(id)) as (string | number)[]
      const attached = wanted.filter((id) => !currentKeys.has(keyOf(id)))
      if (detached.length > 0) await this.detach(detached)
      if (attached.length > 0) await this.attach(attached)
      return { attached, detached }
    })
  }

  /** @internal Direct queries: `related.id in (select tag_id from post_tag where post_id = ?)`. */
  protected override constraints(eb: AnyExpressionBuilder, info: TableInfo) {
    const parentId = fieldOf(this.parent, 'id')
    if (parentId === null || parentId === undefined) return [sql<SqlBool>`1 = 0`]
    const linked = eb
      .selectFrom(this.pivotTable)
      .select(`${this.pivotTable}.${this.relatedPivotKey}`)
      .where(`${this.pivotTable}.${this.foreignPivotKey}`, '=', parentId)
    return [eb(eb.ref(`${info.table}.id`), 'in', linked)]
  }

  /** @internal */
  async loadInto(models: readonly object[], name: string, nested: readonly string[]) {
    const keys = uniqueKeys(models.map((model) => fieldOf(model, 'id')))
    const groups = new Map<unknown, object[]>()
    if (keys.length > 0) {
      await this.pivotInfo()
      const query = new PivotQuery(
        this.related,
        this.pivotTable,
        this.foreignPivotKey,
        this.relatedPivotKey,
        keys,
      )
      ;(query as unknown as { copyFrom(other: unknown): void }).copyFrom(this)
      if (nested.length > 0) query.with(...(nested as never[]))
      const found = await query.get()
      found.forEach((model, index) => {
        const key = keyOf(query.parentKeys[index])
        const group = groups.get(key)
        if (group === undefined) groups.set(key, [model])
        else group.push(model)
      })
    }
    for (const model of models) {
      stateOf(model).relations.set(name, groups.get(keyOf(fieldOf(model, 'id'))) ?? [])
    }
  }

  private parentId() {
    const id = fieldOf(this.parent, 'id')
    if (id === null || id === undefined) {
      throw new ModelError(`${this.parentName} has no id yet: save it before linking models.`)
    }
    return id
  }

  private async pivotInfo() {
    const info = await tableInfoByName(this.pivotTable).catch(() => {
      throw new ModelError(
        `${this.parentName}.${this.relationName ?? 'belongsToMany'}(): the pivot table '${this.pivotTable}' does not exist. ` +
          `Create it in a migration, or give its name: this.belongsToMany(${this.related.name}, 'the_table').`,
      )
    })
    for (const key of [this.foreignPivotKey, this.relatedPivotKey]) {
      if (!info.byName.has(key)) {
        throw new ModelError(
          `The pivot table '${this.pivotTable}' has no column '${key}'. Give the keys: ` +
            `this.belongsToMany(${this.related.name}, '${this.pivotTable}', 'parent_id', 'related_id').`,
        )
      }
    }
    return info
  }
}

/** The eager-loading query of `belongsToMany`: joins the pivot table, remembers each row's parent. */
class PivotQuery extends ModelQuery<AnyModel> {
  readonly parentKeys: unknown[] = []

  constructor(
    related: RelatedClass,
    private readonly pivotTable: string,
    private readonly foreignPivotKey: string,
    private readonly relatedPivotKey: string,
    private readonly keys: readonly unknown[],
  ) {
    super(related, modelMeta(related).scopes)
  }

  protected override extendSelect(query: AnySelect, info: TableInfo): AnySelect {
    return query
      .innerJoin(this.pivotTable, `${this.pivotTable}.${this.relatedPivotKey}`, `${info.table}.id`)
      .select(`${this.pivotTable}.${this.foreignPivotKey} as marg_pivot_parent`)
  }

  protected override constraints(eb: AnyExpressionBuilder): Expression<SqlBool>[] {
    return [eb(eb.ref(`${this.pivotTable}.${this.foreignPivotKey}`), 'in', [...this.keys])]
  }

  protected override hydrateRows(info: TableInfo, rows: readonly object[]) {
    const plain = rows.map((row) => {
      const { marg_pivot_parent: parent, ...rest } = row as Fields
      this.parentKeys.push(parent)
      return rest
    })
    return super.hydrateRows(info, plain)
  }
}

function idsOf(ids: IdOrModel | readonly IdOrModel[]): (string | number)[] {
  const list = Array.isArray(ids) ? ids : [ids as IdOrModel]
  return list.map((item: IdOrModel) => {
    const id = typeof item === 'object' ? item.id : item
    if (typeof id !== 'number' && typeof id !== 'string') {
      throw new ModelError('attach, detach and sync take ids, or models that have an id.')
    }
    return id
  })
}

/** Default names, the Laravel way. @internal */
export const relationDefaults = {
  /** `hasMany` on `Post`: `postId` on the related table. */
  foreignKeyFor(parentClass: { name: string }) {
    return camelCase(`${snakeCase(parentClass.name)}_id`)
  },
  /** `belongsToMany` between `Post` and `Tag`: `post_tag`. */
  pivotTable(parentClass: { name: string }, relatedClass: { name: string }) {
    return [snakeCase(parentClass.name), snakeCase(relatedClass.name)].sort().join('_')
  },
  pivotKey(modelClass: { name: string }) {
    return `${snakeCase(modelClass.name)}_id`
  },
  tableName,
}
