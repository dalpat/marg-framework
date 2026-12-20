/**
 * The text of `routes/types.ts` (no imports, so `marg new` can write it without loading Nest).
 */
import type { NamedRoute } from '../http/route-url.js'

/** Where `marg route:types` writes, relative to the app folder. */
export const routeTypesFile = 'routes/types.ts'

const header = [
  '// The named routes of the app, from routes/api.ts and routes/web.ts (`marg route:types`).',
  '// Generated: do not edit, and commit it. `marg serve` updates it when a route changes;',
  '// `marg route:types --check` fails when it is out of date.',
  '',
]

/** The text of `routes/types.ts`: one line per name (sorted), in Biome's format. */
export function renderRouteTypes(routes: readonly NamedRoute[]): string {
  if (routes.length === 0) {
    return [
      ...header,
      "// No named routes yet. Name one with .name('posts.index'), or use Route.resource().",
      '',
      'export {}',
      '',
    ].join('\n')
  }
  const sorted = [...routes].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const lines = sorted.flatMap((route) => {
    const members = [
      `path: ${quote(route.path)}`,
      `parameters: ${union(route.parameters)}`,
      ...(route.optional.length > 0 ? [`optional: ${union(route.optional)}`] : []),
    ]
    const key = /^[A-Za-z_$][\w$]*$/.test(route.name) ? route.name : quote(route.name)
    const line = `    ${key}: { ${members.join('; ')} }`
    if (line.length <= 100) return [line]
    return [`    ${key}: {`, ...members.map((member) => `      ${member}`), '    }']
  })
  return [
    ...header,
    "declare module 'marg/http' {",
    '  interface RouteNames {',
    ...lines,
    '  }',
    '}',
    '',
    'export {}',
    '',
  ].join('\n')
}

/**
 * What differs between `routes/types.ts` (its text) and the named routes, one line each:
 * `posts.show: missing from routes/types.ts`.
 */
export function routeTypesDifferences(text: string, routes: readonly NamedRoute[]): string[] {
  const written = new Map<string, string>()
  for (const match of text.matchAll(
    /^ {4}(?:'((?:[^'\\]|\\.)*)'|([A-Za-z_$][\w$]*)): \{\s*path: '((?:[^'\\]|\\.)*)'/gm,
  )) {
    written.set(unquote(match[1] ?? match[2] ?? ''), unquote(match[3] ?? ''))
  }
  const differences: string[] = []
  const names = new Set<string>()
  for (const route of routes) {
    names.add(route.name)
    const path = written.get(route.name)
    if (path === undefined) differences.push(`${route.name}: missing from ${routeTypesFile}`)
    else if (path !== route.path) {
      differences.push(
        `${route.name}: ${routeTypesFile} has ${path}, the routes give ${route.path}`,
      )
    }
  }
  for (const name of written.keys()) {
    if (!names.has(name)) differences.push(`${name}: in ${routeTypesFile}, but not in the routes`)
  }
  return differences.sort()
}

function quote(text: string) {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

function unquote(text: string) {
  return text.replace(/\\(.)/g, '$1')
}

function union(names: readonly string[]) {
  return names.length === 0 ? 'never' : names.map(quote).join(' | ')
}
