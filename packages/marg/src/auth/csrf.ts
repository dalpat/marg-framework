/**
 * The CSRF exemption list, like Laravel's `preventRequestForgery(except: [...])`:
 * `createApp({ csrf: { except: ['webhooks/*'] } })`. Paths in the list skip the CSRF check (for
 * webhooks and other calls from servers outside `/api`). Everything else that uses cookies is
 * checked, before route middleware and the controller.
 */

/** What TypeScript says about a wrong `csrf.except` entry. */
export interface CsrfExceptError<TMessage extends string> {
  readonly 'csrf.except': TMessage
}

type CheckedPath<TPath> = TPath extends string
  ? string extends TPath
    ? string
    : TPath extends '' | '/'
      ? CsrfExceptError<"An empty path. Name the path, like 'webhooks/*'.">
      : TPath extends '*' | '/*' | '*/' | '/*/' | '**' | '/**' | '*/*' | '/*/*'
        ? CsrfExceptError<"This matches every path, so it would turn CSRF off. Calls from servers belong in routes/api.ts (no CSRF there), or list their paths, like 'webhooks/*'.">
        : TPath
  : CsrfExceptError<"A path is a string, like 'webhooks/*'.">

/**
 * The `csrf.except` list, checked by TypeScript. Use it as `NoInfer<CheckedCsrfExcept<T>> & T`,
 * with `const T extends readonly unknown[]`.
 */
export type CheckedCsrfExcept<TList extends readonly unknown[]> = number extends TList['length']
  ? readonly CheckedPath<TList[number]>[]
  : { readonly [Index in keyof TList]: CheckedPath<TList[Index]> }

/** `createApp({ csrf })`: the CSRF check's settings. */
export interface CsrfOptions<TExcept extends readonly unknown[] = readonly string[]> {
  /**
   * Paths that skip the CSRF check, like Laravel's `except`: `['webhooks/*', 'stripe/*']`. `*`
   * matches anything (slashes too); a leading or trailing `/` makes no difference; the query
   * string is not part of the path. Calls from servers are best in `routes/api.ts`, which has no
   * CSRF check: use this list for the ones that must live outside `/api`. Always check the
   * caller's signature in such a route.
   */
  readonly except?: NoInfer<CheckedCsrfExcept<TExcept>> & TExcept
}

const where = 'bootstrap/app.ts'

/** What is wrong with `createApp({ csrf })`: every problem, for one error. @internal */
export function csrfProblems(csrf: unknown): string[] {
  if (csrf === undefined) return []
  if (typeof csrf !== 'object' || csrf === null || Array.isArray(csrf)) {
    return [`csrf must be an object, like { except: ['webhooks/*'] }, got ${JSON.stringify(csrf)}`]
  }
  const problems: string[] = []
  for (const key of Object.keys(csrf)) {
    if (key !== 'except') problems.push(`csrf has an unknown key '${key}'. The only key is except.`)
  }
  const except = (csrf as { except?: unknown }).except
  if (except === undefined) return problems
  if (!Array.isArray(except)) {
    problems.push(
      `csrf.except must be a list of paths, like ['webhooks/*'], got ${JSON.stringify(except)}`,
    )
    return problems
  }
  for (const pattern of except as unknown[]) {
    if (typeof pattern !== 'string') {
      problems.push(
        `csrf.except has ${JSON.stringify(pattern)}: a path is a string, like 'webhooks/*'.`,
      )
    } else if (trimSlashes(pattern.trim()) === '') {
      problems.push(
        `csrf.except has ${JSON.stringify(pattern)}: an empty path. Remove it, or name the path, like 'webhooks/*'.`,
      )
    } else if (/^[*/\s]+$/.test(pattern)) {
      problems.push(
        `csrf.except has '${pattern}': it matches every path, so it would turn CSRF off for the ` +
          'whole app. Calls from servers (webhooks) belong in routes/api.ts, which has no CSRF ' +
          "check; or list only their paths, like 'webhooks/*'.",
      )
    } else if (/[?#\s]|:\/\//.test(pattern)) {
      problems.push(
        `csrf.except has '${pattern}': a path has no query string, host or spaces, like 'webhooks/stripe'.`,
      )
    }
  }
  return problems
}

/** Throws one error that lists every problem of `createApp({ csrf })`. @internal */
export function checkCsrfOptions(csrf: unknown) {
  const problems = csrfProblems(csrf)
  if (problems.length === 0) return
  const count = problems.length === 1 ? 'a problem' : `${problems.length} problems`
  throw new Error(
    [`${where}: createApp({ csrf }) has ${count}.`, ...problems.map((p) => `  - ${p}`)].join('\n'),
  )
}

/** The paths of `csrf.except`, ready to match requests. @internal */
export class CsrfExcept {
  private readonly patterns: readonly RegExp[]

  constructor(readonly list: readonly string[] = []) {
    this.patterns = list.map(
      (pattern) =>
        new RegExp(
          `^${trimSlashes(pattern.trim())
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}$`,
          // Like the router: Express matches paths case-insensitively.
          'i',
        ),
    )
  }

  /**
   * True when the request path (as the client sent it: `request.originalUrl`, with any query
   * string) is in the list. A path that could reach another route than it seems to (`..`
   * segments, an encoded `/` or `\`, empty segments) never matches: it gets the CSRF check.
   */
  matches(url: string): boolean {
    if (this.patterns.length === 0) return false
    const path = cleanPath(url)
    return path !== undefined && this.patterns.some((pattern) => pattern.test(path))
  }

  /** True when a route's path (like `/webhooks/:provider`) is in the list. */
  matchesRoute(routePath: string): boolean {
    return this.matches(routePath)
  }
}

/** `/webhooks/stripe/?x=1` → `webhooks/stripe`; `undefined` for a path that is not plain. */
function cleanPath(url: string): string | undefined {
  const raw = url.split(/[?#]/)[0] as string
  if (!raw.startsWith('/') || raw.includes('\\')) return undefined
  const segments = raw.slice(1).split('/')
  // One trailing slash is fine (Express routes `/a/` like `/a`); other empty segments are not.
  if (segments.length > 1 && segments.at(-1) === '') segments.pop()
  const decoded: string[] = []
  for (const segment of segments) {
    let text: string
    try {
      text = decodeURIComponent(segment)
    } catch {
      return undefined
    }
    if (text === '' && segments.length > 1) return undefined
    if (text === '.' || text === '..' || /[/\\]/.test(text)) return undefined
    decoded.push(text)
  }
  return decoded.join('/')
}

function trimSlashes(text: string) {
  return text.replace(/^\/+|\/+$/g, '')
}
