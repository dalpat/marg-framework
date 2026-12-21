import { STATUS_CODES } from 'node:http'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HttpException } from '@nestjs/common'
import { margPackageDirectory } from '../cli/marg-package.js'
import { HttpError, httpErrorStatusProblem } from '../http/exceptions.js'
import { type Request, Response } from '../http/middleware.js'
import type { LogManager } from '../log/logger.js'
import { currentRequest } from './request-context.js'

/** An error class: `InvalidOrder`, `Error`. Entries match with `instanceof`, so subclasses too. */
export type ErrorClass = abstract new (...args: never[]) => object

/** The instance of an error class: `InvalidOrder` for `typeof InvalidOrder`. */
export type ErrorOf<TClass> = TClass extends abstract new (
  ...args: never[]
) => infer TError
  ? TError
  : never

/** What a render hook gives: a `response(…)`, or `undefined` for the default answer. */
export type RenderResult = Response | undefined

/**
 * Where an error happened, for a report hook or an error's own `report()`: the request id (the
 * `X-Request-Id` of the answer and of the log lines), method and path. Empty outside a request.
 */
export interface ErrorContext {
  readonly requestId?: string
  readonly method?: string
  readonly path?: string
}

/**
 * `[InvalidOrder, (error, context) => tracker.capture(error, context)]`: `error` is an
 * `InvalidOrder`.
 */
export type ReportEntries<TClasses extends readonly unknown[]> = {
  readonly [Index in keyof TClasses]: readonly [
    TClasses[Index],
    (error: ErrorOf<TClasses[Index]>, context: ErrorContext) => unknown,
  ]
}

/** `[InvalidOrder, (error, request) => response({ … }, 422)]`: `error` is an `InvalidOrder`. */
export type RenderEntries<TClasses extends readonly unknown[]> = {
  readonly [Index in keyof TClasses]: readonly [
    TClasses[Index],
    (error: ErrorOf<TClasses[Index]>, request: Request) => RenderResult | Promise<RenderResult>,
  ]
}

/**
 * How the app reports and answers errors, in `createApp({ errors })` (like Laravel's
 * `withExceptions()`). Each entry is `[ErrorClass, fn]`, matched with `instanceof`.
 *
 * ```ts
 * createApp({
 *   errors: {
 *     report: [[Error, (error, context) => tracker.capture(error, context)]],
 *     render: [[InvalidOrder, (error) => response({ message: error.message }, 422)]],
 *     dontReport: [ClientDisconnected],
 *   },
 * })
 * ```
 */
export interface ErrorOptions<
  TReport extends readonly unknown[] = readonly ErrorClass[],
  TRender extends readonly unknown[] = readonly ErrorClass[],
> {
  /**
   * Run for each reported error of the class, as well as the log line. Every entry that matches
   * runs, in order. HTTP errors below 500 (`abort(404)`, a 422) are not reported.
   */
  readonly report?: ReportEntries<TReport>
  /**
   * The answer for an error of the class: `(error, request) => response(body, status)`. The first
   * entry that matches and gives a response wins; `undefined` falls back to the default answer.
   */
  readonly render?: RenderEntries<TRender>
  /** Errors never reported: no hook, no log line. */
  readonly dontReport?: readonly ErrorClass[]
}

/** An error's own answer and report, like Laravel's `render()` and `report()` on an exception. */
interface SelfHandling {
  render?(request: Request): RenderResult | Promise<RenderResult>
  report?(context: ErrorContext): unknown
}

/** An error `fakeErrors()` recorded, and the request it happened in. @internal */
export interface FakedError {
  readonly error: unknown
  readonly requestId: string | undefined
}

/** The default answer to an error: its status and JSON body. @internal */
export interface ErrorAnswer {
  readonly status: number
  readonly body: Readonly<Record<string, unknown>>
}

/**
 * Reports and answers errors for one app: the hooks of `createApp({ errors })`, the error's own
 * `report()`, `render()` and `status`, and Laravel's one JSON shape. `marg/testing`'s
 * `app.fakeErrors()` records instead of reporting. @internal
 */
export class ErrorHandler {
  private faked: FakedError[] | undefined

  constructor(
    private readonly options: ErrorOptions,
    private readonly logger: LogManager,
    /** `APP_DEBUG`: 5xx answers show the error, its place and its stack. */
    readonly debug: boolean,
  ) {}

  /** False for `dontReport` classes, and for HTTP errors below 500 (the client's mistakes). */
  shouldReport(error: unknown): boolean {
    if ((this.options.dontReport ?? []).some((type) => isInstance(error, type))) return false
    return statusOf(error) >= 500
  }

