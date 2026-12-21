/**
 * Reads constructor parameter types from the app's TypeScript source, so Nest can inject into
 * plain classes, and the policy each model names in its `extends` line. Only `marg serve`, tests
 * and `marg build` load this file (and the parser). Production starts from the list that
 * `marg build` saved.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  type Class,
  type ParamPattern,
  type Program,
  parseSync,
  type TSType,
  type TSTypeName,
} from 'oxc-parser'
import type { AppCode } from './discovery.js'
import {
  type ClassRecord,
  type InjectionList,
  injectionListFile,
  injectionListVersion,
  type MethodParameterRecord,
  type MethodRecord,
  type NeededType,
  type ParameterRecord,
  type PolicyLinkRecord,
} from './injection-list.js'

/** Reads the list from the app's source. `code` is the code that runs (`.ts` source, or `dist/`). */
export function readInjectionList(code: AppCode): InjectionList {
  return new SourceReader(findSource(code)).readList()
}

/** Reads the list from the source and saves it where production start-up looks for it. */
export function saveInjectionList(code: AppCode) {
  const list = readInjectionList(code)
  const file = injectionListFile(code.directory)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`)
  return file
}

/** The folder that holds the app's `src/` (the tsconfig `rootDir`): list paths are relative to it. */
export function sourceDirectory(code: AppCode) {
  return findSource(code).directory
}

interface Source {
  /** The folder that holds `src/` (the tsconfig `rootDir`). Paths in the list are relative to it. */
  readonly directory: string
  /** tsconfig `paths`, like `{ '@/*': ['./src/*'] }`, with targets made absolute. */
  readonly paths: readonly PathAlias[]
}

interface PathAlias {
  readonly pattern: string
  readonly targets: readonly string[]
}

/**
 * Where the TypeScript source is. Vitest runs the source itself (`.ts`); `marg serve` runs the
 * compiled code in `dist/`, whose source is the tsconfig `rootDir`.
 */
function findSource(code: AppCode): Source {
  const appFolder = findAppFolder(code.directory)
  const tsconfig = readTsconfig(join(appFolder, 'tsconfig.json'))
  const directory =
    code.extension === '.ts' ? code.directory : resolve(tsconfig.rootDir ?? appFolder)
  return { directory, paths: tsconfig.paths }
}

/** The nearest folder (going up) with a package.json. */
function findAppFolder(start: string) {
  for (let folder = start; ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'package.json'))) return folder
    if (dirname(folder) === folder) return start
  }
}

interface Tsconfig {
  rootDir?: string
  paths: PathAlias[]
}

/** The `rootDir` and `paths` of a tsconfig file, following `extends` to local files. */
function readTsconfig(file: string, seen = new Set<string>()): Tsconfig {
  if (!existsSync(file) || seen.has(file)) return { paths: [] }
  seen.add(file)
  const folder = dirname(file)
  const json = parseJsonWithComments(readFileSync(file, 'utf8')) as {
    extends?: string | string[]
    compilerOptions?: { rootDir?: string; baseUrl?: string; paths?: Record<string, string[]> }
  }
  const result: Tsconfig = { paths: [] }
  const parents = typeof json.extends === 'string' ? [json.extends] : (json.extends ?? [])
  for (const parent of parents) {
    if (!parent.startsWith('.')) continue // a package (like @tsconfig/node24): no rootDir or paths
    const inherited = readTsconfig(
      resolve(folder, parent.endsWith('.json') ? parent : `${parent}.json`),
      seen,
    )
    if (inherited.rootDir !== undefined) result.rootDir = inherited.rootDir
    if (inherited.paths.length > 0) result.paths = inherited.paths
  }
  const options = json.compilerOptions ?? {}
  if (options.rootDir !== undefined) result.rootDir = resolve(folder, options.rootDir)
  if (options.paths !== undefined) {
    // Path targets are relative to `baseUrl`, or (TypeScript 6+) to the tsconfig file.
    const base = resolve(folder, options.baseUrl ?? '.')
    result.paths = Object.entries(options.paths).map(([pattern, targets]) => ({
      pattern,
      targets: targets.map((target) => resolve(base, target)),
    }))
  }
  return result
}

/** JSON that may have comments and trailing commas, as tsconfig files do. */
function parseJsonWithComments(text: string): unknown {
  let json = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') {
      const start = index
      for (index++; index < text.length && text[index] !== '"'; index++) {
        if (text[index] === '\\') index++
      }
      json += text.slice(start, index + 1)
    } else if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index++
      json += '\n'
    } else if (char === '/' && text[index + 1] === '*') {
      index = text.indexOf('*/', index + 2) + 1
      if (index === 0) break
    } else {
      json += char
    }
  }
  return JSON.parse(json.replace(/,(\s*[}\]])/g, '$1'))
}

/** What a name refers to, after following imports and re-exports. */
type Target =
  | { kind: 'class'; file: string; exportName: string }
  | { kind: 'package'; package: string; exportName: string }
  | { kind: 'not-a-class'; what: string }
  | { kind: 'not-exported' }
  | { kind: 'unknown'; reason: string }

interface ParsedFile {
  readonly file: string
  readonly code: string
  /** Local name -> where it is imported from. `imported` is `'*'` for `import * as name`. */
  readonly imports: Map<string, { source: string; imported: string }>
  /** Top-level declarations by name: classes and types (interfaces, type aliases, enums). */
  readonly classes: Map<string, Class>
  readonly types: Map<string, string>
  /** Export name -> a local name, or a name in another module (`export { X } from './x.js'`). */
  readonly exports: Map<string, { local: string } | { source: string; imported: string }>
  /** `export * from './x.js'`. */
  readonly exportAll: string[]
}

class SourceReader {
  private readonly parsed = new Map<string, ParsedFile | undefined>()

  constructor(private readonly source: Source) {}

  readList(): InjectionList {
    const classes: ClassRecord[] = []
    const methods: MethodRecord[] = []
    const policies: PolicyLinkRecord[] = []
    for (const file of sourceFiles(join(this.source.directory, 'src'))) {
      const parsed = this.parse(file)
      if (parsed === undefined) continue
      for (const [exportName, { className, declaration }] of exportedClasses(parsed)) {
        const policy = this.readPolicyLink(parsed, declaration)
        if (policy !== undefined) {
          policies.push({ file: this.relative(file), className, exportName, policy })
        }
        for (const { method, params } of classMethods(declaration)) {
          const parameters = params.map((parameter) => this.readMethodParameter(parsed, parameter))
          methods.push({ file: this.relative(file), className, exportName, method, parameters })
        }
        const parameters = constructorParameters(declaration)
        if (parameters === undefined || parameters.length === 0) continue
        classes.push({
          file: this.relative(file),
          className,
          exportName,
          parameters: parameters.map((parameter) => this.readParameter(parsed, parameter)),
        })
      }
    }
    return { version: injectionListVersion, classes, methods, policies }
  }

  /**
   * The policy a class names as the second type argument of its `extends` line:
   * `class Post extends Model<'posts', PostPolicy>`. `undefined` when there is none (or it is the
   * class's own type parameter, as in a generic base class).
   */
  private readPolicyLink(
    file: ParsedFile,
    declaration: Class,
  ): PolicyLinkRecord['policy'] | undefined {
    let type = declaration.superTypeArguments?.params[1]
    if (declaration.superClass === null || type === undefined) return undefined
    while (type.type === 'TSParenthesizedType') type = type.typeAnnotation
    if (type.type !== 'TSTypeReference') return undefined
    const typeName = type.typeName
    if (
      typeName.type === 'Identifier' &&
      declaration.typeParameters?.params.some((parameter) => parameter.name.name === typeName.name)
    ) {
      return undefined
    }
    const target = this.resolveTypeName(file, typeName)
    switch (target.kind) {
      case 'class':
        return { file: this.relative(target.file), exportName: target.exportName }
      case 'package':
        return { package: target.package, exportName: target.exportName }
      case 'not-a-class':
        return {
          problem: `\`${typeNameText(typeName)}\` is ${target.what}, but a policy must be a class.`,
        }
      case 'not-exported':
        return {
          problem:
            `\`${typeNameText(typeName)}\` is a class in this file, but it is not exported. ` +
            `Add \`export\` in front of \`class ${typeNameText(typeName)}\`.`,
        }
      case 'unknown':
        return { problem: target.reason }
    }
  }

  /** A method parameter: whether it may be missing, its app class, and what must fill it. */
  private readMethodParameter(file: ParsedFile, parameter: ParamPattern): MethodParameterRecord {
    let binding = parameter as Binding
    let optional = false
    // `= value`, `?`, `| undefined` and `...rest`: the code knows what to do without a value.
    let expectsUndefined = false
    if (binding.type === 'AssignmentPattern' && binding.left !== undefined) {
      binding = binding.left
      optional = true
      expectsUndefined = true
    }
    const name =
      binding.type === 'Identifier' ? (binding.name ?? '…') : patternText(file.code, binding)
    if (binding.optional === true) {
      optional = true
      expectsUndefined = true
    }
    if (binding.type === 'RestElement') expectsUndefined = true
    let type = binding.typeAnnotation?.typeAnnotation
    while (type?.type === 'TSParenthesizedType') type = type.typeAnnotation
    if (type?.type === 'TSVoidKeyword' || type?.type === 'TSUndefinedKeyword') {
      expectsUndefined = true
    }
    if (type?.type === 'TSUnionType') {
      const members = type.types.filter(
        (member) => member.type !== 'TSNullKeyword' && member.type !== 'TSUndefinedKeyword',
      )
      if (members.length < type.types.length) optional = true
      if (type.types.some((member) => member.type === 'TSUndefinedKeyword')) expectsUndefined = true
      if (members.length === 1) type = members[0]
    }
    const target =
      type?.type === 'TSTypeReference' ? this.resolveTypeName(file, type.typeName) : undefined
    const decorated = (parameter as { decorators?: readonly unknown[] }).decorators?.length
    return {
      name,
      ...(optional ? { optional: true as const } : {}),
      ...(target?.kind === 'class'
        ? { type: { file: this.relative(target.file), exportName: target.exportName } }
        : {}),
      ...(decorated || expectsUndefined
        ? {}
        : {
            needs: {
              kind: neededKind(type, target),
              text: type === undefined ? '' : sourceText(file.code, type),
              ...(target?.kind === 'package'
                ? { package: target.package, exportName: target.exportName }
                : {}),
            },
          }),
    }
  }

  private readParameter(file: ParsedFile, parameter: ParamPattern): ParameterRecord {
    let binding = (
      parameter.type === 'TSParameterProperty' ? parameter.parameter : parameter
    ) as Binding
    if (binding.type === 'AssignmentPattern' && binding.left !== undefined) binding = binding.left
    const name = binding.type === 'Identifier' ? (binding.name ?? '…') : '…'
    if (binding.type === 'RestElement') {
      return { name, problem: 'a rest parameter (`...name`) cannot be injected.' }
    }
    let type = binding.typeAnnotation?.typeAnnotation
    while (type?.type === 'TSParenthesizedType') type = type.typeAnnotation
    if (type === undefined) {
      return {
        name,
        problem: `it has no type. Give it a class type, like \`${name}: PostService\`.`,
      }
    }
    const text = file.code.slice(type.start, type.end)
    if (type.type === 'TSUnionType') {
      return {
        name,
        problem: `\`${text}\` is a union. Use one class type (not \`Foo | null\`).`,
      }
    }
    if (type.type !== 'TSTypeReference') return { name, problem: notAClass(`\`${text}\``) }

    const target = this.resolveTypeName(file, type.typeName)
    switch (target.kind) {
      case 'class':
        return { name, file: this.relative(target.file), exportName: target.exportName }
      case 'package':
        return { name, package: target.package, exportName: target.exportName }
      case 'not-a-class':
        return { name, problem: notAClass(`\`${typeNameText(type.typeName)}\` is ${target.what}:`) }
      case 'not-exported':
        return {
          name,
          problem:
            `\`${typeNameText(type.typeName)}\` is a class in this file, but it is not exported. ` +
            `Add \`export\` in front of \`class ${typeNameText(type.typeName)}\`.`,
        }
      case 'unknown':
        return { name, problem: target.reason }
    }
  }

  /** Finds the class a type name refers to: in this file, through an import, or in a package. */
  private resolveTypeName(file: ParsedFile, typeName: TSTypeName): Target {
    if (typeName.type === 'Identifier') {
      const name = typeName.name
      if (file.classes.has(name)) {
        const exportName = exportNameOf(file, name)
        return exportName === undefined
          ? { kind: 'not-exported' }
          : { kind: 'class', file: file.file, exportName }
      }
      const what = file.types.get(name)
      if (what !== undefined) return { kind: 'not-a-class', what }
      const imported = file.imports.get(name)
      if (imported === undefined || imported.imported === '*') {
        return {
          kind: 'unknown',
          reason: `Marg can't find where \`${name}\` comes from: it is not imported or declared in this file.`,
        }
      }
      return this.follow(file, imported.source, imported.imported, name)
    }
    // `services.PostService`, with `import * as services from './services.js'`
    if (typeName.type === 'TSQualifiedName' && typeName.left.type === 'Identifier') {
      const imported = file.imports.get(typeName.left.name)
      if (imported?.imported === '*') {
        return this.follow(file, imported.source, typeName.right.name, typeNameText(typeName))
      }
    }
    return {
      kind: 'unknown',
      reason: `Marg can't follow \`${typeNameText(typeName)}\`. Import the class by name.`,
    }
  }

  /** Follows `import { exportName } from 'specifier'` (and re-exports) to the class. */
  private follow(
    from: ParsedFile,
    specifier: string,
    exportName: string,
    shownName: string,
  ): Target {
    const module = this.resolveModule(from.file, specifier)
    if (module.package !== undefined) {
      return { kind: 'package', package: module.package, exportName }
    }
    if (module.file === undefined) {
      return {
        kind: 'unknown',
        reason: `Marg can't follow the import of \`${shownName}\` from '${specifier}': there is no such file.`,
      }
    }
    return (
      this.findExport(module.file, exportName, new Set()) ?? {
        kind: 'unknown',
        reason: `Marg can't follow the import of \`${shownName}\` from '${specifier}': ${this.relative(module.file)} does not export \`${exportName}\`.`,
      }
    )
  }

  /** What a file exports under `exportName`, following re-exports. */
  private findExport(file: string, exportName: string, seen: Set<string>): Target | undefined {
    const key = `${file}#${exportName}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const parsed = this.parse(file)
    if (parsed === undefined) return undefined

    const exported = parsed.exports.get(exportName)
    if (exported !== undefined && 'local' in exported) {
      if (parsed.classes.has(exported.local)) return { kind: 'class', file, exportName }
      const what = parsed.types.get(exported.local)
      if (what !== undefined) return { kind: 'not-a-class', what }
      const imported = parsed.imports.get(exported.local)
      if (imported !== undefined && imported.imported !== '*') {
        return this.follow(parsed, imported.source, imported.imported, exported.local)
      }
      return { kind: 'not-a-class', what: 'not a class' }
    }
    if (exported !== undefined) {
      if (exported.imported === '*') return undefined
      const module = this.resolveModule(file, exported.source)
      if (module.package !== undefined) {
        return { kind: 'package', package: module.package, exportName: exported.imported }
      }
      return module.file === undefined
        ? undefined
        : this.findExport(module.file, exported.imported, seen)
    }
    if (exportName === 'default') return undefined
    for (const source of parsed.exportAll) {
      const module = this.resolveModule(file, source)
      if (module.file === undefined) continue
      const found = this.findExport(module.file, exportName, seen)
      if (found !== undefined) return found
    }
    return undefined
  }

  /** A relative import or a tsconfig `paths` alias gives a file; anything else is a package. */
  private resolveModule(from: string, specifier: string): { file?: string; package?: string } {
    if (specifier.startsWith('.') || isAbsolute(specifier)) {
      const file = findSourceFile(resolve(dirname(from), specifier))
      return file === undefined ? {} : { file }
    }
    const alias = matchAlias(this.source.paths, specifier)
    if (alias !== undefined) {
      for (const candidate of alias) {
        const file = findSourceFile(candidate)
        if (file !== undefined) return { file }
      }
      return {}
    }
    return { package: specifier }
  }

  private parse(file: string): ParsedFile | undefined {
    if (this.parsed.has(file)) return this.parsed.get(file)
    let parsed: ParsedFile | undefined
    try {
      const code = readFileSync(file, 'utf8')
      parsed = readDeclarations(file, code, parseSync(file, code).program)
    } catch {
      parsed = undefined
    }
    this.parsed.set(file, parsed)
    return parsed
  }

  private relative(file: string) {
    return relative(this.source.directory, file).split(sep).join('/')
  }
}

/** A parameter's binding: `name: Type`, `name: Type = value`, `...name`, or a pattern. */
interface Binding {
  readonly type: string
  readonly start: number
  readonly end: number
  readonly name?: string
  readonly optional?: boolean
  readonly left?: Binding
  readonly typeAnnotation?: { readonly start: number; readonly typeAnnotation: TSType } | null
}

/** The `.ts` files in a folder and its subfolders (not `.d.ts`), sorted. */
function sourceFiles(folder: string) {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .filter((file) => !file.split(sep).includes('node_modules'))
    .sort()
    .map((file) => join(folder, file))
}

/** Imports, exports and top-level declarations of one file. */
function readDeclarations(file: string, code: string, program: Program): ParsedFile {
  const parsed: ParsedFile = {
    file,
    code,
    imports: new Map(),
    classes: new Map(),
    types: new Map(),
    exports: new Map(),
    exportAll: [],
  }
  const declare = (node: unknown) => {
    const declaration = node as { type: string; id?: { name?: string } | null; declare?: boolean }
    const name = declaration.id?.name
    if (name === undefined) return
    if (declaration.type === 'ClassDeclaration' && !declaration.declare) {
      parsed.classes.set(name, declaration as Class)
    }
    if (declaration.type === 'TSInterfaceDeclaration') parsed.types.set(name, 'an interface')
    if (declaration.type === 'TSTypeAliasDeclaration') parsed.types.set(name, 'a type alias')
    if (declaration.type === 'TSEnumDeclaration') parsed.types.set(name, 'an enum')
  }

  for (const node of program.body) {
    switch (node.type) {
      case 'ImportDeclaration':
        for (const specifier of node.specifiers) {
          const imported =
            specifier.type === 'ImportDefaultSpecifier'
              ? 'default'
              : specifier.type === 'ImportNamespaceSpecifier'
                ? '*'
                : exportedName(specifier.imported)
          parsed.imports.set(specifier.local.name, { source: node.source.value, imported })
        }
        break
      case 'ExportNamedDeclaration':
        if (node.declaration) {
          declare(node.declaration)
          const name = (node.declaration as { id?: { name?: string } | null }).id?.name
          if (name !== undefined) parsed.exports.set(name, { local: name })
        }
        for (const specifier of node.specifiers) {
          const local = exportedName(specifier.local)
          parsed.exports.set(
            exportedName(specifier.exported),
            node.source ? { source: node.source.value, imported: local } : { local },
          )
        }
        break
      case 'ExportDefaultDeclaration': {
        const declaration = node.declaration
        if (declaration.type === 'ClassDeclaration' && declaration.id === null) {
          parsed.classes.set('default', declaration as Class)
          parsed.exports.set('default', { local: 'default' })
        } else if (declaration.type === 'Identifier') {
          parsed.exports.set('default', { local: declaration.name })
        } else {
          declare(declaration)
          const name = (declaration as { id?: { name?: string } | null }).id?.name
          if (name !== undefined) parsed.exports.set('default', { local: name })
        }
        break
      }
      case 'ExportAllDeclaration':
        if (node.exported === null) parsed.exportAll.push(node.source.value)
        else
          parsed.exports.set(exportedName(node.exported), {
            source: node.source.value,
            imported: '*',
          })
        break
      default:
        declare(node)
    }
  }
  return parsed
}

/** The exported classes of a file: export name -> the class. */
function exportedClasses(file: ParsedFile) {
  const classes = new Map<string, { className: string; declaration: Class }>()
  for (const [exportName, exported] of file.exports) {
    if (!('local' in exported)) continue
    const declaration = file.classes.get(exported.local)
    if (declaration === undefined) continue
    // A class exported twice (`export class A` and `export default A`) is listed once.
    if ([...classes.values()].some((known) => known.declaration === declaration)) continue
    classes.set(exportName, { className: declaration.id?.name ?? 'default', declaration })
  }
  return classes
}

/** The constructor's parameters, or `undefined` when the class has no constructor of its own. */
function constructorParameters(declaration: Class) {
  for (const member of declaration.body.body) {
    if (member.type === 'MethodDefinition' && member.kind === 'constructor') {
      return member.value.params
    }
  }
  return undefined
}

/** The instance methods of a class (not the constructor, getters, setters or static methods). */
function classMethods(declaration: Class) {
  const methods: { method: string; params: ParamPattern[] }[] = []
  for (const member of declaration.body.body) {
    if (member.type !== 'MethodDefinition' || member.kind !== 'method' || member.static) continue
    if (member.value.body === null) continue // an overload: the method with a body comes later
    const { key } = member
    const method =
      key.type === 'Identifier' && !member.computed
        ? key.name
        : key.type === 'Literal' && typeof key.value === 'string'
          ? key.value // `'store'() { … }`
          : undefined
    // `this: PostController` is only a type: it is no parameter when the code runs.
    const params = member.value.params.filter(
      (param) => !(param.type === 'Identifier' && param.name === 'this'),
    )
    if (method !== undefined && params.length > 0) methods.push({ method, params })
  }
  return methods
}

const valueTypes = new Set([
  'TSStringKeyword',
  'TSNumberKeyword',
  'TSBooleanKeyword',
  'TSBigIntKeyword',
  'TSLiteralType',
  'TSTemplateLiteralType',
])

/** What a parameter's type is, for the message when nothing fills the parameter. */
function neededKind(type: TSType | undefined, target: Target | undefined): NeededType['kind'] {
  if (type === undefined) return 'no type'
  if (type.type === 'TSTypeLiteral') return 'object type'
  if (valueTypes.has(type.type)) return 'value'
  if (type.type === 'TSUnionType') {
    return type.types.every((member) => valueTypes.has(member.type)) ? 'value' : 'other'
  }
  if (target?.kind === 'class') return 'class'
  if (target?.kind === 'not-exported') return 'class that is not exported'
  if (target?.kind === 'not-a-class') {
    if (target.what === 'an interface') return 'interface'
    if (target.what === 'a type alias') return 'type alias'
    if (target.what === 'an enum') return 'value'
  }
  return 'other'
}

/** A piece of the source on one line, shortened when it is long. */
function sourceText(code: string, node: { readonly start: number; readonly end: number }) {
  const text = code.slice(node.start, node.end).replace(/\s+/g, ' ')
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

/** `{ title, body }` of `{ title, body }: PostInput`. */
function patternText(code: string, binding: Binding) {
  const end = binding.typeAnnotation?.start ?? binding.end
  return sourceText(code, { start: binding.start, end })
}

/** The export name of the class `local`, if this file exports it. */
function exportNameOf(file: ParsedFile, local: string) {
  for (const [exportName, exported] of file.exports) {
    if ('local' in exported && exported.local === local) return exportName
  }
  return undefined
}

function exportedName(name: { type: string; name?: string; value?: unknown }) {
  return name.type === 'Identifier' ? (name.name ?? '') : String(name.value)
}

function typeNameText(typeName: TSTypeName): string {
  if (typeName.type === 'Identifier') return typeName.name
  if (typeName.type === 'TSQualifiedName')
    return `${typeNameText(typeName.left)}.${typeName.right.name}`
  return 'this'
}

function notAClass(subject: string) {
  const text = subject.endsWith(':') ? subject.slice(0, -1) : `${subject} is not a class`
  return `${text}. Only classes can be injected; use @Inject(token) for interfaces.`
}

/** The candidate paths for a specifier that matches a tsconfig `paths` alias. */
function matchAlias(paths: readonly PathAlias[], specifier: string) {
  let best: { prefixLength: number; candidates: string[] } | undefined
  for (const { pattern, targets } of paths) {
    const star = pattern.indexOf('*')
    let rest: string | undefined
    if (star === -1) {
      if (pattern === specifier) rest = ''
    } else {
      const prefix = pattern.slice(0, star)
      const suffix = pattern.slice(star + 1)
      if (
        specifier.length >= prefix.length + suffix.length &&
        specifier.startsWith(prefix) &&
        specifier.endsWith(suffix)
      ) {
        rest = specifier.slice(prefix.length, specifier.length - suffix.length)
      }
    }
    if (rest === undefined) continue
    const prefixLength = star === -1 ? Number.POSITIVE_INFINITY : star
    if (best !== undefined && best.prefixLength >= prefixLength) continue
    best = { prefixLength, candidates: targets.map((target) => target.replace('*', rest)) }
  }
  return best?.candidates
}

/** The TypeScript file an import points to: `./Post.js` is `./Post.ts`, `./posts` may be `./posts/index.ts`. */
function findSourceFile(path: string) {
  const withoutJs = path.replace(/\.(m|c)?js$/, '')
  const candidates =
    withoutJs === path
      ? [path, `${path}.ts`, `${path}.tsx`, join(path, 'index.ts')]
      : [
          `${withoutJs}.${path.endsWith('.mjs') ? 'mts' : path.endsWith('.cjs') ? 'cts' : 'ts'}`,
          `${withoutJs}.tsx`,
        ]
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}
