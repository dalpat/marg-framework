import type { Type } from '@nestjs/common'
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants.js'
import type { NestModuleImport } from './app.js'

/** What the app's own Nest modules (`createApp({ imports })`) give, as Marg needs to know it. */
export interface NestModules {
  /** Tokens the generated app module can inject: exported by an imported module, or by a global module. */
  readonly visible: ReadonlySet<unknown>
  /** Token -> the name of a module that provides it (exported or not). */
  readonly providedBy: ReadonlyMap<unknown, string>
  /** Classes Nest creates inside those modules (class providers and controllers). */
  readonly classes: ReadonlySet<Type>
  /** The controllers of those modules (for `marg route:list`). */
  readonly controllers: ReadonlySet<Type>
}

interface ModuleInfo {
  readonly name: string
  readonly imports: readonly unknown[]
  readonly providers: readonly unknown[]
  readonly controllers: readonly unknown[]
  readonly exports: readonly unknown[]
  readonly global: boolean
}

/**
 * Reads the modules the app imports (and the modules they import), the way Nest will: module
 * classes, dynamic modules (`X.forRoot()`), promises of them and `forwardRef()`.
 */
export async function readNestModules(imports: readonly NestModuleImport[]): Promise<NestModules> {
  const modules = new Map<unknown, ModuleInfo>()

  const read = async (item: unknown): Promise<ModuleInfo | undefined> => {
    const value = await unwrap(item)
    if (modules.has(value)) return modules.get(value)
    const info = describeModule(value)
    if (info === undefined) return undefined
    modules.set(value, info)
    for (const imported of info.imports) await read(imported)
    return info
  }

  /** The tokens a module exports, including the exports of modules it re-exports. */
  const exportsOf = async (info: ModuleInfo, seen = new Set<ModuleInfo>()) => {
    const tokens = new Set<unknown>()
    if (seen.has(info)) return tokens
    seen.add(info)
    for (const item of info.exports) {
      const value = await unwrap(item)
      const reexported = await findImportedModule(info, value)
      if (reexported !== undefined) {
        for (const token of await exportsOf(reexported, seen)) tokens.add(token)
      } else {
        tokens.add(tokenOf(value))
      }
    }
    return tokens
  }

  /** `exports: [OtherModule]` re-exports a module that this module imports. */
  const findImportedModule = async (info: ModuleInfo, value: unknown) => {
    for (const imported of info.imports) {
      const module = await unwrap(imported)
      const moduleClass = isDynamicModule(module) ? module.module : module
      if (value === module || value === moduleClass) return modules.get(module)
    }
    return undefined
  }

  const direct: ModuleInfo[] = []
  for (const item of imports) {
    const info = await read(item)
    if (info !== undefined) direct.push(info)
  }

  const visible = new Set<unknown>()
  for (const info of [...direct, ...[...modules.values()].filter((module) => module.global)]) {
    for (const token of await exportsOf(info)) visible.add(token)
  }

  const providedBy = new Map<unknown, string>()
  const classes = new Set<Type>()
  const controllers = new Set<Type>()
  for (const info of modules.values()) {
    for (const provider of info.providers) {
      const value = await unwrap(provider)
      if (!providedBy.has(tokenOf(value))) providedBy.set(tokenOf(value), info.name)
      const created =
        typeof value === 'function' ? value : (value as { useClass?: unknown }).useClass
      if (typeof created === 'function') classes.add(created as Type)
    }
    for (const controller of info.controllers) {
      const value = await unwrap(controller)
      if (typeof value === 'function') {
        classes.add(value as Type)
        controllers.add(value as Type)
      }
    }
  }
  return { visible, providedBy, classes, controllers }
}

interface DynamicModuleLike {
  readonly module: unknown
  readonly imports?: readonly unknown[]
  readonly providers?: readonly unknown[]
  readonly controllers?: readonly unknown[]
  readonly exports?: readonly unknown[]
  readonly global?: boolean
}

function describeModule(value: unknown): ModuleInfo | undefined {
  const dynamic = isDynamicModule(value) ? value : undefined
  const moduleClass = dynamic ? dynamic.module : value
  if (typeof moduleClass !== 'function') return undefined
  const metadata = (key: string): unknown[] => Reflect.getMetadata(key, moduleClass) ?? []
  return {
    name: moduleClass.name,
    imports: [...metadata(MODULE_METADATA.IMPORTS), ...(dynamic?.imports ?? [])],
    providers: [...metadata(MODULE_METADATA.PROVIDERS), ...(dynamic?.providers ?? [])],
    controllers: [...metadata(MODULE_METADATA.CONTROLLERS), ...(dynamic?.controllers ?? [])],
    exports: [...metadata(MODULE_METADATA.EXPORTS), ...(dynamic?.exports ?? [])],
    global: dynamic?.global ?? Reflect.getMetadata(GLOBAL_MODULE_METADATA, moduleClass) === true,
  }
}

function isDynamicModule(value: unknown): value is DynamicModuleLike {
  return typeof value === 'object' && value !== null && 'module' in value
}

/** Waits for a promised module and opens `forwardRef(() => X)`. */
async function unwrap(item: unknown): Promise<unknown> {
  const value = await item
  if (typeof value === 'object' && value !== null && 'forwardRef' in value) {
    return (value as { forwardRef: () => unknown }).forwardRef()
  }
  return value
}

/** The injection token of a provider: the class itself, or `provide` of `{ provide, use… }`. */
function tokenOf(provider: unknown) {
  return typeof provider === 'object' && provider !== null && 'provide' in provider
    ? (provider as { provide: unknown }).provide
    : provider
}
