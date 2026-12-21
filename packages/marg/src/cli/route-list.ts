import { renderTable, useColors } from '../console/console.js'
import type { RouteListEntry } from '../core/route-list.js'
import { prepareAppCode } from './app-commands.js'

export interface RouteListOptions {
  readonly appFolder: string
  /** `--path=posts`: only paths that contain this. */
  readonly path?: string
  /** `--method=get`: only this HTTP method (any case). */
  readonly method?: string
  /** `--json`: one JSON array, for scripts and agents. */
  readonly json?: boolean
  readonly log?: (line: string) => void
}

/**
 * `marg route:list`: every route (method, path, name, web or api, controller method, middleware),
 * sorted by path,
 * like Laravel's. Returns the exit code.
 */
export async function routeList(options: RouteListOptions): Promise<number> {
  const log = options.log ?? console.log
  const prepared = prepareAppCode(options.appFolder)
  if (prepared === undefined) {
    throw new Error('Run `marg route:list` inside a Marg app (a folder with bootstrap/app.ts).')
  }
  let routes: RouteListEntry[]
  try {
    const { listRoutes } = await import('../core/route-list.js')
    routes = await listRoutes(prepared.code)
  } finally {
    prepared.cleanup()
  }

  const path = options.path?.toLowerCase()
  const method = options.method?.toUpperCase()
  const shown = routes.filter(
    (route) =>
      (path === undefined || route.path.toLowerCase().includes(path)) &&
      (method === undefined || route.method.split('|').includes(method)),
  )

  if (options.json === true) {
    log(JSON.stringify(shown, null, 2))
    return 0
  }
  if (shown.length === 0) {
    log(routes.length === 0 ? 'The app has no routes.' : 'No routes match.')
    return 0
  }
  const bold = useColors(process.stdout)
  // The Name column, when a route has a name; Binds, when a route binds a model.
  const named = shown.some((route) => route.name !== undefined)
  const binds = shown.some(
    (route) => route.bindings !== undefined || route.scopedBindings === false,
  )
  log('')
  for (const line of renderTable(
    [
      'Method',
      'Path',
      ...(named ? ['Name'] : []),
      ...(binds ? ['Binds'] : []),
      'Kind',
      'Action',
      'Middleware',
    ],
    shown.map((route) => [
      route.method,
      route.path,
      ...(named ? [route.name ?? ''] : []),
      ...(binds ? [describeBindings(route)] : []),
      route.csrfExcept ? `${route.kind}, no CSRF` : route.kind,
      route.action,
      route.middleware.join(', '),
    ]),
    (text) => (bold ? `\u001b[1m${text}\u001b[22m` : text),
  )) {
    log(line)
  }
  log('')
  log(`  Showing ${shown.length} route${shown.length === 1 ? '' : 's'}`)
  log('')
  log('  web: cookies + CSRF. api: Bearer tokens, no CSRF (cookies + CSRF from your own frontend).')
  if (binds) {
    log('  Binds: route model binding, :post(slug) when not by id; not scoped: no nested check.')
  }
  if (shown.some((route) => route.csrfExcept)) {
    log('  no CSRF: the path is in csrf.except (bootstrap/app.ts).')
  }
  log('')
  return 0
}

/** `:post(slug), :comment`: the bound parameters, with the column when it is not `id`. */
function describeBindings(route: RouteListEntry) {
  const parts = (route.bindings ?? []).map(({ parameter, column }) =>
    column === 'id' ? `:${parameter}` : `:${parameter}(${column})`,
  )
  if (route.scopedBindings === false) parts.push('not scoped')
  return parts.join(', ')
}
