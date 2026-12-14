/**
 * The typed rule builder: `rule.string().required().max(255)`. Each rule knows the type of the
 * value it lets through, so `request.validated()` is typed from `rules()`.
 */
import type { FormRequest } from '../http/form-request.js'
import type { AnyModel, ColumnOf, ModelClass } from '../orm/index.js'

/** Marks a rule with the types it gives (for the types; nothing is stored under it). */
export const ruleTypes: unique symbol = Symbol('marg.rule')

/** What a rule gives: the value's type, and whether the field must be there. */
export interface RuleTypes<Value, Required extends boolean, Sometimes extends boolean> {
  readonly value: Value
  readonly required: Required
  readonly sometimes: Sometimes
}

/** Any rule. */
export interface AnyRule {
  readonly [ruleTypes]: RuleTypes<unknown, boolean, boolean>
}

/** The rules of a request: field name → rule. */
export type Rules = Readonly<Record<string, AnyRule>>

/** The value a rule lets through: `ValueOf<StringRule>` is `string`. */
export type ValueOf<R> = R extends {
  readonly [ruleTypes]: RuleTypes<infer Value, boolean, boolean>
}
  ? Value
  : never

/** True when the field may be missing: not `required()`, or `required().sometimes()`. */
type MayBeMissing<R> = R extends {
  readonly [ruleTypes]: RuleTypes<unknown, infer Required, infer Sometimes>
}
  ? Required extends true
    ? Sometimes
    : true
  : true

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The data some rules let through (see `Validated`). @internal */
export type ValidatedRules<R extends Rules> = Simplify<
  { [K in keyof R as MayBeMissing<R[K]> extends true ? never : K]: ValueOf<R[K]> } & {
    [K in keyof R as MayBeMissing<R[K]> extends true ? K : never]?: ValueOf<R[K]>
  }
>

/**
 * The checked data of a request class, what `request.validated()` gives. For the code the
 * controller passes it to:
 *
 * ```ts
 * // src/services/PostService.ts
 * create(author: User, input: Validated<StorePostRequest>) {
 *   return Post.create({ ...input, userId: author.id })
 * }
 * ```
 *
 * It has only the fields the rules name, with the types the rules give:
 * `{ title: rule.string().required(), body: rule.string() }` gives
 * `{ title: string; body?: string }`. It also takes rules: `Validated<typeof rules>`, for
 * `validate(rules, input)`.
 */
export type Validated<T extends FormRequest | Rules> = T extends FormRequest
  ? ReturnType<T['validated']>
  : T extends Rules
    ? ValidatedRules<T>
    : never

/** The kinds of rules, each with its own methods. */
export type RuleKind = 'string' | 'number' | 'boolean' | 'date' | 'array' | 'object' | 'enum'

interface RuleKinds<V, R extends boolean, S extends boolean> {
  string: StringRule<V, R, S>
  number: NumberRule<V, R, S>
  boolean: BooleanRule<V, R, S>
  date: DateRule<V, R, S>
  array: ArrayRule<V, R, S>
  object: ObjectRule<V, R, S>
  enum: EnumRule<V, R, S>
}
type RuleOf<K extends RuleKind, V, R extends boolean, S extends boolean> = RuleKinds<V, R, S>[K]

/** What every rule has. */
export interface RuleBase<K extends RuleKind, V, R extends boolean, S extends boolean> {
  readonly [ruleTypes]: RuleTypes<V, R, S>
  /** The field must be there and not empty (not `''`, not `[]`). Without it the field may be missing. */
  required(): RuleOf<K, V, true, S>
  /** `null` is allowed. */
  nullable(): RuleOf<K, V | null, R, S>
  /**
   * Check the field only when it is sent; a missing field is skipped (for PATCH):
   * `rule.string().required().sometimes()`.
   */
  sometimes(): RuleOf<K, V, R, true>
  /**
   * The message for the rule just before it: `rule.string().required().message('Please enter a
   * :attribute.')`. `:attribute`, `:min` and `:max` are filled in.
   */
  message(text: string): RuleOf<K, V, R, S>
  /** The field's name in messages: `.label('email address')`. Default: from the key (`teamName` is "team name"). */
  label(text: string): RuleOf<K, V, R, S>
}

/** Options of `unique()`. */
export interface UniqueOptions<M extends AnyModel> {
  /** A row that may have the value: the model being updated, or its id. */
  readonly ignore?: M | string | number | null | undefined
  /** The column `ignore` is compared with. Default: `'id'`. */
  readonly ignoreColumn?: ColumnOf<M>
}

