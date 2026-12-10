import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppCode } from './discovery.js'

/**
 * The constructor types of the app's classes, read from the TypeScript source. Marg uses it to
 * tell Nest what to inject into plain classes (no `@Injectable()` needed).
 *
 * `marg serve` and tests read the source each time the app starts. `marg build` saves this list
 * in the compiled output, so production starts without reading (or parsing) any source.
 */
export interface InjectionList {
  readonly version: typeof injectionListVersion
  /** Every exported class (in the app's source) whose constructor has parameters. */
  readonly classes: readonly ClassRecord[]
}

export const injectionListVersion = 1

export interface ClassRecord {
  /** The source file, relative to the source folder: `src/services/PostService.ts`. */
  readonly file: string
  /** The name in the class declaration (`'default'` for `export default class { … }`). */
  readonly className: string
  /** The name the file exports it under (`'default'` for a default export). */
  readonly exportName: string
  readonly parameters: readonly ParameterRecord[]
}

/** What one constructor parameter needs: a class in the app, a class from a package, or a problem. */
export type ParameterRecord =
  | { readonly name: string; readonly file: string; readonly exportName: string }
  | { readonly name: string; readonly package: string; readonly exportName: string }
  | { readonly name: string; readonly problem: string }

/** Where `marg build` saves the list, inside the compiled code (`dist/`). */
export function injectionListFile(codeDirectory: string) {
  return join(codeDirectory, 'bootstrap', 'cache', 'injection.json')
}

/**
 * The saved list when there is one (production, after `marg build`), else the list read from the
 * TypeScript source. The parser is only loaded in the second case.
 */
export async function loadInjectionList(code: AppCode): Promise<InjectionList> {
  const file = injectionListFile(code.directory)
  if (existsSync(file)) {
    const list: Partial<InjectionList> = JSON.parse(readFileSync(file, 'utf8'))
    if (list.version !== injectionListVersion || !Array.isArray(list.classes)) {
      throw new Error(`${file} was made by another Marg version. Run \`marg build\` again.`)
    }
    return list as InjectionList
  }
  const { readInjectionList } = await import('./read-source.js')
  return readInjectionList(code)
}
