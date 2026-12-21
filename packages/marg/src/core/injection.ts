import 'reflect-metadata'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Type } from '@nestjs/common'
import { PARAMTYPES_METADATA } from '@nestjs/common/constants.js'
import type { RouteDefinition } from '../http/route.js'
import type { NestModuleImport } from './app.js'
import { checkControllerParameters } from './controller-parameters.js'
import type { AppCode } from './discovery.js'
import {
  type ClassRecord,
  type InjectionList,
  loadInjectionList,
  type MethodRecord,
  type NeededType,
  type ParameterRecord,
} from './injection-list.js'
import { readNestModules } from './nest-modules.js'
import { isMargWrapper } from './nest-routes.js'

/** Any class. */
type AnyClass = Type

/**
 * The app cannot start: some constructor parameters cannot be injected, or nothing fills some
 * parameters of controller methods. Lists every problem.
 */
export class InjectionError extends Error {
  override readonly name = 'InjectionError'
  readonly problems: readonly string[]

  constructor(constructorProblems: readonly string[], methodProblems: readonly string[] = []) {
    const problems = [...constructorProblems, ...methodProblems]
    const count = (one: string) =>
      problems.length === 1 ? `a ${one}` : `${problems.length} ${one}s`
    const what =
      methodProblems.length === 0
        ? `inject ${count('constructor parameter')}`
        : constructorProblems.length === 0
          ? `fill ${count('controller method parameter')}`
          : `fill ${count('parameter')}`
    super(
      [
        `The app cannot start: Marg cannot ${what}.`,
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n'),
    )
    this.problems = problems
  }
}

/** Classes whose `design:paramtypes` Marg wrote (not TypeScript), so a second start redoes them. */
const writtenByMarg = new WeakSet<AnyClass>()

/** One method parameter, as the source (or `marg build`'s list) describes it. */
export interface MethodParameter {
  readonly name: string
  /** It may be missing: `user?: User`, `user: User | null`, `user = null`. */
  readonly optional: boolean
  /** The app class it is typed with (`request: StorePostRequest`), if any. */
  readonly type: AnyClass | undefined
  /** Where that class is: its source file (relative to the source folder) and export name. */
  readonly typeSource?: { readonly file: string; readonly exportName: string }
  /** Its type, when only a request class could fill it (see `NeededType`). */
  readonly needs: NeededType | undefined
  /** `src/http/controllers/PostController.ts: PostController.store`, for messages. */
  readonly where: string
}

/** What `prepareInjection` found. */
export interface PreparedInjection {
  /** The classes to register as providers in the generated app module. */
  readonly providers: readonly AnyClass[]
  /** What the app should know, but may start with. */
  readonly warnings: readonly string[]
  /** A method's parameters (from the class, or the parent class that has the method). */
  methodParameters(
    target: AnyClass,
    method: string,
  ): Promise<readonly MethodParameter[] | undefined>
}

/**
 * Lets Nest inject into plain classes (no `@Injectable()`), like Laravel's container:
 *
 * 1. Writes each class's constructor types (`design:paramtypes`, which Nest reads), from the
 *    TypeScript source in development and tests, or from the list `marg build` saved.
 * 2. Finds the app classes the controllers and policies need (and what those need, and so on).
 *    These (and the policies) are returned, to be registered as providers in the generated app
 *    module, unless a Nest module from `createApp({ imports })` already exports them.
 *
 * Stops with an `InjectionError` that lists every parameter that cannot be injected, and every
 * parameter of a controller method in `routes` that nothing fills.
 */
export async function prepareInjection(
  code: AppCode,
  imports: readonly NestModuleImport[],
  controllers: readonly AnyClass[],
  policies: readonly AnyClass[] = [],
  list?: InjectionList,
  routes: readonly RouteDefinition[] = [],
): Promise<PreparedInjection> {
  const classes = new AppClasses(code, list ?? (await loadInjectionList(code)))
  const modules = await readNestModules(imports)
  const problems: string[] = []
  const providers = new Set<AnyClass>()
  const done = new Set<AnyClass>()

  const visit = async (target: AnyClass, registerNeeds: boolean) => {
    if (done.has(target)) return
    done.add(target)
    const { needs, problems: found } = await classes.writeParameterTypes(target)
    problems.push(...found)
    if (!registerNeeds) return

    for (const { name, needed, where } of needs) {
      if (modules.visible.has(needed)) continue // an imported Nest module gives it
      const module = modules.providedBy.get(needed)
      if (module !== undefined) {
        problems.push(
          `${where}, parameter '${name}': ${needed.name} is provided by ${module}, which does not ` +
            `export it. Add ${needed.name} to \`exports\` in ${module}.`,
        )
        continue
      }
      providers.add(needed)
      await visit(needed, true)
    }
  }

  for (const controller of controllers) await visit(controller, true)
  for (const policy of policies) {
    if (!modules.visible.has(policy)) providers.add(policy)
    await visit(policy, true)
  }
  // Classes in the app's own Nest modules may be plain classes too. Their needs stay the module's.
  for (const created of modules.classes) {
    if (await classes.isAppClass(created)) await visit(created, false)
  }

  const methodParameters = (target: AnyClass, method: string) =>
    classes.methodParameters(target, method)
  const controllerMethods = await checkControllerParameters(routes, {
    methodParameters,
    loadPackageClass: (specifier, exportName) => loadPackageClass(code, specifier, exportName),
  })
  if (problems.length > 0 || controllerMethods.problems.length > 0) {
    throw new InjectionError([...new Set(problems)], controllerMethods.problems)
  }
  return { providers: [...providers], warnings: controllerMethods.warnings, methodParameters }
}

/**
 * Reads the parameters of methods (from the source, or the list `marg build` saved) without
 * preparing anything: for `marg route:types`. @internal
 */
export async function readMethodParameters(code: AppCode, list?: InjectionList) {
  const classes = new AppClasses(code, list ?? (await loadInjectionList(code)))
  return (target: AnyClass, method: string) => classes.methodParameters(target, method)
}

interface Need {
  /** The parameter name. */
  readonly name: string
  /** The app class it needs. */
  readonly needed: AnyClass
  /** `src/http/controllers/PostController.ts: PostController`, for messages. */
  readonly where: string
}

/** The app's classes, as the list describes them, loaded from the code that runs. */
class AppClasses {
  /** Class name -> the classes in the list with that name. */
  private readonly byName = new Map<string, ClassRecord[]>()
  /** Class name -> the method records of classes with that name. */
  private readonly methodsByName = new Map<string, MethodRecord[]>()
  /** Classes the list names as needed (app classes, also those without a constructor). */
  private readonly appClasses = new Set<unknown>()