/** Checks against the database, through a model. */
interface DatabaseRules<Self> {
  /** No row of the model has this value in `column`: `.unique(Post, 'title')`. */
  unique<M extends AnyModel>(
    model: ModelClass<M>,
    column: ColumnOf<M>,
    options?: UniqueOptions<M>,
  ): Self
  /** A row of the model has this value in `column`: `.exists(User, 'id')`. */
  exists<M extends AnyModel>(model: ModelClass<M>, column: ColumnOf<M>): Self
}

export interface StringRule<V = string, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'string', V, R, S>,
    DatabaseRules<StringRule<V, R, S>> {
  /** At least this many characters. */
  min(length: number): StringRule<V, R, S>
  /** At most this many characters. */
  max(length: number): StringRule<V, R, S>
  /** Between `min` and `max` characters. */
  between(min: number, max: number): StringRule<V, R, S>
  /** An email address. */
  email(): StringRule<V, R, S>
  /** A URL, like `https://example.com`. */
  url(): StringRule<V, R, S>
  /** Matches the pattern. */
  regex(pattern: RegExp): StringRule<V, R, S>
  /**
   * The same value is sent again in `<name>Confirmation` (`passwordConfirmation`; for a
   * snake_case name, `<name>_confirmation`).
   */
  confirmed(): StringRule<V, R, S>
  /** One of these values: `.in(['draft', 'published'])` gives `'draft' | 'published'`. */
  in<const T extends string>(values: readonly T[]): StringRule<T | Extract<V, null>, R, S>
}

export interface NumberRule<V = number, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'number', V, R, S>,
    DatabaseRules<NumberRule<V, R, S>> {
  /** At least this value. */
  min(value: number): NumberRule<V, R, S>
  /** At most this value. */
  max(value: number): NumberRule<V, R, S>
  /** Between `min` and `max`. */
  between(min: number, max: number): NumberRule<V, R, S>
  /** The same value is sent again in `<name>Confirmation`. */
  confirmed(): NumberRule<V, R, S>
  /** One of these values. */
  in<const T extends number>(values: readonly T[]): NumberRule<T | Extract<V, null>, R, S>
}

export interface BooleanRule<V = boolean, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'boolean', V, R, S> {}

export interface DateRule<V = Date, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'date', V, R, S> {}

export interface ArrayRule<V, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'array', V, R, S> {
  /** At least this many items. */
  min(count: number): ArrayRule<V, R, S>
  /** At most this many items. */
  max(count: number): ArrayRule<V, R, S>
  /** Between `min` and `max` items. */
  between(min: number, max: number): ArrayRule<V, R, S>
}

export interface ObjectRule<V, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'object', V, R, S> {}

export interface EnumRule<V, R extends boolean = false, S extends boolean = false>
  extends RuleBase<'enum', V, R, S> {}

// ----- At run time: one class for every kind -----

/** @internal */
export type CheckName =
  | 'type'
  | 'required'
  | 'min'
  | 'max'
  | 'between'
  | 'email'
  | 'url'
  | 'regex'
  | 'confirmed'
  | 'in'
  | 'unique'
  | 'exists'

/** One check of a rule, with its custom message. @internal */
export interface Check {
  readonly name: CheckName
  readonly message?: string | undefined
  readonly min?: number
  readonly max?: number
  readonly pattern?: RegExp
  readonly values?: readonly unknown[]
  readonly model?: ModelClass
  readonly column?: string
  readonly ignore?: unknown
  readonly ignoreColumn?: string
}

/** What a rule checks, at run time. @internal */
export interface FieldRuleSpec {
  /** `integer` is a number rule that only takes whole numbers. */
  readonly kind: RuleKind | 'integer'
  readonly checks: readonly Check[]
  readonly required: boolean
  readonly nullable: boolean
  readonly sometimes: boolean
  readonly label: string | undefined
  /** The rule of each item (arrays). */
  readonly items: FieldRule | undefined
  /** The rules of the fields (objects). */
  readonly shape: Readonly<Record<string, FieldRule>> | undefined
  /** The allowed values (enums). */
  readonly values: readonly (string | number)[] | undefined
}

/**
 * A rule at run time. Every method returns a new rule, so a rule kept in a variable can be used
 * as the start of others. @internal
 */
export class FieldRule {
  declare readonly [ruleTypes]: RuleTypes<unknown, boolean, boolean>

  constructor(readonly spec: FieldRuleSpec) {}

  private with(changes: Partial<FieldRuleSpec>) {
    return new FieldRule({ ...this.spec, ...changes })
  }

  private add(check: Check) {
    return this.with({ checks: [...this.spec.checks, check] })
  }

  required() {
    return this.with({ required: true }).add({ name: 'required' })
  }

