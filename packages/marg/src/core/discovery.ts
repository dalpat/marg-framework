import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Authenticatable } from '../auth/authenticatable.js'
import { Controller } from '../http/controller.js'
import {
  type ControllerClass,
  collectRoutes,
  joinPaths,
  type RouteDefinition,
} from '../http/route.js'
import { Model } from '../orm/model.js'
import { apiPrefix } from './frontend.js'
import { loadAppClass, loadPackageClass } from './injection.js'
import type { InjectionList, PolicyLinkRecord } from './injection-list.js'
import { hasNestControllerDecorator } from './nest-routes.js'

/** Where the app's code is, and which file extension it uses (`.js` when compiled). */
export interface AppCode {
  /** The folder that holds `bootstrap/`, `routes/` and `src/`. */
  readonly directory: string
  /** `.js` for compiled code, `.ts` when a TypeScript runner (like Vitest) loads the source. */
  readonly extension: string
}

/** Route files and the path prefix of their routes. */
const routeFiles = [
  { name: 'api', prefix: apiPrefix },
  { name: 'web', prefix: '/' },
] as const

/** Routes per route file. A module runs only once per process, so its routes are kept here. */
const routesByFile = new Map<string, RouteDefinition[]>()

/** Loads `routes/api` (paths start with `/api`) and `routes/web` (no prefix), if they exist. */
export async function loadRoutes(code: AppCode) {
  const routes: RouteDefinition[] = []
  for (const { name, prefix } of routeFiles) {
    const file = join(code.directory, 'routes', `${name}${code.extension}`)
    if (!existsSync(file)) continue

    let fileRoutes = routesByFile.get(file)
    if (fileRoutes === undefined) {
      fileRoutes = await collectRoutes(() => import(pathToFileURL(file).href))
      routesByFile.set(file, fileRoutes)
    }
    routes.push(
      ...fileRoutes.map((route) => ({ ...route, path: joinPaths(prefix, route.path), file: name })),
    )
  }
  return routes
}

/**
 * Finds the controller classes in `src/http/controllers`: classes that extend Marg's `Controller`
 * and classes with Nest's `@Controller()` decorator. This scan runs in development.
 */
