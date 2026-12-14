import { UnprocessableEntityException } from '@nestjs/common'
import type { ModelClass } from '../orm/index.js'
import type { Check, FieldRule, Rules, ValidatedRules } from './rules.js'

/**
 * The input did not pass the rules. It is Nest's `UnprocessableEntityException`, so Nest answers
 * 422 with Laravel's JSON:
 *
 * ```json
 * { "message": "The title field is required. (and 1 more error)",
 *   "errors": { "title": ["The title field is required."], "users.0.email": ["…"] } }
 * ```
 */
export class ValidationException extends UnprocessableEntityException {
  override readonly name = 'ValidationException'

  constructor(
    /** The messages per field (nested fields use dots: `users.0.email`). */
    readonly errors: Readonly<Record<string, readonly string[]>>,
  ) {
    super({ message: summarize(errors), errors })
  }
}

/** Laravel's summary: the first message, then "(and 2 more errors)". */
function summarize(errors: Readonly<Record<string, readonly string[]>>) {
  const messages = Object.values(errors).flat()
  const first = messages[0] ?? 'The given data was invalid.'
  const more = messages.length - 1
  if (more <= 0) return first
  return `${first} (and ${more} more ${more === 1 ? 'error' : 'errors'})`
}

/**
 * Checks `input` against `rules`. Gives the validated data (only the fields the rules name), or
 * throws a `ValidationException` with every message.
 *
 * ```ts
 * const data = await validate({ email: rule.string().required().email() }, body)
 * ```
 */
export async function validate<R extends Rules>(
  rules: R,
  input: unknown,
): Promise<ValidatedRules<R>> {
  const run = new Validation()
  const output = run.object(rules as unknown as Record<string, FieldRule>, plainObject(input), '')
  // Database checks run last, and only for fields that passed every other check.
  for (const check of run.databaseChecks) await check()
  if (run.errors.size > 0) throw new ValidationException(Object.fromEntries(run.errors))
  return output as ValidatedRules<R>
}

class Validation {
  readonly errors = new Map<string, string[]>()
  readonly databaseChecks: (() => Promise<void>)[] = []

  object(
    shape: Readonly<Record<string, FieldRule>>,
    input: Readonly<Record<string, unknown>>,
    prefix: string,
  ) {
    const output: Record<string, unknown> = {}
    for (const [key, rule] of Object.entries(shape)) {
      const path = prefix === '' ? key : `${prefix}.${key}`
      const present = Object.hasOwn(input, key) && input[key] !== undefined
      const result = this.field(rule, present, input[key], path, input, key)
      if (result.keep) output[key] = result.value
    }
    return output
  }

  private fail(rule: FieldRule, path: string, check: Check, defaultMessage: string) {
    const message = fillIn(check.message ?? defaultMessage, rule, path, check)
    const messages = this.errors.get(path)
    if (messages) messages.push(message)
    else this.errors.set(path, [message])
  }

  /** Checks one value. `keep` is false for a missing field (it is left out of the output). */
  private field(
    rule: FieldRule,
    present: boolean,
    raw: unknown,
    path: string,
    parent: Readonly<Record<string, unknown>>,
    key: string,
  ): { keep: boolean; value?: unknown } {
    const { spec } = rule
    const check = (name: Check['name']) => spec.checks.find((one) => one.name === name) ?? { name }

    if (!present) {
      if (spec.required && !spec.sometimes)
        this.fail(rule, path, check('required'), messages.required)
      return { keep: false }
    }
    if (raw === null) {
      if (spec.nullable) return { keep: true, value: null }
      if (spec.required) this.fail(rule, path, check('required'), messages.required)
      else this.fail(rule, path, check('type'), typeMessages[spec.kind])
      return { keep: false }
    }
    if (spec.required && isEmpty(raw)) {
      this.fail(rule, path, check('required'), messages.required)
      return { keep: false }
    }

    const converted = convert(rule, raw)
    if (!converted.ok) {
      this.fail(rule, path, check('type'), typeMessages[spec.kind])
      return { keep: false }
    }
    let value = converted.value
    const size = sizeOf(spec.kind, value)

    for (const one of spec.checks) {
      const failure = this.failedCheck(rule, one, value, size, parent, key, raw)
      if (failure !== undefined) {
        this.fail(rule, path, one, failure)
        return { keep: false }
      }
    }

    if (spec.kind === 'array' && spec.items !== undefined) {
      const items = spec.items
      value = (value as unknown[]).map(
        (item, index) =>
          this.field(items, item !== undefined, item, `${path}.${index}`, {}, String(index)).value,
      )
    }
    if (spec.kind === 'object' && spec.shape !== undefined) {
      value = this.object(spec.shape, value as Record<string, unknown>, path)
    }

    for (const one of spec.checks) {
      const name = one.name
      if (name === 'unique' || name === 'exists') {
        const checked = value
        this.databaseChecks.push(async () => {
          if (!(await passesDatabaseCheck(one, checked))) {
            this.fail(rule, path, one, messages[name])
          }
        })
      }
    }
    return { keep: true, value }
  }