  /**
   * Reports an error: the error's own `report(context)` if it has one (unless it returns
   * `false`), else every matching hook and the log line. Marg calls it once for each error Nest
   * handles, before any filter answers. Async hooks are not waited for; their failures are
   * logged. Reporting never throws, whatever was thrown.
   */
  report(error: unknown): void {
    try {
      if (!this.shouldReport(error)) return
      const context = requestContext()
      if (this.faked !== undefined) {
        this.faked.push({ error, requestId: context.requestId })
        return
      }
      const own = safely(() => (error as SelfHandling | null)?.report, undefined)
      if (typeof own === 'function') {
        const result = this.guard(() => own.call(error, context), 'its report()')
        if (result !== false) return
      }
      for (const [type, hook] of this.options.report ?? []) {
        if (!isInstance(error, type)) continue
        this.guard(() => hook(error as never, context), `the report hook for ${nameOf(type)}`)
      }
      const message = wrongStatusMessage(error) ?? messageOf(error)
      this.logger.write('error', message, { exception: error }, 'ExceptionsHandler')
    } catch {
      // Reporting must never break the answer.
    }
  }

  /**
   * For a command (`marg posts:prune`): the error's own `report()` or the hooks, waited for, and
   * the log line (a cron run has no terminal), like Laravel.
   */
  async reportForCommand(error: unknown): Promise<void> {
    if (!this.shouldReport(error)) return
    const context: ErrorContext = {}
    const own = safely(() => (error as SelfHandling | null)?.report, undefined)
    if (typeof own === 'function') {
      const result = await this.guardAsync(() => own.call(error, context), 'its report()')
      if (result !== false) return
    }
    for (const [type, hook] of this.options.report ?? []) {
      if (!isInstance(error, type)) continue
      await this.guardAsync(
        () => hook(error as never, context),
        `the report hook for ${nameOf(type)}`,
      )
    }
    const message = wrongStatusMessage(error) ?? messageOf(error)
    this.logger.write('error', message, { exception: error }, 'Console')
  }

  /** The error's own `render(request)`, else the first render hook that gives a response. */
  async customAnswer(error: unknown, request: Request): Promise<Response | undefined> {
    const own = safely(() => (error as SelfHandling | null)?.render, undefined)
    if (typeof own === 'function') {
      const answer = await own.call(error, request)
      if (answer !== undefined) return toResponse(answer, error)
    }
    for (const [type, hook] of this.options.render ?? []) {
      if (!isInstance(error, type)) continue
      const answer = await hook(error as never, request)
      if (answer !== undefined) return toResponse(answer, error)
    }
    return undefined
  }

  /**
   * The default answer: `{ message }` (plus `errors` on 422, and other keys a Nest exception
   * carries). 5xx errors that are not HTTP errors say "Server Error", unless `APP_DEBUG` is on;
   * then 5xx answers add `exception`, `file`, `line` and `trace`.
   */
  answer(error: unknown, unknownRoute = false): ErrorAnswer {
    const status = statusOf(error)
    if (unknownRoute) return { status, body: { message: STATUS_CODES[404] as string } }
    const bodyProblem = bodyParserMessage(error)
    if (bodyProblem !== undefined) return { status, body: { message: bodyProblem } }
    let body: Record<string, unknown>
    if (isInstance(error, HttpException)) {
      body = httpExceptionBody(error as HttpException, status)
    } else if (isHttpError(error)) {
      // Like Nest's HttpException: the message shows for every status.
      body = { message: messageOf(error) || statusText(status) }
    } else if (this.debug) {
      body = { message: wrongStatusMessage(error) ?? (messageOf(error) || statusText(status)) }
    } else {
      body = { message: 'Server Error' }
    }
    if (status >= 500 && this.debug) body = { ...body, ...debugDetails(error) }
    return { status, body }
  }

  /** `app.fakeErrors()`: from now on, reported errors are kept instead. @internal */
  fake(): void {
    this.faked ??= []
  }

  /** The errors reported since `fake()`, or `undefined` without it. @internal */
  fakedErrors(): readonly FakedError[] | undefined {
    return this.faked
  }

  private guard<T>(run: () => T, what: string): T | undefined {
    try {
      const result = run()
      if (result instanceof Promise) {
        result.catch((failure: unknown) => this.hookFailed(failure, what))
      }
      return result
    } catch (failure) {
      this.hookFailed(failure, what)
      return undefined
    }
  }

  private async guardAsync(run: () => unknown, what: string): Promise<unknown> {
    try {
      return await run()
    } catch (failure) {
      this.hookFailed(failure, what)
      return undefined
    }
  }