export async function findControllers(code: AppCode) {
  const folder = join(code.directory, 'src', 'http', 'controllers')
  if (!existsSync(folder)) return []

  const files = (await readdir(folder, { recursive: true }))
    .filter((file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`))
    .sort()

  const controllers: ControllerClass[] = []
  for (const file of files) {
    const exports: Record<string, unknown> = await import(pathToFileURL(join(folder, file)).href)
    for (const value of Object.values(exports)) {
      if (isControllerClass(value)) controllers.push(value)
    }
  }
  return controllers
}

function isControllerClass(value: unknown): value is ControllerClass {
  if (typeof value !== 'function' || !/^class[\s{]/.test(Function.prototype.toString.call(value))) {
    return false
  }
  const candidate = value as ControllerClass
  return candidate.prototype instanceof Controller || hasNestControllerDecorator(candidate)
}

/** A class (not a plain function). */
type AnyClass = abstract new (...args: never[]) => object

/** What Marg found about policies at start-up. */
export interface FoundPolicies {
  /** Every policy: those models name, and the classes in `src/policies`. */
  readonly policies: readonly AnyClass[]
  /** Model class -> its policy class, from `class Post extends Model<'posts', PostPolicy>`. */
  readonly links: ReadonlyMap<AnyClass, AnyClass>
  /** Classes in `src/policies` that no model names, for a warning. */
  readonly unlinked: readonly { readonly file: string; readonly name: string }[]
}

/** The app cannot start: a model names a policy Marg cannot use. */
export class PolicyLinkError extends Error {
  override readonly name = 'PolicyLinkError'

  constructor(readonly problems: readonly string[]) {
    super(
      [
        problems.length === 1
          ? 'The app cannot start: Marg cannot link a model to its policy.'
          : `The app cannot start: Marg cannot link ${problems.length} models to their policies.`,
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n'),
    )
  }
}

/**
 * Finds the policies: the one each model names in its `extends` line (read from the source, or
 * from the list `marg build` saved), and the classes in `src/policies`. This runs at every start
 * (it only imports the app's own files).
 */
export async function findPolicies(code: AppCode, list: InjectionList): Promise<FoundPolicies> {
  const links = new Map<AnyClass, AnyClass>()
  const problems: string[] = []
  for (const record of list.policies) {
    const model = await loadAppClass(code, record.file, record.exportName)
    if (model.problem !== undefined) {
      problems.push(`${record.file}: ${model.problem}`)
      continue
    }
    if (!isModelClass(model.value)) continue // another class with two type arguments
    const policy = await loadPolicy(code, record.policy)
    if (typeof policy === 'string') {
      problems.push(`${record.file}: ${record.className}: ${policy}`)
      continue
    }
    links.set(model.value, policy)
  }
  if (problems.length > 0) throw new PolicyLinkError(problems)

  const policies = new Set(links.values())
  const unlinked: { file: string; name: string }[] = []
  for (const { file, value } of await exportedClasses(code, ['src', 'policies'])) {
    if (policies.has(value)) continue
    policies.add(value)
    unlinked.push({ file, name: value.name })
  }
  return { policies: [...policies], links, unlinked }
}

/** The policy class a model names, or why Marg can't use it. */
async function loadPolicy(
  code: AppCode,
  policy: PolicyLinkRecord['policy'],
): Promise<AnyClass | string> {
  if ('problem' in policy) return policy.problem
  if ('package' in policy) {
    const value = await loadPackageClass(code, policy.package, policy.exportName)
    return isClass(value)
      ? value
      : `Marg can't load the class \`${policy.exportName}\` from '${policy.package}'.`
  }
  const loaded = await loadAppClass(code, policy.file, policy.exportName)
  if (loaded.problem !== undefined) return loaded.problem
  return isClass(loaded.value)
    ? loaded.value
    : `\`${policy.exportName}\` in ${policy.file} is not a class, but a policy must be a class.`
}

function isModelClass(value: unknown): value is AnyClass {
  return isClass(value) && value.prototype instanceof (Model as unknown as AnyClass)
}

/**
 * Finds the user model: the class in `src/models` that extends `Authenticatable` (the starter's
 * `User`). Gives `undefined` when there is none; more than one is an error, unless the app says
 * which (`createApp({ auth: { model: User } })`).
 */
export async function findUserModel(code: AppCode): Promise<AnyClass | undefined> {
  const found = new Map<AnyClass, string>()
  for (const { file, value } of await exportedClasses(code, ['src', 'models'])) {
    if (value.prototype instanceof (Authenticatable as unknown as AnyClass)) found.set(value, file)
  }
  if (found.size > 1) {
    const names = [...found].map(([model, file]) => `${model.name} (${file})`).join(', ')
    throw new Error(
      `Marg found more than one user model: ${names}. Say which one logs in, in bootstrap/app.ts: ` +
        'createApp({ auth: { model: User } })',
    )
  }
  return [...found.keys()][0]
}

/** The exported classes of the files in a folder of the app (and its subfolders). */
async function exportedClasses(code: AppCode, folderParts: readonly string[]) {
  const folder = join(code.directory, ...folderParts)
  if (!existsSync(folder)) return []
  const files = (await readdir(folder, { recursive: true }))
    .filter((file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`))
    .sort()
  const classes: { file: string; value: AnyClass }[] = []
  for (const file of files) {
    const exports: Record<string, unknown> = await import(pathToFileURL(join(folder, file)).href)
    const shown = [...folderParts, file.replace(/\.js$/, '.ts')].join('/')
    for (const value of new Set(Object.values(exports))) {
      if (isClass(value)) classes.push({ file: shown, value })
    }
  }
  return classes
}

function isClass(value: unknown): value is AnyClass {
  return typeof value === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(value))
}