  constructor(
    private readonly code: AppCode,
    list: InjectionList,
  ) {
    for (const record of list.classes) {
      const sameName = this.byName.get(record.className) ?? []
      sameName.push(record)
      this.byName.set(record.className, sameName)
    }
    for (const record of list.methods) {
      const sameName = this.methodsByName.get(record.className) ?? []
      sameName.push(record)
      this.methodsByName.set(record.className, sameName)
    }
  }

  /** A method's parameters, from the first class (going up to parents) that declares it. */
  async methodParameters(target: AnyClass, method: string): Promise<MethodParameter[] | undefined> {
    for (
      let current: unknown = target;
      typeof current === 'function' && current !== Function.prototype;
      current = Object.getPrototypeOf(current)
    ) {
      const prototype = (current as AnyClass).prototype as Record<string, unknown> | undefined
      if (prototype === undefined || !Object.hasOwn(prototype, method)) continue
      // Marg's wrapper for an inherited routed method: the parameters are the parent's.
      if (isMargWrapper(prototype[method])) continue
      for (const record of this.methodsByName.get((current as AnyClass).name) ?? []) {
        if (record.method !== method) continue
        const loaded = await this.loadFromFile(record.file, record.exportName)
        if (loaded.value !== current) continue
        const parameters: MethodParameter[] = []
        for (const parameter of record.parameters) {
          const type =
            parameter.type === undefined
              ? undefined
              : (await this.loadFromFile(parameter.type.file, parameter.type.exportName)).value
          parameters.push({
            name: parameter.name,
            optional: parameter.optional === true,
            type: typeof type === 'function' ? (type as AnyClass) : undefined,
            ...(typeof type === 'function' && parameter.type !== undefined
              ? { typeSource: parameter.type }
              : {}),
            needs: parameter.needs,
            where: `${record.file}: ${record.className}.${method}`,
          })
        }
        return parameters
      }
      return undefined
    }
    return undefined
  }