  /** The default message of the check `value` fails, or `undefined` when it passes. */
  private failedCheck(
    rule: FieldRule,
    check: Check,
    value: unknown,
    size: number | undefined,
    parent: Readonly<Record<string, unknown>>,
    key: string,
    raw: unknown,
  ): string | undefined {
    const sized = sizeKind(rule.spec.kind)
    switch (check.name) {
      case 'min':
        return size !== undefined && size < (check.min ?? 0) ? messages.min[sized] : undefined
      case 'max':
        return size !== undefined && size > (check.max ?? 0) ? messages.max[sized] : undefined
      case 'between':
        return size !== undefined && (size < (check.min ?? 0) || size > (check.max ?? 0))
          ? messages.between[sized]
          : undefined
      case 'email':
        return emailPattern.test(String(value)) ? undefined : messages.email
      case 'url':
        return isUrl(String(value)) ? undefined : messages.url
      case 'regex':
        return check.pattern?.test(String(value)) ? undefined : messages.regex
      case 'confirmed': {
        const confirmation = key.includes('_') ? `${key}_confirmation` : `${key}Confirmation`
        return parent[confirmation] === raw ? undefined : messages.confirmed
      }
      case 'in':
        return check.values?.includes(value) ? undefined : messages.in
      default:
        return undefined
    }
  }
}

/** The input as an object (anything else gives no fields). */
function plainObject(input: unknown): Readonly<Record<string, unknown>> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
}

/** Empty for `required`: `''` (or only spaces), `[]` or `{}`. */
function isEmpty(value: unknown) {
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object' && value !== null && !(value instanceof Date)) {
    return Object.keys(value).length === 0
  }
  return false
}

const integerText = /^-?\d+$/
const numberText = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

/** Checks the value's type and turns text from a query string into numbers and booleans. */
function convert(rule: FieldRule, raw: unknown): { ok: boolean; value?: unknown } {
  const { spec } = rule
  switch (spec.kind) {
    case 'string':
      return { ok: typeof raw === 'string', value: raw }
    case 'integer': {
      const value = typeof raw === 'string' && integerText.test(raw.trim()) ? Number(raw) : raw
      return { ok: typeof value === 'number' && Number.isSafeInteger(value), value }
    }
    case 'number': {
      const value = typeof raw === 'string' && numberText.test(raw.trim()) ? Number(raw) : raw
      return { ok: typeof value === 'number' && Number.isFinite(value), value }
    }
    case 'boolean': {
      if (raw === true || raw === 1 || raw === '1' || raw === 'true')
        return { ok: true, value: true }
      if (raw === false || raw === 0 || raw === '0' || raw === 'false') {
        return { ok: true, value: false }
      }
      return { ok: false }
    }
    case 'date': {
      if (raw instanceof Date) return { ok: !Number.isNaN(raw.getTime()), value: raw }
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return { ok: false }
      const value = new Date(raw)
      return { ok: !Number.isNaN(value.getTime()), value }
    }
    case 'array':
      return { ok: Array.isArray(raw), value: raw }
    case 'object':
      return {
        ok: typeof raw === 'object' && raw !== null && !Array.isArray(raw),
        value: raw,
      }
    case 'enum': {
      const values = spec.values ?? []
      if (values.includes(raw as string | number)) return { ok: true, value: raw }
      // '1' from a query string, for an enum of numbers.
      if (typeof raw === 'string' && numberText.test(raw) && values.includes(Number(raw))) {
        return { ok: true, value: Number(raw) }
      }
      return { ok: false }
    }
  }
}