  private hookFailed(failure: unknown, what: string) {
    this.logger.write(
      'error',
      `Reporting an error failed in ${what}: ${messageOf(failure)}`,
      { exception: failure },
      'ExceptionsHandler',
    )
  }
}

/**
 * The HTTP status of an error: Nest's HttpException's, Marg's HttpError's, else 500. A `status`
 * field on any other error (an HTTP client's, an SDK's) means nothing here: it is a bug.
 */
export function statusOf(error: unknown): number {
  return safely(() => {
    if (error instanceof HttpException) return error.getStatus()
    if (isHttpError(error)) return error.status
    return 500
  }, 500)
}

/** An HttpError with a status from 400 to 599 (a wrong one makes it a 500, with a clear log). */
function isHttpError(error: unknown): error is HttpError {
  return safely(
    () => error instanceof HttpError && httpErrorStatusProblem(error.status) === undefined,
    false,
  )
}

/** `WrongStatus.status is 700: …`, for an HttpError whose class set a wrong status. */
function wrongStatusMessage(error: unknown): string | undefined {
  return safely(() => {
    if (!(error instanceof HttpError) || httpErrorStatusProblem(error.status) === undefined) {
      return undefined
    }
    return `${errorClassName(error)}.status is ${String(error.status)}: an HttpError’s status must be a number from 400 to 599.`
  }, undefined)
}

/** "Not Found", "Conflict", … */
export function statusText(status: number): string {
  return STATUS_CODES[status] ?? 'Error'
}

/** The class name of an error: `InvalidOrder`. */
export function errorClassName(error: unknown): string {
  return safely(
    () => {
      if (typeof error === 'object' && error !== null) {
        const name = (error as { constructor?: { name?: unknown } }).constructor?.name
        if (typeof name === 'string' && name !== '' && name !== 'Object') return name
        const own = (error as { name?: unknown }).name
        if (typeof own === 'string' && own !== '') return own
      }
      return typeof error
    },
    typeof error,
  )
}

/**
 * The message of an error (or the text of a thrown non-error). Safe for anything thrown: an
 * object without a prototype, a symbol, `undefined`, getters that throw.
 */
export function messageOf(error: unknown): string {
  return safely(
    () => {
      const message = (error as { message?: unknown } | null)?.message
      if (typeof message === 'string') return message
      if (typeof error === 'symbol') return error.toString()
      return String(error)
    },
    `(a thrown ${errorClassName(error)} that cannot be shown)`,
  )
}

/** Runs `read`; if it throws, gives `fallback`. Thrown values can be anything. */
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

/** The request id, method and path of the request being handled, if any. */
function requestContext(): ErrorContext {
  const request = currentRequest()
  if (request === undefined) return {}
  return { requestId: request.id, method: request.method, path: request.path }
}

/**
 * Plain messages for Express's body parser (Nest turns its errors into HTTP exceptions with the
 * parser's error as the cause): bad JSON, a body too large.
 */
function bodyParserMessage(error: unknown): string | undefined {
  const type = safely(
    () => (error as { cause?: { type?: unknown } } | null)?.cause?.type,
    undefined,
  )
  if (type === 'entity.parse.failed') return 'The request body is not valid JSON.'
  if (type === 'entity.too.large') return 'The request body is too large.'
  return undefined
}

/**
 * An HttpException's body in Laravel's shape: Nest's `error` and `statusCode` keys go; other keys
 * stay. A list of messages (Nest's ValidationPipe) becomes `message` (the first, like Laravel's
 * summary) and `messages` (all of them).
 */
function httpExceptionBody(error: HttpException, status: number): Record<string, unknown> {
  const response = error.getResponse()
  if (typeof response !== 'object' || response === null) {
    const message = typeof response === 'string' && response !== '' ? response : statusText(status)
    // Nest adds the `errorCode` option to a text body too.
    return error.errorCode === undefined ? { message } : { message, errorCode: error.errorCode }
  }
  const { message, statusCode, error: nestError, ...rest } = response as Record<string, unknown>
  const body: Record<string, unknown> = {}
  if (typeof message === 'string' && message !== '') {
    body.message = message
  } else if (Array.isArray(message) && message.length > 0) {
    body.message = summarize(message.map(String))
    body.messages = message
  } else {
    body.message = statusText(status)
  }
  // `error` is Nest's description ("Bad Request") when it comes with `statusCode` (Nest's
  // `createBody`), or when it is the status text. An app's own `error` key stays.
  const nestsDescription = statusCode !== undefined || nestError === statusText(status)
  if (nestError !== undefined && !nestsDescription) body.error = nestError
  return { ...body, ...rest }
}