  /**
   * Writes the constructor types of `target` (or of the parent class whose constructor it uses).
   * Returns the app classes it needs, and the problems found.
   */
  async writeParameterTypes(target: AnyClass): Promise<{ needs: Need[]; problems: string[] }> {
    const record = await this.recordOf(target)
    const own: unknown[] | undefined = writtenByMarg.has(target)
      ? undefined
      : Reflect.getOwnMetadata(PARAMTYPES_METADATA, target)

    if (record === undefined) {
      if (own !== undefined) return { needs: [], problems: [] } // decorated: TypeScript wrote them
      const parent: unknown = Object.getPrototypeOf(target)
      if (typeof parent === 'function' && parent !== Function.prototype) {
        return this.writeParameterTypes(parent as AnyClass) // uses its parent's constructor
      }
      return {
        needs: [],
        problems:
          target.length > 0
            ? [
                `${target.name}: Marg cannot read its constructor. Export the class from a file in src/.`,
              ]
            : [],
      }
    }

    const where = `${record.file}: ${record.className}`
    const types: unknown[] = []
    const needs: Need[] = []
    const problems: string[] = []
    for (const parameter of record.parameters) {
      const { value, problem } = await this.load(parameter)
      types.push(value)
      if (problem !== undefined)
        problems.push(`${where}, parameter '${parameter.name}': ${problem}`)
      if ('file' in parameter && typeof value === 'function') {
        this.appClasses.add(value)
        needs.push({ name: parameter.name, needed: value as AnyClass, where })
      }
    }

    if (own !== undefined) {
      // A decorated class (like `@Injectable()`) keeps the types TypeScript wrote. Marg only fills
      // in `Object`, which TypeScript writes for a class that is imported with `import type`.
      const filled = own.map((type, index) =>
        (type === Object || type === undefined) && typeof types[index] === 'function'
          ? types[index]
          : type,
      )
      Reflect.defineMetadata(PARAMTYPES_METADATA, filled, target)
      return { needs: needs.filter(({ needed }) => filled.includes(needed)), problems: [] }
    }
    if (problems.length > 0) return { needs: [], problems }
    Reflect.defineMetadata(PARAMTYPES_METADATA, types, target)
    writtenByMarg.add(target)
    return { needs, problems: [] }
  }

  /** True when the class comes from the app's own code (not from a package). */
  async isAppClass(target: AnyClass) {
    return this.appClasses.has(target) || (await this.recordOf(target)) !== undefined
  }

  /** The list's record for a class: found by name, then checked by loading the file. */
  private async recordOf(target: AnyClass) {
    for (const record of this.byName.get(target.name) ?? []) {
      const loaded = await this.loadFromFile(record.file, record.exportName)
      if (loaded.value === target) return record
    }
    return undefined
  }

  /** The class a parameter needs, or why it cannot be injected. */
  private async load(parameter: ParameterRecord): Promise<{ value?: unknown; problem?: string }> {
    if ('problem' in parameter) return { problem: parameter.problem }
    if ('file' in parameter) return this.loadFromFile(parameter.file, parameter.exportName)

    const exports = await importPackage(this.code, parameter.package)
    const value = exports?.[parameter.exportName]
    if (typeof value === 'function') return { value }
    return {
      problem:
        exports === undefined
          ? `Marg can't load the package '${parameter.package}'. Is it installed?`
          : `\`${parameter.exportName}\` from '${parameter.package}' is not a class (an interface or a type?). ` +
            'Only classes can be injected; use @Inject(token) for interfaces.',
    }
  }

  private loadFromFile(file: string, exportName: string) {
    return loadAppClass(this.code, file, exportName)
  }
}

/**
 * Imports an app file the list names (the compiled `.js`, or the `.ts` source in tests) and gets
 * one exported class, or why it can't. @internal
 */
export async function loadAppClass(
  code: AppCode,
  file: string,
  exportName: string,
): Promise<{ value?: unknown; problem?: string }> {
  const path = join(code.directory, file.replace(/\.(m|c)?tsx?$/, code.extension))
  let exports: Record<string, unknown>
  try {
    exports = await import(pathToFileURL(path).href)
  } catch (error) {
    if ((error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw error
    return { problem: `${file} is missing from the compiled code. Run \`marg build\` again.` }
  }
  const value = exports[exportName]
  return typeof value === 'function'
    ? { value }
    : {
        problem: `${file} does not export the class \`${exportName}\`. Run \`marg build\` again.`,
      }
}

/** Imports a class from a package the way the app sees it, or `undefined`. @internal */
export async function loadPackageClass(code: AppCode, specifier: string, exportName: string) {
  const value = (await importPackage(code, specifier))?.[exportName]
  return typeof value === 'function' ? value : undefined
}

/** Imports a package the way the app sees it (from the app's folder when Marg can't see it). */
async function importPackage(code: AppCode, specifier: string) {
  try {
    return (await import(specifier)) as Record<string, unknown>
  } catch {
    try {
      const require = createRequire(join(code.directory, 'package.json'))
      return (await import(pathToFileURL(require.resolve(specifier)).href)) as Record<
        string,
        unknown
      >
    } catch {
      return undefined
    }
  }
}
