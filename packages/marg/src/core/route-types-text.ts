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

/** A model a route parameter binds (`show(post: Post)` on `/posts/:post`), for the types. */
export interface RouteModelType {
  /** The route parameter: `post`. */
  readonly parameter: string
  /** The import, from `routes/types.ts`: `'../src/models/Post.js'`. */
  readonly from: string
  /** The export name (`'default'` for a default export). */
  readonly exportName: string
  /** The class name: `Post`. */
  readonly className: string
}

/** A named route, with the models its parameters bind (in path order). */
export type NamedRouteType = NamedRoute & { readonly models?: readonly RouteModelType[] }

/**
 * The text of `routes/types.ts`, in Biome's format: one line per name (sorted), with the models
 * its parameters bind; then every route parameter that binds a model (`RouteModels`), for
 * `this.route('post')` and `.bindBy()`.
 */
export function renderRouteTypes(
  routes: readonly NamedRouteType[],
  models: readonly RouteModelType[] = [],
): string {
  const names = importNames([...routes.flatMap((route) => route.models ?? []), ...models])
  const typeName = (model: RouteModelType) => names.get(importKey(model)) as string
  if (routes.length === 0 && models.length === 0) {
    return [
      ...header,
      "// No named routes yet. Name one with .name('posts.index'), or use Route.resource().",
      '',
      'export {}',
      '',
    ].join('\n')
  }
  const sorted = [...routes].sort((a, b) => compare(a.name, b.name))
  const routeLines = sorted.flatMap((route) => {
    const bound = route.models ?? []
    const members = [
      `path: ${quote(route.path)}`,
      `parameters: ${union(route.parameters)}`,
      ...(route.optional.length > 0 ? [`optional: ${union(route.optional)}`] : []),
      ...(bound.length > 0
        ? [
            `models: { ${bound.map((model) => `${model.parameter}: ${typeName(model)}`).join('; ')} }`,
          ]
        : []),
    ]
    const line = `    ${propertyKey(route.name)}: { ${members.join('; ')} }`
    if (line.length <= 100) return [line]
    return [
      `    ${propertyKey(route.name)}: {`,
      ...members.map((member) => `      ${member}`),
      '    }',
    ]
  })
  const byParameter = new Map<string, Set<string>>()
  for (const model of models) {
    const types = byParameter.get(model.parameter) ?? new Set<string>()
    types.add(typeName(model))
    byParameter.set(model.parameter, types)
  }
  const modelLines = [...byParameter]
    .sort(([a], [b]) => compare(a, b))
    .map(
      ([parameter, types]) =>
        `    ${propertyKey(parameter)}: ${[...types].sort(compare).join(' | ')}`,
    )
  const imports = importLines(names)
  return [
    ...header,
    ...(imports.length > 0 ? [...imports, ''] : []),
    "declare module 'marg/http' {",
    ...(routeLines.length > 0 ? ['  interface RouteNames {', ...routeLines, '  }'] : []),
    ...(routeLines.length > 0 && modelLines.length > 0 ? [''] : []),
    ...(modelLines.length > 0 ? ['  interface RouteModels {', ...modelLines, '  }'] : []),
    '}',
    // A file with imports is a module already.
    ...(imports.length > 0 ? [] : ['', 'export {}']),
    '',
  ].join('\n')
}

function importKey(model: Pick<RouteModelType, 'from' | 'exportName'>) {
  return `${model.from}#${model.exportName}`
}

/** A local name per imported model: its class name, or `Post2` when two models share one. */
function importNames(models: readonly RouteModelType[]) {
  const names = new Map<string, string>()
  const taken = new Set<string>()
  const unique = [...new Map(models.map((model) => [importKey(model), model])).values()].sort(
    (a, b) => compare(importKey(a), importKey(b)),
  )
  for (const model of unique) {
    let name = model.className
    for (let index = 2; taken.has(name); index++) name = `${model.className}${index}`
    taken.add(name)
    names.set(importKey(model), name)
  }
  return names
}

/** `import type { Post } from '../src/models/Post.js'`, one per file, sorted like Biome. */
function importLines(names: ReadonlyMap<string, string>) {
  const byFile = new Map<string, { default?: string; named: string[] }>()
  for (const [key, local] of names) {
    const [from = '', exportName = ''] = key.split('#')
    const entry = byFile.get(from) ?? { named: [] }
    if (exportName === 'default') entry.default = local
    else entry.named.push(exportName === local ? local : `${exportName} as ${local}`)
    byFile.set(from, entry)
  }
  return [...byFile]
    .sort(([a], [b]) => compare(a, b))
    .map(([from, entry]) => {
      const named = entry.named.length > 0 ? `{ ${entry.named.sort(compare).join(', ')} }` : ''
      const what = [entry.default, named].filter(Boolean).join(', ')
      return `import type ${what} from ${quote(from)}`
    })
}

function propertyKey(name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name)
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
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
