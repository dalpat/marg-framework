import { STATUS_CODES } from 'node:http'
import { expect } from 'vitest'
import type { LoggedLine } from '../log/logger.js'
import { assertionError, check } from './assertion-error.js'
import { readSetCookie } from './cookie-jar.js'

/** A JSON value, as `assertJson` and `assertExactJson` take it. */
export type JsonExpectation = Readonly<Record<string, unknown>> | readonly unknown[]

/**
 * The response to a test request, with chainable checks (like Laravel's `TestResponse`). Each
 * check returns the response, so they chain:
 *
 * ```ts
 * response.assertCreated().assertJsonPath('title', 'Hi')
 * ```
 *
 * A failed check shows the status and the body (and, for a server error, what the app logged).
 */
export class TestResponse {
  /** The response body as text. */
  readonly text: string

  /** @internal Made by the test client. */
  constructor(
    /** The request, like `POST /api/posts`. */
    readonly request: string,
    /** The status code, like `200`. */
    readonly status: number,
    readonly headers: Headers,
    text: string,
    private readonly serverErrors: () => readonly LoggedLine[],
  ) {
    this.text = text
  }

  /** The body: parsed JSON when the response is JSON, else the text. */
  get body(): unknown {
    return this.isJson() ? this.parsedJson() : this.text
  }

  /**
   * The JSON body, or one value in it by its path (`'data.0.title'`).
   *
   * ```ts
   * const post = response.json<{ id: number }>()
   * const title = response.json<string>('data.0.title')
   * ```
   */
  json<Value = unknown>(path?: string): Value {
    const json = this.parsedJson()
    return (path === undefined ? json : valueAt(json, path).value) as Value
  }

  /** Checks the status code. */
  assertStatus(status: number): this {
    if (this.status !== status) {
      this.fail(`Expected status ${statusName(status)}, but got ${statusName(this.status)}.`)
    }
    return this
  }

  /** Any 2xx status. */
  assertSuccessful(): this {
    if (this.status < 200 || this.status > 299) {
      this.fail(`Expected a successful status (2xx), but got ${statusName(this.status)}.`)
    }
    return this
  }

  /** 200 OK. */
  assertOk(): this {
    return this.assertStatus(200)
  }

  /** 201 Created. */
  assertCreated(): this {
    return this.assertStatus(201)
  }

  /** 204 No Content, with an empty body. */
  assertNoContent(): this {
    this.assertStatus(204)
    if (this.text !== '') this.fail('Expected an empty body (204 No Content).')
    return this
  }

  /** 401 Unauthorized: a guest where a user must be logged in. */
  assertUnauthorized(): this {
    return this.assertStatus(401)
  }

  /** 403 Forbidden. */
  assertForbidden(): this {
    return this.assertStatus(403)
  }

  /** 404 Not Found. */
  assertNotFound(): this {
    return this.assertStatus(404)
  }

  /** 422 Unprocessable: validation failed. See `assertInvalid()` for the fields. */
  assertUnprocessable(): this {
    return this.assertStatus(422)
  }

  /** 429 Too Many Requests. */
  assertTooManyRequests(): this {
    return this.assertStatus(429)
  }

  /**
   * Checks for validation errors (status 422): of these fields, or of fields whose message contains
   * a text.
   *
   * ```ts
   * response.assertInvalid(['title', 'body'])
   * response.assertInvalid({ title: 'required' })
   * ```
   */
  assertInvalid(fields: string | readonly string[] | Readonly<Record<string, string>>): this {
    this.assertStatus(422)
    const errors = this.validationErrors()
    const wanted: [string, string | undefined][] =
      typeof fields === 'string'
        ? [[fields, undefined]]
        : Array.isArray(fields)
          ? fields.map((field: string) => [field, undefined])
          : Object.entries(fields)
    for (const [field, part] of wanted) {
      const messages = errors[field]
      if (messages === undefined) {
        this.fail(`Expected a validation error for '${field}', but it has none.`)
      }
      if (part !== undefined && !messages.some((message) => message.includes(part))) {
        this.fail(
          `Expected a validation error for '${field}' containing ${JSON.stringify(part)}, ` +
            `but its messages are: ${JSON.stringify(messages)}.`,
        )
      }
    }
    return this
  }

  /** Checks there are no validation errors (for these fields, when given). */
  assertValid(fields?: string | readonly string[]): this {
    if (this.status !== 422) return this
    const errors = this.validationErrors()
    const keys = fields === undefined ? Object.keys(errors) : [fields].flat()
    const found = keys.filter((key) => errors[key] !== undefined)
    if (found.length > 0) {
      this.fail(`Expected no validation errors, but got some for: ${found.join(', ')}.`)
    }
    return this
  }

  /** The JSON contains these values (other keys may be there too), like Laravel's `assertJson`. */
  assertJson(expected: JsonExpectation): this {
    check(() =>
      expect(
        this.json(),
        this.context('The JSON does not contain the expected values.'),
      ).toMatchObject(expected as Record<string, unknown>),
    )
    return this
  }