/** What `min`, `max` and `between` compare: characters, the number itself, or items. */
function sizeOf(kind: FieldRule['spec']['kind'], value: unknown) {
  if (kind === 'string') return [...String(value)].length
  if (kind === 'integer' || kind === 'number') return value as number
  if (kind === 'array') return (value as unknown[]).length
  return undefined
}

function sizeKind(kind: FieldRule['spec']['kind']) {
  if (kind === 'array') return 'array'
  if (kind === 'integer' || kind === 'number') return 'number'
  return 'string'
}

// Like Laravel's `email` rule: something, @, then a domain.
const emailPattern = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/

function isUrl(value: string) {
  return /^[a-z][a-z\d+.-]*:\/\/\S+$/i.test(value) && URL.canParse(value)
}

async function passesDatabaseCheck(check: Check, value: unknown) {
  const model = check.model as ModelClass
  type Where = { where(...args: unknown[]): Where; exists(): Promise<boolean> }
  let query = (model as unknown as { query(): Where }).query().where(check.column, value)
  if (check.name === 'exists') return query.exists()
  const ignore = ignoredValue(check.ignore)
  if (ignore !== undefined) query = query.where(check.ignoreColumn ?? 'id', '!=', ignore)
  return !(await query.exists())
}

/** `ignore: post` means the post's id; `ignore: '5'` the id 5. */
function ignoredValue(ignore: unknown) {
  if (ignore === null || ignore === undefined || ignore === '') return undefined
  if (typeof ignore === 'object') return (ignore as { id?: unknown }).id
  return ignore
}

// ----- Messages: Laravel's own English messages -----

const messages = {
  required: 'The :attribute field is required.',
  min: {
    string: 'The :attribute field must be at least :min characters.',
    number: 'The :attribute field must be at least :min.',
    array: 'The :attribute field must have at least :min items.',
  },
  max: {
    string: 'The :attribute field must not be greater than :max characters.',
    number: 'The :attribute field must not be greater than :max.',
    array: 'The :attribute field must not have more than :max items.',
  },
  between: {
    string: 'The :attribute field must be between :min and :max characters.',
    number: 'The :attribute field must be between :min and :max.',
    array: 'The :attribute field must have between :min and :max items.',
  },
  email: 'The :attribute field must be a valid email address.',
  url: 'The :attribute field must be a valid URL.',
  regex: 'The :attribute field format is invalid.',
  confirmed: 'The :attribute field confirmation does not match.',
  in: 'The selected :attribute is invalid.',
  unique: 'The :attribute has already been taken.',
  exists: 'The selected :attribute is invalid.',
} as const

const typeMessages: Record<FieldRule['spec']['kind'], string> = {
  string: 'The :attribute field must be a string.',
  integer: 'The :attribute field must be an integer.',
  number: 'The :attribute field must be a number.',
  boolean: 'The :attribute field must be true or false.',
  date: 'The :attribute field must be a valid date.',
  array: 'The :attribute field must be an array.',
  object: 'The :attribute field must be an object.',
  enum: 'The selected :attribute is invalid.',
}

/** Fills in `:attribute`, `:Attribute`, `:min` and `:max`. */
function fillIn(message: string, rule: FieldRule, path: string, check: Check) {
  const attribute = rule.spec.label ?? displayName(path)
  return message
    .replaceAll(':attribute', attribute)
    .replaceAll(':Attribute', attribute.charAt(0).toUpperCase() + attribute.slice(1))
    .replaceAll(':min', String(check.min ?? ''))
    .replaceAll(':max', String(check.max ?? ''))
}

/** Like Laravel: `teamName` and `team_name` are "team name"; `users.0.email` stays as it is. */
function displayName(path: string) {
  return path
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replaceAll('_', ' ')
}