  nullable() {
    return this.with({ nullable: true })
  }

  sometimes() {
    return this.with({ sometimes: true })
  }

  message(text: string) {
    const checks = [...this.spec.checks]
    const last = checks.pop()
    if (last === undefined) return this
    return this.with({ checks: [...checks, { ...last, message: text }] })
  }

  label(text: string) {
    return this.with({ label: text })
  }

  min(min: number) {
    return this.add({ name: 'min', min })
  }

  max(max: number) {
    return this.add({ name: 'max', max })
  }

  between(min: number, max: number) {
    return this.add({ name: 'between', min, max })
  }

  email() {
    return this.add({ name: 'email' })
  }

  url() {
    return this.add({ name: 'url' })
  }

  regex(pattern: RegExp) {
    // Without the g and y flags, test() does not depend on the last match.
    return this.add({
      name: 'regex',
      pattern: new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')),
    })
  }

  confirmed() {
    return this.add({ name: 'confirmed' })
  }

  in(values: readonly unknown[]) {
    return this.add({ name: 'in', values: [...values] })
  }

  unique(model: ModelClass, column: string, options: UniqueOptions<AnyModel> = {}) {
    return this.add({
      name: 'unique',
      model,
      column,
      ignore: options.ignore,
      ignoreColumn: options.ignoreColumn ?? 'id',
    })
  }

  exists(model: ModelClass, column: string) {
    return this.add({ name: 'exists', model, column })
  }
}

function newRule(kind: FieldRuleSpec['kind'], extra: Partial<FieldRuleSpec> = {}) {
  return new FieldRule({
    kind,
    checks: [{ name: 'type' }],
    required: false,
    nullable: false,
    sometimes: false,
    label: undefined,
    items: undefined,
    shape: undefined,
    values: undefined,
    ...extra,
  })
}

/** The values of a TypeScript enum object, without the reverse names of number members. */
function enumValues(
  values: readonly (string | number)[] | Readonly<Record<string, string | number>>,
) {
  if (Array.isArray(values)) return [...values] as (string | number)[]
  const object = values as Readonly<Record<string, string | number>>
  return Object.entries(object)
    .filter(([key]) => typeof object[object[key] as string] !== 'number')
    .map(([, value]) => value)
}

/**
 * The typed rule builder. Each rule describes one field; the field may be missing unless the
 * rule says `.required()`.
 *
 * ```ts
 * rules() {
 *   return {
 *     title: rule.string().required().max(255).unique(Post, 'title'),
 *     body: rule.string().nullable(),
 *     tags: rule.array(rule.integer().exists(Tag, 'id')).max(5),
 *   }
 * }
 * ```
 */
export const rule = {
  /** A string. */
  string(): StringRule {
    return newRule('string') as unknown as StringRule
  },

  /** A whole number. A numeric string (`'5'`, from a query string) is turned into a number. */
  integer(): NumberRule {
    return newRule('integer') as unknown as NumberRule
  },

  /** A number. A numeric string (`'1.5'`) is turned into a number. */
  number(): NumberRule {
    return newRule('number') as unknown as NumberRule
  },

  /** `true` or `false` (also `1`, `0`, `'1'`, `'0'`, `'true'`, `'false'`, turned into a boolean). */
  boolean(): BooleanRule {
    return newRule('boolean') as unknown as BooleanRule
  },

  /** A date or date and time (`'2026-12-10'`, `'2026-12-10T09:30:00Z'`), turned into a `Date`. */
  date(): DateRule {
    return newRule('date') as unknown as DateRule
  },

  /** A list; every item must pass `items`: `rule.array(rule.string().max(20))`. */
  array<I extends AnyRule>(items: I): ArrayRule<ValueOf<I>[]> {
    return newRule('array', { items: items as unknown as FieldRule }) as unknown as ArrayRule<
      ValueOf<I>[]
    >
  },

  /** An object with these fields (others are dropped): `rule.object({ city: rule.string() })`. */
  object<R extends Rules>(fields: R): ObjectRule<ValidatedRules<R>> {
    return newRule('object', {
      shape: fields as unknown as Record<string, FieldRule>,
    }) as unknown as ObjectRule<ValidatedRules<R>>
  },

  /**
   * One of these values: a list (`rule.enum(['draft', 'published'])`) or a TypeScript enum
   * (`rule.enum(Status)`).
   */
  enum<const T extends string | number>(
    values: readonly T[] | Readonly<Record<string, T>>,
  ): EnumRule<T> {
    return newRule('enum', { values: enumValues(values) }) as unknown as EnumRule<T>
  },
} as const