/** Laravel's summary: the first message, then "(and 2 more errors)". */
function summarize(messages: readonly string[]) {
  const [first, ...others] = messages
  if (others.length === 0) return first as string
  return `${first} (and ${others.length} more ${others.length === 1 ? 'error' : 'errors'})`
}

/**
 * `exception`, `file`, `line` and `trace` of an error, for APP_DEBUG answers. `file` and `line`
 * are the first place in the app's own code (not Marg's, not a package's); in `trace`, package
 * frames start with `vendor: ` and keep only the path inside the package.
 */
export function debugDetails(error: unknown) {
  const stack = safely(() => (error instanceof Error ? String(error.stack ?? '') : ''), '')
  const frames = stack
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .map((line) => line.slice(3))
  const places = frames.map(placeOf)
  const place =
    places.find((found) => found !== undefined && isAppFile(found.file)) ??
    places.find((found) => found !== undefined)
  return {
    exception: errorClassName(error),
    ...(place === undefined ? {} : { file: place.file, line: place.line }),
    trace: frames.map(shortFrame),
  }
}

/** Marg's own code, as file paths in a stack show it. */
const margFolders = ['src', 'dist'].map((folder) => join(margPackageDirectory, folder) + sep)

function isAppFile(file: string) {
  if (margFolders.some((folder) => file.startsWith(folder))) return false
  return !file.includes(`${sep}node_modules${sep}`)
}

/** `vendor: RouterExecutionContext.create (@nestjs/core/router/router-execution-context.js:80:37)` */
function shortFrame(frame: string) {
  const inPackage =
    /(?:file:\/\/)?[^\s()]*[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?/
  return inPackage.test(frame) ? `vendor: ${frame.replace(inPackage, '')}` : frame
}

/** The file and line of a stack frame: `PostController.show (/app/src/…/PostController.ts:12:5)`. */
function placeOf(frame: string): { file: string; line: number } | undefined {
  const match = /\(?((?:file:\/\/)?[^\s()]+):(\d+):\d+\)?$/.exec(frame)
  if (match === null) return undefined
  const [, raw, line] = match as unknown as [string, string, string]
  if (raw.startsWith('node:')) return undefined
  let file = raw
  if (file.startsWith('file://')) {
    try {
      file = fileURLToPath(file)
    } catch {
      // Keep it as it is.
    }
  }
  return { file, line: Number(line) }
}

/** A hook's answer as a response: a plain value becomes the body, with the error's status. */
function toResponse(answer: unknown, error: unknown): Response {
  return answer instanceof Response ? answer : new Response(answer, statusOf(error))
}

function isInstance(error: unknown, type: ErrorClass) {
  try {
    return error instanceof type
  } catch {
    return false
  }
}

function nameOf(type: ErrorClass) {
  return type.name || 'an error class'
}

/** Checks `createApp({ errors })` for apps without TypeScript's check. @internal */
export function checkErrorOptions(options: unknown) {
  if (options === undefined) return
  const where = 'bootstrap/app.ts: errors'
  if (typeof options !== 'object' || options === null) {
    throw new Error(`${where} must be an object: { report, render, dontReport }.`)
  }
  const { report, render, dontReport } = options as Record<string, unknown>
  for (const [key, list] of [
    ['report', report],
    ['render', render],
  ] as const) {
    if (list === undefined) continue
    if (!Array.isArray(list)) throw new Error(`${where}.${key} must be a list of [ErrorClass, fn].`)
    for (const entry of list) {
      if (
        !Array.isArray(entry) ||
        typeof entry[0] !== 'function' ||
        typeof entry[1] !== 'function'
      ) {
        throw new Error(
          `${where}.${key}: each entry is [ErrorClass, fn], like [InvalidOrder, (error) => …].`,
        )
      }
    }
  }
  if (dontReport !== undefined) {
    if (!Array.isArray(dontReport) || dontReport.some((type) => typeof type !== 'function')) {
      throw new Error(
        `${where}.dontReport must be a list of error classes, like [ClientDisconnected].`,
      )
    }
  }
}

/**
 * The start-up warning for `APP_DEBUG=true` on a server: any `APP_ENV` but `local` and `testing`
 * (production, staging, …). `undefined` when there is nothing to say. @internal
 */
export function debugOnServerWarning(app: { readonly debug: boolean; readonly env: string }) {
  if (!app.debug || app.env === 'local' || app.env === 'testing') return undefined
  return (
    `APP_DEBUG=true with APP_ENV=${app.env}: error answers show messages, file paths and stack ` +
    'traces to anyone. Set APP_DEBUG=false on every server (.env or the server environment).'
  )
}
