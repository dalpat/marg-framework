/**
 * Which route wins: the most specific one, whatever the order the routes are written in, like
 * Laravel Rust and Go. From the left, the first segment where two paths differ decides: a fixed
 * segment beats a parameter, and a parameter beats a wildcard. Nest registers the routes in that
 * order (its `routeResolutionStrategy: 'specificity'`). Two routes that are equally specific and
 * can match the same URL would leave the winner to chance: start-up stops and names both.
 */

/** A route, for the check: `where` says where it comes from (`PostController.show, routes/api.ts`). */
export interface RouteForConflicts {
  readonly method: string
  readonly path: string
  readonly where: string
}

type SegmentKind = 'fixed' | 'mixed' | 'parameter' | 'wildcard'

interface Segment {
  readonly kind: SegmentKind
  /** For fixed and mixed segments: the text, lower case (Express matches any case). */
  readonly text: string
}

/** How specific each kind is: lower wins. */
const rank: Record<SegmentKind, number> = { fixed: 0, mixed: 1, parameter: 2, wildcard: 3 }

/**
 * The pairs of routes that are equally specific and match the same URLs, one line each:
 * `GET /posts/:post (PostController.show, routes/api.ts) and GET /posts/:slug (…)`.
 */
export function routeConflicts(routes: readonly RouteForConflicts[]): string[] {
  const shapes = routes.map((route) => ({ route, variants: variants(route.path).map(segments) }))
  const conflicts: string[] = []
  for (const [index, left] of shapes.entries()) {
    for (const right of shapes.slice(index + 1)) {
      if (left.route.method !== right.route.method) continue
      if (left.route.path === right.route.path && left.route.where === right.route.where) continue
      const clash = left.variants.some((a) => right.variants.some((b) => sameShape(a, b)))
      if (clash) conflicts.push(`${describe(left.route)} and ${describe(right.route)}`)
    }
  }
  return conflicts
}

/** Throws when two routes are equally specific and match the same URLs. */
export function checkRouteConflicts(routes: readonly RouteForConflicts[]) {
  const conflicts = routeConflicts(routes)
  if (conflicts.length === 0) return
  throw new Error(
    [
      conflicts.length === 1
        ? 'Two routes match the same URLs and are equally specific, so neither would win:'
        : `${conflicts.length} pairs of routes match the same URLs and are equally specific, so neither would win:`,
      ...conflicts.map((conflict) => `  - ${conflict}`),
      'Change one of the paths (a fixed part like /orders/by-slug/:slug), or remove one.',
    ].join('\n'),
  )
}

/**
 * Compares two paths by specificity: below 0 when `a` wins. Used by `marg route:list`, so the
 * list shows the winner of two overlapping routes first.
 */
export function compareRoutePaths(a: string, b: string) {
  const left = segments(a)
  const right = segments(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index]
    const y = right[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (rank[x.kind] !== rank[y.kind]) return rank[x.kind] - rank[y.kind]
    if (x.text !== y.text) return x.text < y.text ? -1 : 1
  }
  return 0
}

function describe(route: RouteForConflicts) {
  return `${route.method} ${route.path} (${route.where})`
}

/** Same length, the same kind at each place, and the same fixed text: the same URLs, equally. */
function sameShape(a: readonly Segment[], b: readonly Segment[]) {
  if (a.length !== b.length) return false
  return a.every((segment, index) => {
    const other = b[index] as Segment
    if (segment.kind !== other.kind) return false
    return (
      segment.kind === 'parameter' || segment.kind === 'wildcard' || segment.text === other.text
    )
  })
}

/** The segments of a path, by kind. */
function segments(path: string): Segment[] {
  return path
    .split('/')
    .filter((part) => part !== '')
    .map((part) => {
      if (/^\*[A-Za-z_$][\w$]*$/.test(part) || part === '*') return { kind: 'wildcard', text: '' }
      if (/^:[A-Za-z_$][\w$]*$/.test(part)) return { kind: 'parameter', text: '' }
      if (/[:*]/.test(part)) {
        // Text and a parameter (`v:version`): its text, with the parameter names left out.
        return { kind: 'mixed', text: part.toLowerCase().replace(/[:*][A-Za-z_$][\w$]*/g, ':') }
      }
      return { kind: 'fixed', text: part.toLowerCase() }
    })
}

/** A path with optional parts (`/files{/:folder}`) as each path it stands for. */
function variants(path: string): string[] {
  const group = /\{([^{}]*)\}/.exec(path)
  if (group === null) return [path]
  const before = path.slice(0, group.index)
  const after = path.slice(group.index + group[0].length)
  return [...variants(before + after), ...variants(before + (group[1] ?? '') + after)]
}
