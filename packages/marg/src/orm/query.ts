import { type Expression, type ExpressionBuilder, type SqlBool, sql } from 'kysely'
import { currentRequest } from '../core/request-context.js'
import { ModelError, ModelNotFoundException } from './errors.js'
import { hydrate, runtime } from './model-state.js'
import { Paginator } from './paginator.js'
import {
  attributesToRow,
  type Column,
  columnOf,
  executor,
  freshTimestamp,
  type ModelClassLike,
  rowToAttributes,
  type TableInfo,
  tableInfo,
  writeValue,
} from './table-info.js'
import type {
  AnyModel,
  Attributes,
  ChangedAttributes,
  ColumnOf,
  ColumnValue,
  Loaded,
  RelationPath,
  TableOf,
} from './types.js'

/** The comparisons `where` takes. */
export type Operator = '=' | '!=' | '<>' | '<' | '>' | '<=' | '>=' | 'like' | 'not like'

const operators: readonly string[] = ['=', '!=', '<>', '<', '>', '<=', '>=', 'like', 'not like']

/**
 * A query for a model, with its scopes: `Post.query()` gives one. `M` is what it gives (with its
 * loaded relations); `B` is the plain model, whose columns, relations and scopes it uses.
 */
export type Query<M extends AnyModel, B extends AnyModel = M> = ModelQuery<M, B> & Scopes<M, B>

/** The scopes of `B` as query methods: `scopePublished(query)` on the model is `.published()`. */
export type Scopes<M extends AnyModel, B extends AnyModel = M> = {
  [K in Extract<keyof B, `scope${string}`> as K extends `scope${infer Name}`
    ? Uncapitalize<Name>
    : never]: B[K] extends (query: never, ...args: infer Args) => unknown
    ? (...args: Args) => Query<M, B>
    : never
}

/** `where({ title: 'Hello', published: true })`. */
export type Conditions<M extends AnyModel> = { [K in ColumnOf<M>]?: ColumnValue<M, K> | null }

/** The id of a model. */
export type KeyOf<M extends AnyModel> =
  'id' extends ColumnOf<M> ? Attributes<TableOf<M>>['id'] : never

type Boolean = 'and' | 'or'
/** @internal */
export type WhereClause =
  | { boolean: Boolean; kind: 'compare'; column: string; operator: Operator; value: unknown }
  | { boolean: Boolean; kind: 'in'; column: string; values: readonly unknown[]; not: boolean }
  | { boolean: Boolean; kind: 'null'; column: string; not: boolean }
  | { boolean: Boolean; kind: 'group'; wheres: WhereClause[] }

// biome-ignore lint/suspicious/noExplicitAny: queries are built for any table at run time; the types come from the model.
type AnyExpressionBuilder = ExpressionBuilder<any, any>
// biome-ignore lint/suspicious/noExplicitAny: see above.
type AnySelect = import('kysely').SelectQueryBuilder<any, any, any>

/**
 * A query for one model, like Laravel's Eloquent builder. Every name is typed: a column that is
 * not in the table is an editor error. Methods that add to the query return the query, so calls
 * chain; `get()`, `first()`, `count()`… run it.
 *
 * ```ts
 * const posts = await Post.query().where('published', true).with('author').latest().take(10).get()
 * ```
 */
export class ModelQuery<M extends AnyModel, B extends AnyModel = M> {
  /** @internal */
  protected wheres: WhereClause[] = []
  /** @internal */
  protected orders: { column: string; direction: 'asc' | 'desc' }[] = []
  /** @internal */
  protected limitCount: number | undefined
  /** @internal */
  protected offsetCount: number | undefined
  /** @internal */
  protected relationsToLoad: string[] = []

  /** @internal Use `Post.query()`. */
  constructor(
    /** @internal */
    readonly model: ModelClassLike,
    scopes: ReadonlyMap<string, (...args: unknown[]) => unknown> = new Map(),
  ) {
    for (const [name, scope] of scopes) {
      Object.defineProperty(this, name, {
        value: (...args: unknown[]) => {
          scope.call(model.prototype, this, ...args)
          return this
        },
        enumerable: false,
        configurable: true,
      })
    }
  }

  // ----- Conditions -----

