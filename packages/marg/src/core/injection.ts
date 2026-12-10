import 'reflect-metadata'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Type } from '@nestjs/common'
import { PARAMTYPES_METADATA } from '@nestjs/common/constants.js'
import type { NestModuleImport } from './app.js'
import type { AppCode } from './discovery.js'
import {
  type ClassRecord,
  type InjectionList,
  loadInjectionList,
  type ParameterRecord,
} from './injection-list.js'
import { readNestModules } from './nest-modules.js'

/** Any class. */
type AnyClass = Type

/** The app cannot start: some constructor parameters cannot be injected. Lists every problem. */
export class InjectionError extends Error {
  override readonly name = 'InjectionError'

  constructor(readonly problems: readonly string[]) {
    const count =
      problems.length === 1
        ? 'a constructor parameter'
        : `${problems.length} constructor parameters`
    super(
      [
        `The app cannot start: Marg cannot inject ${count}.`,
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n'),
    )
  }
}

/** Classes whose `design:paramtypes` Marg wrote (not TypeScript), so a second start redoes them. */
const writtenByMarg = new WeakSet<AnyClass>()

/**
 * Lets Nest inject into plain classes (no `@Injectable()`), like Laravel's container:
 *
 * 1. Writes each class's constructor types (`design:paramtypes`, which Nest reads), from the
 *    TypeScript source in development and tests, or from the list `marg build` saved.
 * 2. Finds the app classes the controllers need (and what those need, and so on). These are
 *    returned, to be registered as providers in the generated app module, unless a Nest module
 *    from `createApp({ imports })` already exports them.
 *
 * Stops with an `InjectionError` that lists every parameter that cannot be injected.
 */
export async function prepareInjection(
  code: AppCode,
  imports: readonly NestModuleImport[],
  controllers: readonly AnyClass[],
): Promise<AnyClass[]> {
  const classes = new AppClasses(code, await loadInjectionList(code))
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
  // Classes in the app's own Nest modules may be plain classes too. Their needs stay the module's.
  for (const created of modules.classes) {
    if (await classes.isAppClass(created)) await visit(created, false)
  }

  if (problems.length > 0) throw new InjectionError([...new Set(problems)])
  return [...providers]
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

  /** Imports an app file (the compiled `.js`, or the `.ts` source in tests) and gets one export. */
  private async loadFromFile(file: string, exportName: string) {
    const path = join(this.code.directory, file.replace(/\.(m|c)?tsx?$/, this.code.extension))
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