  /** The JSON is exactly this. */
  assertExactJson(expected: JsonExpectation): this {
    check(() =>
      expect(this.json(), this.context('The JSON is not exactly the expected JSON.')).toEqual(
        expected,
      ),
    )
    return this
  }

  /**
   * The value at a path (`'data.0.title'`) is this, or passes this check.
   *
   * ```ts
   * response.assertJsonPath('title', 'Hi')
   * response.assertJsonPath('id', (id) => typeof id === 'number')
   * ```
   */
  assertJsonPath(path: string, expected: unknown): this {
    const { found, value } = valueAt(this.json(), path)
    if (!found) this.fail(`The JSON has no '${path}'.`)
    if (typeof expected === 'function') {
      if (!(expected as (value: unknown) => boolean)(value)) {
        this.fail(`The check for '${path}' failed. Its value is ${JSON.stringify(value)}.`)
      }
      return this
    }
    check(() =>
      expect(value, this.context(`The JSON at '${path}' is not the expected value.`)).toEqual(
        expected,
      ),
    )
    return this
  }

  /** The JSON (or the array at a path) has this many items. */
  assertJsonCount(count: number, path?: string): this {
    const { found, value } =
      path === undefined ? { found: true, value: this.json() } : valueAt(this.json(), path)
    const where = path === undefined ? 'The JSON' : `The JSON at '${path}'`
    if (!found) this.fail(`The JSON has no '${path}'.`)
    const items = Array.isArray(value)
      ? value.length
      : typeof value === 'object' && value !== null
        ? Object.keys(value).length
        : undefined
    if (items === undefined) this.fail(`${where} is not a list, so it has no count.`)
    if (items !== count) this.fail(`${where} has ${items} items, not ${count}.`)
    return this
  }

  /** The response has the header (with this value, when given). */
  assertHeader(name: string, value?: string): this {
    const actual = this.headers.get(name)
    if (actual === null) this.fail(`Expected the header '${name}', but the response has none.`)
    if (value !== undefined && actual !== value) {
      this.fail(
        `Expected the header '${name}' to be ${JSON.stringify(value)}, but it is ${JSON.stringify(actual)}.`,
      )
    }
    return this
  }

  /** The response sets the cookie (with this value, when given). */
  assertCookie(name: string, value?: string): this {
    const cookie = this.headers
      .getSetCookie()
      .map(readSetCookie)
      .find((candidate) => candidate.name === name)
    if (cookie === undefined) this.fail(`Expected the response to set the cookie '${name}'.`)
    if (value !== undefined && cookie.value !== value) {
      this.fail(
        `Expected the cookie '${name}' to be ${JSON.stringify(value)}, but it is ${JSON.stringify(cookie.value)}.`,
      )
    }
    return this
  }

  private isJson() {
    return /\bjson\b/i.test(this.headers.get('content-type') ?? '')
  }

  private parsedJson(): unknown {
    try {
      return JSON.parse(this.text)
    } catch {
      this.fail('Expected a JSON body, but it is not JSON.')
    }
  }

  private validationErrors(): Record<string, string[]> {
    const errors = (this.json() as { errors?: unknown } | null)?.errors
    if (typeof errors !== 'object' || errors === null) {
      this.fail('Expected validation errors (an `errors` object in the JSON), but there are none.')
    }
    return errors as Record<string, string[]>
  }

  /** The request, the status and the body (and what the app logged, for a server error). */
  private context(problem: string): string {
    const lines = [problem, '', `${this.request} → ${statusName(this.status)}`]
    lines.push(
      this.text === '' ? '(empty body)' : shortBody(this.isJson() ? pretty(this.text) : this.text),
    )
    const errors = this.serverErrors()
    if (errors.length > 0) {
      lines.push('', 'The app logged:')
      for (const error of errors) {
        lines.push(`  ${error.level.toUpperCase()}: ${error.message}`)
        const exception = error.context.exception
        if (exception instanceof Error && exception.stack !== undefined) {
          lines.push(indent(exception.stack.split('\n').slice(0, 12).join('\n')))
        }
      }
    }
    return lines.join('\n')
  }

  private fail(problem: string): never {
    throw assertionError(this.context(problem))
  }
}

/** `201 Created`. */
function statusName(status: number) {
  const name = STATUS_CODES[status]
  return name === undefined ? String(status) : `${status} ${name}`
}

function pretty(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

function shortBody(text: string) {
  return text.length > 3000
    ? `${text.slice(0, 3000)}\n… (${text.length - 3000} more characters)`
    : text
}

function indent(text: string) {
  return text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')
}

/** The value at `'data.0.title'`, and whether it is there. */
function valueAt(json: unknown, path: string): { found: boolean; value: unknown } {
  let value = json
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !(key in value)) {
      return { found: false, value: undefined }
    }
    value = (value as Record<string, unknown>)[key]
  }
  return { found: true, value }
}