  /**
   * Adds a condition: `where('published', true)`, `where('votes', '>', 100)`,
   * `where({ published: true, authorId: 1 })`, or a group in brackets:
   * `where((query) => query.where('votes', '>', 100).orWhere('featured', true))`.
   * `null` means `IS NULL`.
   */
  where<K extends ColumnOf<B>>(column: K, value: ColumnValue<B, K> | null): this
  where<K extends ColumnOf<B>>(column: K, operator: Operator, value: ColumnValue<B, K> | null): this
  where(conditions: Conditions<B>): this
  where(group: (query: this) => unknown): this
  where(...args: unknown[]): this {
    this.addWhere('and', args)
    return this
  }

  /** Like `where`, joined with OR: `where('a', 1).orWhere('b', 2)` is `a = 1 or b = 2`. */
  orWhere<K extends ColumnOf<B>>(column: K, value: ColumnValue<B, K> | null): this
  orWhere<K extends ColumnOf<B>>(
    column: K,
    operator: Operator,
    value: ColumnValue<B, K> | null,
  ): this
  orWhere(conditions: Conditions<B>): this
  orWhere(group: (query: this) => unknown): this
  orWhere(...args: unknown[]): this {
    this.addWhere('or', args)
    return this
  }

  /** The column is one of the values: `whereIn('id', [1, 2, 3])`. */
  whereIn<K extends ColumnOf<B>>(column: K, values: readonly ColumnValue<B, K>[]): this {
    this.wheres.push(inList('and', column, values, false, 'whereIn'))
    return this
  }

  /** The column is none of the values. */
  whereNotIn<K extends ColumnOf<B>>(column: K, values: readonly ColumnValue<B, K>[]): this {
    this.wheres.push(inList('and', column, values, true, 'whereNotIn'))
    return this
  }

  /** Like `whereIn`, joined with OR. */
  orWhereIn<K extends ColumnOf<B>>(column: K, values: readonly ColumnValue<B, K>[]): this {
    this.wheres.push(inList('or', column, values, false, 'orWhereIn'))
    return this
  }

  /** The column is empty (`IS NULL`). */
  whereNull(column: ColumnOf<B>): this {
    this.wheres.push({ boolean: 'and', kind: 'null', column, not: false })
    return this
  }

  /** The column has a value (`IS NOT NULL`). */
  whereNotNull(column: ColumnOf<B>): this {
    this.wheres.push({ boolean: 'and', kind: 'null', column, not: true })
    return this
  }

  /** Like `whereNull`, joined with OR. */
  orWhereNull(column: ColumnOf<B>): this {
    this.wheres.push({ boolean: 'or', kind: 'null', column, not: false })
    return this
  }

  /** Like `whereNotNull`, joined with OR. */
  orWhereNotNull(column: ColumnOf<B>): this {
    this.wheres.push({ boolean: 'or', kind: 'null', column, not: true })
    return this
  }

  // ----- Order and size -----

  /** Sorts by a column: `orderBy('title')`, `orderBy('votes', 'desc')`. */
  orderBy(column: ColumnOf<B>, direction: 'asc' | 'desc' = 'asc'): this {
    if (direction !== 'asc' && direction !== 'desc') {
      throw new ModelError(`orderBy takes 'asc' or 'desc', got '${String(direction)}'.`)
    }
    this.orders.push({ column, direction })
    return this
  }

  /** Newest first: sorts by `createdAt` (or the column you give), descending. */
  latest(column?: ColumnOf<B>): this {
    return this.orderBy(column ?? ('createdAt' as ColumnOf<B>), 'desc')
  }

  /** Oldest first: sorts by `createdAt` (or the column you give), ascending. */
  oldest(column?: ColumnOf<B>): this {
    return this.orderBy(column ?? ('createdAt' as ColumnOf<B>), 'asc')
  }

  /** At most this many rows. */
  take(count: number): this {
    this.limitCount = wholeNumber(count, 'take')
    return this
  }

  /** At most this many rows (the same as `take`). */
  limit(count: number): this {
    return this.take(count)
  }

  /** Leaves out the first rows. */
  skip(count: number): this {
    this.offsetCount = wholeNumber(count, 'skip')
    return this
  }

  /** Leaves out the first rows (the same as `skip`). */
  offset(count: number): this {
    return this.skip(count)
  }

