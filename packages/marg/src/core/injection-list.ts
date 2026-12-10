import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppCode } from './discovery.js'

/**
 * What Marg reads from the app's TypeScript source: the constructor types of its classes (to tell
 * Nest what to inject into plain classes, no `@Injectable()` needed), some method parameter types,
 * and the policy each model names in its `extends` line.
 *
 * `marg serve` and tests read the source each time the app starts. `marg build` saves this list
 * in the compiled output, so production starts without reading (or parsing) any source.
 */
export interface InjectionList {
  readonly version: typeof injectionListVersion
  /** Every exported class (in the app's source) whose constructor has parameters. */
  readonly classes: readonly ClassRecord[]
  /**
   * Methods of exported classes with a parameter Marg uses: one typed with an app class (a
   * controller method's request class), or one that may be missing (a policy's `user: User | null`).
   */
  readonly methods: readonly MethodRecord[]
  /**
   * Exported classes whose `extends` line has a second type argument: the policy of a model
   * (`class Post extends Model<'posts', PostPolicy>`). Types are gone at run time, so this is how
   * Marg links a model to its policy.
   */
  readonly policies: readonly PolicyLinkRecord[]
}

export const injectionListVersion = 3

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

export interface MethodRecord {
  /** The source file, relative to the source folder: `src/http/controllers/PostController.ts`. */
  readonly file: string
  readonly className: string
  readonly exportName: string
  /** The method name: `store`. */
  readonly method: string
  readonly parameters: readonly MethodParameterRecord[]
}

/** One method parameter: its name, whether it may be missing, and the app class it is typed with. */
export interface MethodParameterRecord {
  readonly name: string
  /** `user?: User`, `user: User | null`, `user: User | undefined` or `user = null`. */
  readonly optional?: true
  /** The app class of its type (for `request: StorePostRequest`): its file and export name. */
  readonly type?: { readonly file: string; readonly exportName: string }
}

/** A class whose `extends` line names a policy: `class Post extends Model<'posts', PostPolicy>`. */
export interface PolicyLinkRecord {
  /** The source file, relative to the source folder: `src/models/Post.ts`. */
  readonly file: string
  readonly className: string
  readonly exportName: string
  /** The policy: a class in the app, a class from a package, or why Marg can't use it. */
  readonly policy:
    | { readonly file: string; readonly exportName: string }
    | { readonly package: string; readonly exportName: string }
    | { readonly problem: string }
}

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
    if (
      list.version !== injectionListVersion ||
      !Array.isArray(list.classes) ||
      !Array.isArray(list.methods) ||
      !Array.isArray(list.policies)
    ) {
      throw new Error(`${file} was made by another Marg version. Run \`marg build\` again.`)
    }
    return list as InjectionList
  }
  const { readInjectionList } = await import('./read-source.js')
  return readInjectionList(code)
}