  // ----- Relations -----

  /**
   * Loads relations with the results, one extra query per relation (`where id in (…)`). The
   * result type gets the relations: after `.with('author')`, `post.author` is a `User`.
   * Nested: `.with('comments.author')`.
   */
  with<P extends RelationPath<B>>(...relations: P[]): Query<Loaded<M, P>, B> {
    this.relationsToLoad.push(...relations)
    return this as unknown as Query<Loaded<M, P>, B>
  }

  /**
   * Runs a scope given as a function, for scopes kept outside the model:
   * `.scope((query) => query.where('published', true))`.
   */
  scope(scope: (query: this) => unknown): this {
    scope(this)
    return this
  }

  // ----- Running the query -----

  /** Runs the query: every matching model. */
  async get(): Promise<M[]> {
    const info = await this.info()
    const rows = await this.select(info).execute()
    return this.hydrateRows(info, rows)
  }

  /** The first matching model, or `null`. */
  async first(): Promise<M | null> {
    const info = await this.info()
    const rows = await this.select(info, { limit: 1 }).execute()
    return (await this.hydrateRows(info, rows))[0] ?? null
  }

  /** The first matching model; Nest answers 404 when there is none. */
  async firstOrFail(): Promise<M> {
    const model = await this.first()
    if (model === null) throw new ModelNotFoundException(this.model.name)
    return model
  }

  /**
   * The model with this id, or `null`. No id (`find(undefined)`) and a number that can't be an id
   * (`Number('abc')`, `1.5`, too big) run no query: PostgreSQL would fail on them, not find nothing.
   */
  async find(id: KeyOf<B>): Promise<M | null> {
    if (id === undefined || id === null) return null
    if (typeof id === 'number' && !Number.isSafeInteger(id)) return null
    this.wheres.push(keyIs(id))
    return this.first()
  }

  /** The model with this id; Nest answers 404 when there is none. */
  async findOrFail(id: KeyOf<B>): Promise<M> {
    const model = await this.find(id)
    if (model === null) throw new ModelNotFoundException(this.model.name, [id])
    return model
  }

  /** How many rows match. */
  async count(): Promise<number> {
    const info = await this.info()
    const row = await this.select(info, { count: true }).executeTakeFirst()
    return Number((row as { aggregate?: unknown } | undefined)?.aggregate ?? 0)
  }

  /** True when at least one row matches. */
  async exists(): Promise<boolean> {
    const info = await this.info()
    const rows = await this.select(info, { limit: 1, columns: 'none' }).execute()
    return rows.length > 0
  }

  /**
   * One page of results and the total count (two queries). The page is the one you give, else
   * `?page=` of the current request, else 1.
   */
  async paginate(perPage = 15, page?: number): Promise<Paginator<M>> {
    const size = wholeNumber(perPage, 'paginate', 1)
    const request = currentRequest()
    const requested = page ?? Number(request?.query.page ?? 1)
    const current = Number.isInteger(requested) && requested > 0 ? requested : 1
    const total = await this.count()
    const info = await this.info()
    const rows = await this.select(info, { limit: size, offset: (current - 1) * size }).execute()
    const location =
      request === undefined ? undefined : { origin: request.origin, url: request.url }
    return new Paginator(await this.hydrateRows(info, rows), total, size, current, location)
  }

  /** Changes every matching row (no models are read). Returns how many rows changed. */
  async update(values: ChangedAttributes<TableOf<B>>): Promise<number> {
    const info = await this.info()
    const changes: Record<string, unknown> = { ...values }
    if (this.model.timestamps !== false && info.columns.has('updatedAt')) {
      changes.updatedAt ??= freshTimestamp()
    }
    const row = attributesToRow(info, changes, this.model.name)
    if (Object.keys(row).length === 0) return 0
    const result = await executor()
      .updateTable(info.table)
      .set(row)
      .where((eb) => this.condition(eb, info))
      .executeTakeFirst()
    return Number(result.numUpdatedRows)
  }

  /** Deletes every matching row (no models are read). Returns how many rows were deleted. */
  async delete(): Promise<number> {
    const info = await this.info()
    const result = await executor()
      .deleteFrom(info.table)
      .where((eb) => this.condition(eb, info))
      .executeTakeFirst()
    return Number(result.numDeletedRows)
  }

  // ----- Inside -----

  /** @internal The model's table. */
  protected info(): Promise<TableInfo> {
    return tableInfo(this.model)
  }

  /** @internal Extra conditions a relation adds (`where post_id = 1`). */
  protected constraints(_eb: AnyExpressionBuilder, _info: TableInfo): Expression<SqlBool>[] {
    return []
  }

  /** @internal The select query. */
  protected select(
    info: TableInfo,
    options: { limit?: number; offset?: number; count?: boolean; columns?: 'all' | 'none' } = {},
  ): AnySelect {
    let query: AnySelect = executor().selectFrom(info.table)
    if (options.count === true) {
      query = query.select((eb) => eb.fn.countAll().as('aggregate'))
    } else if (options.columns === 'none') {
      query = query.select(sql`1`.as('one'))
    } else {
      query = query.selectAll(info.table)
    }
    query = this.extendSelect(query, info)
    query = query.where((eb) => this.condition(eb, info))
    if (options.count !== true) {
      for (const order of this.orders) {
        const column = columnOf(info, order.column, this.model.name)
        query = query.orderBy(`${info.table}.${column.name}`, order.direction)
      }
      const limit = options.limit ?? this.limitCount
      const offset = options.offset ?? this.offsetCount
      if (limit !== undefined) query = query.limit(limit)
      else if (offset !== undefined && info.family !== 'pgsql') {
        // MySQL and SQLite need a limit with an offset.
        query = query.limit(info.family === 'mysql' ? Number.MAX_SAFE_INTEGER : -1)
      }
      if (offset !== undefined) query = query.offset(offset)
    }
    return query
  }

  /** @internal A relation can join a table (belongsToMany joins the pivot table). */
  protected extendSelect(query: AnySelect, _info: TableInfo): AnySelect {
    return query
  }

  /** @internal Every condition, as one SQL expression. */
  protected condition(eb: AnyExpressionBuilder, info: TableInfo): Expression<SqlBool> {
    const parts = [...this.constraints(eb, info)]
    if (this.wheres.length > 0) parts.push(this.conditionOf(eb, info, this.wheres))
    return parts.length === 0 ? sql<SqlBool>`1 = 1` : eb.and(parts)
  }

  /** @internal Hydrates rows into models and loads the relations asked for. */
  protected async hydrateRows(info: TableInfo, rows: readonly object[]): Promise<M[]> {
    const models = rows.map((row) =>
      hydrate<M>(this.model, rowToAttributes(info, row as Record<string, unknown>)),
    )
    if (models.length > 0 && this.relationsToLoad.length > 0) {
      await runtime.loadRelations?.(models, this.relationsToLoad)
    }
    return models
  }

  /** @internal Copies the conditions, order and limits of another query (for eager loading). */
  protected copyFrom(other: ModelQuery<AnyModel, AnyModel>) {
    this.wheres = [...other.wheres]
    this.orders = [...other.orders]
    this.limitCount = other.limitCount
    this.offsetCount = other.offsetCount
    return this
  }

  private addWhere(boolean: Boolean, args: readonly unknown[]) {
    const [first, second, third] = args
    if (typeof first === 'function') {
      const group = new ModelQuery<M, B>(this.model)
      first(group)
      this.wheres.push({ boolean, kind: 'group', wheres: group.wheres })
      return
    }
    if (typeof first === 'object' && first !== null) {
      // An undefined value (or no condition at all) must never widen the query: with
      // `where({ id: maybeId }).delete()`, dropping the key would delete every row.
      const entries = Object.entries(first)
      if (entries.length === 0) {
        throw new ModelError(
          'where({}) has no conditions, so it would match every row. Give at least one column, ' +
            'or leave where() out when you mean every row.',
        )
      }
      for (const [column, value] of entries) {
        if (value === undefined) throw undefinedValue(`where({ ${column}: undefined })`, column)
      }
      const wheres = entries.map(([column, value]) => compare('and', column, '=', value))
      this.wheres.push({ boolean, kind: 'group', wheres })
      return
    }
    if (typeof first !== 'string') {
      throw new ModelError('where() takes a column name, an object of conditions or a function.')
    }
    if (args.length >= 3) {
      if (typeof second !== 'string' || !operators.includes(second.toLowerCase())) {
        throw new ModelError(
          `'${String(second)}' is not a comparison where() knows. Use one of: ${operators.join(', ')}.`,
        )
      }
      if (third === undefined)
        throw undefinedValue(`where('${first}', '${second}', undefined)`, first)
      this.wheres.push(compare(boolean, first, second.toLowerCase() as Operator, third))
      return
    }
    if (second === undefined) throw undefinedValue(`where('${first}', undefined)`, first)
    this.wheres.push(compare(boolean, first, '=', second))
  }

  private conditionOf(
    eb: AnyExpressionBuilder,
    info: TableInfo,
    wheres: readonly WhereClause[],
  ): Expression<SqlBool> {
    // SQL's order: AND before OR. `a or b and c` is `a or (b and c)`, as in Laravel.
    const groups: Expression<SqlBool>[][] = []
    for (const where of wheres) {
      const expression = this.whereExpression(eb, info, where)
      if (where.boolean === 'or' || groups.length === 0) groups.push([expression])
      else groups.at(-1)?.push(expression)
    }
    const anded = groups.map((group) => (group.length === 1 ? group[0] : eb.and(group)))
    return anded.length === 1
      ? (anded[0] as Expression<SqlBool>)
      : eb.or(anded as Expression<SqlBool>[])
  }

  private whereExpression(
    eb: AnyExpressionBuilder,
    info: TableInfo,
    where: WhereClause,
  ): Expression<SqlBool> {
    if (where.kind === 'group') {
      return where.wheres.length === 0
        ? sql<SqlBool>`1 = 1`
        : this.conditionOf(eb, info, where.wheres)
    }
    const column = columnOf(info, where.column, this.model.name)
    const ref = eb.ref(`${info.table}.${column.name}`)
    switch (where.kind) {
      case 'null':
        return eb(ref, where.not ? 'is not' : 'is', null)
      case 'in':
        if (where.values.length === 0) return where.not ? sql<SqlBool>`1 = 1` : sql<SqlBool>`1 = 0`
        return eb(
          ref,
          where.not ? 'not in' : 'in',
          where.values.map((value) => valueFor(column, value, info)),
        )
      case 'compare':
        if (where.value === null) {
          if (where.operator === '=' || where.operator === '!=' || where.operator === '<>') {
            return eb(ref, where.operator === '=' ? 'is' : 'is not', null)
          }
          throw new ModelError(`where('${where.column}', '${where.operator}', null) can't compare.`)
        }
        return eb(ref, where.operator, valueFor(column, where.value, info))
    }
  }
}

/** `undefined` is a mistake (a missing value), never "no condition" and never `IS NULL`. */
function undefinedValue(call: string, column: string) {
  return new ModelError(
    `${call}: the value of '${column}' is undefined. Use null to find rows where it is empty ` +
      '(IS NULL), or leave the condition out.',
  )
}

function inList(
  boolean: Boolean,
  column: string,
  values: readonly unknown[],
  not: boolean,
  method: string,
): WhereClause {
  if (!Array.isArray(values)) {
    throw new ModelError(`${method}('${column}', …) takes a list of values, got ${typeof values}.`)
  }
  if (values.includes(undefined))
    throw undefinedValue(`${method}('${column}', [… undefined …])`, column)
  return { boolean, kind: 'in', column, values, not }
}

function compare(boolean: Boolean, column: string, operator: Operator, value: unknown) {
  return { boolean, kind: 'compare', column, operator, value } as const satisfies WhereClause
}

/** `where id = …`, for `find`. @internal */
export function keyIs(id: unknown): WhereClause {
  return compare('and', 'id', '=', id)
}

function valueFor(column: Column, value: unknown, info: TableInfo) {
  // A `like` pattern on a JSON column is text already.
  if (column.cast === 'json' && typeof value === 'string') return value
  return writeValue(column, value, info.family, info.timezone)
}

function wholeNumber(value: number, method: string, minimum = 0) {
  if (!Number.isInteger(value) || value < minimum) {
    throw new ModelError(`${method}() takes a whole number of ${minimum} or more, got ${value}.`)
  }
  return value
}
