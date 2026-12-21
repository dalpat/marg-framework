/**
 * The `make:` commands: each writes a file in the right folder, in the one shape Marg expects
 * (from the templates in `stubs.ts`, or the app's own `stubs/`), and prints its path. A file that
 * is there already is never written over, unless `--force`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { resourceParameter } from '../http/resource.js'
import { camelCase, plural, snakeCase, tableForClass } from '../orm/naming.js'
import { renderStub, type StubName, sortImports } from './stubs.js'

/** What every `make:` command takes. */
export interface MakeOptions {
  /** The app folder (where the command runs). */
  readonly appFolder: string
  /** `--force`: write over files that are there already. */
  readonly force?: boolean
  /** Where to print. Default: the console. */
  readonly log?: (line: string) => void
}

/** A file to write: its path in the app, and its text. */
interface PlannedFile {
  readonly file: string
  readonly text: string
}

// ----- make:model -----

export interface MakeModelOptions extends MakeOptions {
  /** `Post` (or `post`, `blog_post`: written as a class name). */
  readonly name: string
  /** `-m`: a migration that creates the table. */
  readonly migration?: boolean
  /** `-f`: a factory. */
  readonly factory?: boolean
  /** `-s`: a seeder. */
  readonly seed?: boolean
  /** `-c`: a controller. */
  readonly controller?: boolean
  /** `-p`: a policy, named in the model's extends line. */
  readonly policy?: boolean
  /** `-R`: request classes to store and update. */
  readonly requests?: boolean
  /** `--api`: the controller is an API controller (with requests and a policy). */
  readonly api?: boolean
  /**
   * `--parent=Post`: nested under posts (`/posts/:post/comments`): the controller lists and
   * creates through `post.comments()`, the migration has `post_id`, and both models get their
   * relation. Needs `--api` (or `--all`).
   */
  readonly parent?: string
  /** The time in the migration's file name. Default: now. */
  readonly now?: Date
}

/**
 * `marg make:model Post -mfsc`: writes `src/models/Post.ts` (table `posts`), and with the flags a
 * migration, factory, seeder, controller, policy and requests. `--all` (`-a`) is all of them, with
 * an API controller. Returns the paths written.
 */
export function makeModel(options: MakeModelOptions): string[] {
  const log = options.log ?? console.log
  requireApp(options.appFolder, 'make:model')
  const model = className(options.name, 'make:model', 'Post')
  const table = tableForClass(model)
  const names = modelNames(model)
  const api = options.api === true
  // A policy made before the model (make:policy, make:controller --model) is named in it too.
  const policyThere = existsSync(join(options.appFolder, 'src', 'policies', `${names.policy}.ts`))
  const policy = options.policy === true || api
  const linkPolicyFile = policy || policyThere
  const requests = options.requests === true || api
  if (options.parent !== undefined && !api) {
    throw new Error(
      'make:model: --parent needs --api (or --all): it makes a nested API controller.',
    )
  }
  const parent =
    options.parent === undefined ? undefined : parentNames(options.parent, `${model}Controller`)

  const files: PlannedFile[] = []
  const plan = (file: string, stub: StubName, values: Record<string, string>) => {
    files.push({ file, text: renderStub(options.appFolder, stub, { ...names, ...values }) })
  }
  plan(join('src', 'models', `${model}.ts`), linkPolicyFile ? 'model.policy.stub' : 'model.stub', {
    class: model,
  })
  if (options.migration === true) {
    const file = migrationFile(options, `create_${table}_table`, { create: table })
    files.push(parent === undefined ? file : { ...file, text: withParentColumn(file.text, parent) })
  }
  if (options.factory === true) {
    plan(join('database', 'factories', `${model}Factory.ts`), 'factory.stub', {})
    if (parent !== undefined) {
      const last = files.length - 1
      const factoryFile = files[last] as PlannedFile
      files[last] = { ...factoryFile, text: withParentFactory(factoryFile.text, parent) }
    }
  }
  if (options.seed === true) {
    plan(join('database', 'seeders', `${model}Seeder.ts`), 'seeder.stub', {})
  }
  if (policy)
    plan(join('src', 'policies', `${names.policy}.ts`), 'policy.model.stub', {
      class: names.policy,
    })
  if (requests) {
    plan(
      join('src', 'http', 'requests', `${names.storeRequest}.ts`),
      policy ? 'request.store.stub' : 'request.stub',
      { class: names.storeRequest },
    )
    plan(
      join('src', 'http', 'requests', `${names.updateRequest}.ts`),
      policy ? 'request.update.stub' : 'request.stub',
      { class: names.updateRequest },
    )
  }
  const controller = `${model}Controller`
  if (options.controller === true || api) {
    plan(
      join('src', 'http', 'controllers', `${controller}.ts`),
      parent !== undefined
        ? 'controller.model.api.nested.stub'
        : api
          ? 'controller.model.api.stub'
          : 'controller.stub',
      { class: controller, ...routeNames(controller), ...parent },
    )
  }

  const written = writeFiles(options, files)
  if (parent !== undefined) linkParent(options.appFolder, model, parent, log)
  // A plain controller (-c without --api) has no resource methods yet: a resource line would
  // make no routes.
  if (api) printRoutes(log, controller, 'apiResource', parent?.parentPath)
  return written
}

/** The names a nested controller uses: `--parent=Post` for `CommentController`. */
function parentNames(parent: string, controller: string) {
  const parentModel = className(parent, '--parent', 'Post')
  const parentPath = tableForClass(parentModel).replaceAll('_', '-')
  return {
    parentModel,
    parentPath,
    parentParameter: resourceParameter(parentPath),
    // The relation route model binding looks the child up through: post.comments().
    relation: plural(routeNames(controller).parameter),
  }
}

type ParentNames = ReturnType<typeof parentNames>

/** A create migration with the parent's key: `table.foreignId('post_id')`, after `table.id()`. */
function withParentColumn(text: string, parent: ParentNames) {
  const column = `${snakeCase(parent.parentParameter)}_id`
  return text.replace(
    /^( *)table\.id\(\)\n/m,
    (line, indent: string) =>
      `${line}${indent}table.foreignId('${column}').constrained().cascadeOnDelete()\n`,
  )
}

/** A factory that makes the parent too: `postId: Post.factory()`. */
function withParentFactory(text: string, parent: ParentNames) {
  if (!text.includes('  //\n')) return text
  const field = `  ${parent.parentParameter}Id: ${parent.parentModel}.factory(),\n`
  const withImport = text.replace(
    /^(import [^\n]+\n)(?!import )/m,
    `$1import { ${parent.parentModel} } from '../../src/models/${parent.parentModel}.js'\n`,
  )
  return sortImports(withImport.replace('  //\n', field))
}

/**
 * Gives both models their relation, for the nested route: `comment.post()` (belongsTo) and
 * `post.comments()` (hasMany), when a model still has its new, empty body. Otherwise prints what
 * to add.
 */
function linkParent(
  appFolder: string,
  child: string,
  parent: ParentNames,
  log: (line: string) => void,
) {
  addRelation(
    appFolder,
    child,
    parent.parentParameter,
    `this.belongsTo(${parent.parentModel})`,
    parent.parentModel,
    log,
  )
  addRelation(appFolder, parent.parentModel, parent.relation, `this.hasMany(${child})`, child, log)
}

function addRelation(
  appFolder: string,
  model: string,
  name: string,
  body: string,
  related: string,
  log: (line: string) => void,
) {
  const path = join('src', 'models', `${model}.ts`)
  const file = join(appFolder, path)
  const method = `  ${name}() {\n    return ${body}\n  }\n`
  const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  if (text !== undefined && new RegExp(`\\b${name}\\s*\\(`).test(text)) return
  if (text === undefined || text.split('\n  //\n}').length !== 2) {
    log(`Note: add to ${path}: ${name}() { return ${body} }`)
    return
  }
  const lines = text.replace('\n  //\n}', `\n${method}}`).split('\n')
  let lastImport = -1
  lines.forEach((line, index) => {
    if (/^import .* from '[^']+'$/.test(line)) lastImport = index
  })
  lines.splice(lastImport + 1, 0, `import { ${related} } from './${related}.js'`)
  writeFileSync(file, sortImports(lines.join('\n')))
  log(`Added ${name}() to ${path}: ${body}`)
}

/** The names a model's templates use: `Post` gives `post`, `posts`, `PostPolicy`, … */
function modelNames(model: string) {
  return {
    model,
    table: tableForClass(model),
    variable: lowerFirst(model),
    plural: tableForClass(model).replaceAll('_', ' '),
    policy: `${model}Policy`,
    storeRequest: `Store${model}Request`,
    updateRequest: `Update${model}Request`,
    ...routeNames(model),
  }
}

// ----- make:controller -----

export interface MakeControllerOptions extends MakeOptions {
  /** `PostController`. */
  readonly name: string
  /** `--api`: index, store, show, update and destroy. */
  readonly api?: boolean
  /** `--resource`: the seven resource methods (index, create, store, show, edit, update, destroy). */
  readonly resource?: boolean
  /** `--model=Post`: an API controller for this model (with its requests and policy). */
  readonly model?: string
  /** `--parent=Post` (with `--model`): nested under posts, listing and creating through it. */
  readonly parent?: string
}

/**
 * `marg make:controller PostController`: a plain class in `src/http/controllers/`. `--resource`
 * adds the seven resource methods, `--api` the five API methods; `--model=Post` makes the API
 * methods use the model, its request classes and its policy (made too when they are missing).
 * Prints the `Route.resource()` or `Route.apiResource()` line to add to `routes/api.ts`.
 */
export function makeController(options: MakeControllerOptions): string[] {
  const log = options.log ?? console.log
  requireApp(options.appFolder, 'make:controller')
  const controller = className(options.name, 'make:controller', 'PostController')
  const file = join('src', 'http', 'controllers', `${controller}.ts`)
  const files: PlannedFile[] = []
  if (options.resource === true && options.api === true) {
    throw new Error('make:controller: use --resource (7 methods) or --api (5), not both.')
  }
  if (options.resource === true && options.model !== undefined) {
    throw new Error(
      'make:controller: --model makes an API controller (5 methods, with --api routes). Leave out --resource.',
    )
  }

  if (options.parent !== undefined && options.model === undefined) {
    throw new Error('make:controller: --parent needs --model, like --model=Comment --parent=Post.')
  }
  if (options.model === undefined) {
    const stub: StubName =
      options.resource === true
        ? 'controller.resource.stub'
        : options.api === true
          ? 'controller.api.stub'
          : 'controller.stub'
    files.push({
      file,
      text: renderStub(options.appFolder, stub, { class: controller, ...routeNames(controller) }),
    })
    const written = writeFiles(options, files)
    if (options.resource === true) printRoutes(log, controller, 'resource')
    if (options.api === true) printRoutes(log, controller, 'apiResource')
    return written
  }

  const model = className(options.model, 'make:controller --model', 'Post')
  const names = modelNames(model)
  const exists = (path: string) => existsSync(join(options.appFolder, path))
  const missing = (path: string, stub: StubName, values: Record<string, string>) => {
    if (exists(path)) return
    files.push({ file: path, text: renderStub(options.appFolder, stub, { ...names, ...values }) })
  }
  missing(join('src', 'http', 'requests', `${names.storeRequest}.ts`), 'request.store.stub', {
    class: names.storeRequest,
  })
  missing(join('src', 'http', 'requests', `${names.updateRequest}.ts`), 'request.update.stub', {
    class: names.updateRequest,
  })
  const linked = linkedPolicy(options.appFolder, model)
  if (linked !== undefined && linked !== names.policy) {
    throw new Error(
      `src/models/${model}.ts names the policy ${linked}; the controller uses ${names.policy}. ` +
        `Make the controller by hand, or name ${names.policy} in the model.`,
    )
  }
  missing(join('src', 'policies', `${names.policy}.ts`), 'policy.model.stub', {
    class: names.policy,
  })
  const parent = options.parent === undefined ? undefined : parentNames(options.parent, controller)
  files.push({
    file,
    text: renderStub(
      options.appFolder,
      parent === undefined ? 'controller.model.api.stub' : 'controller.model.api.nested.stub',
      { ...names, class: controller, ...routeNames(controller), ...parent },
    ),
  })
  const written = writeFiles(options, files)
  linkPolicy(options.appFolder, model, names.policy, log)
  if (parent !== undefined) linkParent(options.appFolder, model, parent, log)
  printRoutes(log, controller, 'apiResource', parent?.parentPath)
  return written
}

/** `PostController` → the path `posts` and the route parameter `post`. */
function routeNames(className: string) {
  const base = className.replace(/Controller$/, '') || className
  const path = tableForClass(base).replaceAll('_', '-')
  // The parameter Route.resource() gives the path, so the controller and the route agree.
  return { path, parameter: resourceParameter(path) }
}

/** Prints the resource line of a controller (and its import), to add to `routes/api.ts`. */
function printRoutes(
  log: (line: string) => void,
  controller: string,
  kind: 'resource' | 'apiResource',
  parentPath?: string,
) {
  const { path: own } = routeNames(controller)
  // Nested under the parent: '/posts.comments' gives /posts/:post/comments/:comment.
  const path = parentPath === undefined ? own : `${parentPath}.${own}`
  log('')
  log('Add the routes to routes/api.ts:')
  log('')
  log(`  import { ${controller} } from '../src/http/controllers/${controller}.js'`)
  log('')
  log(`  Route.${kind}('/${path}', ${controller})`)
  log('')
  // routes/types.ts then has the route's names and models (this.route('post') is typed by it).
  log('Then run `marg route:types` (`marg dev` does this for you).')
  log('')
}

// ----- make:request -----

export interface MakeRequestOptions extends MakeOptions {
  /** `StorePostRequest`. */
  readonly name: string
}

/**
 * `marg make:request StorePostRequest`: a request class in `src/http/requests/`. Its
 * `authorize()` says no until you say who may (Marg is safe by default, like Laravel's stub).
 */
export function makeRequest(options: MakeRequestOptions): string[] {
  requireApp(options.appFolder, 'make:request')
  const name = className(options.name, 'make:request', 'StorePostRequest')
  return writeFiles(options, [
    {
      file: join('src', 'http', 'requests', `${name}.ts`),
      text: renderStub(options.appFolder, 'request.stub', { class: name }),
    },
  ])
}

// ----- make:middleware -----

export interface MakeMiddlewareOptions extends MakeOptions {
  /** `EnsureSubscribed`. */
  readonly name: string
}

/**
 * `marg make:middleware EnsureSubscribed`: a middleware class in `src/http/middleware/`, with
 * `handle(request, next)`. Prints how to attach it.
 */
export function makeMiddleware(options: MakeMiddlewareOptions): string[] {
  const log = options.log ?? console.log
  requireApp(options.appFolder, 'make:middleware')
  const name = className(options.name, 'make:middleware', 'EnsureSubscribed')
  const written = writeFiles(options, [
    {
      file: join('src', 'http', 'middleware', `${name}.ts`),
      text: renderStub(options.appFolder, 'middleware.stub', { class: name }),
    },
  ])
  log('')
  log('Attach it to routes in routes/api.ts (or to many routes in bootstrap/app.ts):')
  log('')
  log(`  import { ${name} } from '../src/http/middleware/${name}.js'`)
  log('')
  log(`  Route.get('/reports', [ReportController, 'index']).middleware(${name})`)
  log('')
  return written
}

// ----- make:policy -----

export interface MakePolicyOptions extends MakeOptions {
  /** `PostPolicy`. */
  readonly name: string
  /** `--model=Post`. Without it: the model whose name the policy starts with, if there is one. */
  readonly model?: string
}

/**
 * `marg make:policy PostPolicy --model=Post`: a policy in `src/policies/` with `viewAny`, `view`,
 * `create`, `update` and `delete` (each says no until you write the rule), named in the model's
 * extends line (`Model<'posts', PostPolicy>`).
 */
export function makePolicy(options: MakePolicyOptions): string[] {
  const log = options.log ?? console.log
  requireApp(options.appFolder, 'make:policy')
  const name = className(options.name, 'make:policy', 'PostPolicy')
  const guessed = name.replace(/Policy$/, '')
  const model =
    options.model !== undefined
      ? className(options.model, 'make:policy --model', 'Post')
      : guessed !== '' && existsSync(join(options.appFolder, 'src', 'models', `${guessed}.ts`))
        ? guessed
        : undefined
  const file = join('src', 'policies', `${name}.ts`)
  if (model === undefined) {
    return writeFiles(options, [
      { file, text: renderStub(options.appFolder, 'policy.stub', { class: name }) },
    ])
  }
  const written = writeFiles(options, [
    {
      file,
      text: renderStub(options.appFolder, 'policy.model.stub', {
        ...modelNames(model),
        class: name,
      }),
    },
  ])
  linkPolicy(options.appFolder, model, name, log)
  return written
}

/** The policy a model's extends line names, if any. */
function linkedPolicy(appFolder: string, model: string) {
  const file = join(appFolder, 'src', 'models', `${model}.ts`)
  if (!existsSync(file)) return undefined
  return /extends\s+\w+<\s*(['"])[^'"]*\1\s*,\s*(\w+)\s*>/.exec(readFileSync(file, 'utf8'))?.[2]
}

/**
 * Names the policy in the model's extends line (`Model<'posts'>` → `Model<'posts', PostPolicy>`)
 * and imports it, when the line is the usual one. Otherwise prints what to change.
 */
function linkPolicy(appFolder: string, model: string, policy: string, log: (line: string) => void) {
  const path = join('src', 'models', `${model}.ts`)
  const file = join(appFolder, path)
  const table = tableForClass(model)
  const wanted = `class ${model} extends Model<'${table}', ${policy}>`
  if (!existsSync(file)) {
    log(`Note: there is no ${path} yet. Name the policy in its extends line: ${wanted}`)
    return
  }
  const text = readFileSync(file, 'utf8')
  const linked = linkedPolicy(appFolder, model)
  if (linked === policy) return
  if (linked !== undefined) {
    log(`Note: ${path} names the policy ${linked}. To use ${policy}, change it there.`)
    return
  }
  const pattern = new RegExp(`(class\\s+${model}\\s+extends\\s+\\w+<\\s*(['"])[^'"]*\\2)\\s*>`)
  const matches = text.match(new RegExp(pattern.source, 'g'))
  if (matches?.length !== 1) {
    log(`Note: name the policy in the extends line of ${path}: ${wanted}`)
    return
  }
  const linkedText = text.replace(pattern, `$1, ${policy}>`)
  const importLine = `import type { ${policy} } from '../policies/${policy}.js'`
  const lines = linkedText.split('\n')
  let lastImport = -1
  lines.forEach((line, index) => {
    if (/^import .* from '[^']+'$/.test(line)) lastImport = index
  })
  lines.splice(lastImport + 1, 0, importLine)
  writeFileSync(file, sortImports(lines.join('\n')))
  log(`Named ${policy} in ${path}: ${model} extends Model<'${table}', ${policy}>`)
}

// ----- make:test -----

export interface MakeTestOptions extends MakeOptions {
  /** `PostTest` (the file is `post.test.ts`). */
  readonly name: string
  /** `--unit`: in `tests/unit/` (no app), else `tests/feature/`. */
  readonly unit?: boolean
}

/**
 * `marg make:test PostTest`: `tests/feature/post.test.ts` (Vitest names: kebab-case, `.test.ts`;
 * a `Test` at the end is left out). `--unit`: `tests/unit/`.
 */
export function makeTest(options: MakeTestOptions): string[] {
  requireApp(options.appFolder, 'make:test')
  const base = options.name
    .trim()
    .replace(/(\.test)?\.ts$/, '')
    .replace(/(?<=.)_?Test$/, '')
  const name = snakeCase(base.replace(/[\s-]+/g, '_'))
    .replace(/_+/g, '-')
    .replace(/^-|-$/g, '')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`'${options.name}' cannot be a test name. Use a name like PostTest or posts.`)
  }
  const folder = options.unit === true ? 'unit' : 'feature'
  return writeFiles(options, [
    {
      file: join('tests', folder, `${name}.test.ts`),
      text: renderStub(options.appFolder, options.unit === true ? 'test.unit.stub' : 'test.stub', {
        description: name.replaceAll('-', ' '),
      }),
    },
  ])
}

// ----- make:command -----

export interface MakeCommandOptions extends MakeOptions {
  /** `PrunePosts` (the file is `src/console/PrunePosts.ts`). */
  readonly name: string
  /** `--command=posts:prune`. Default: from the class name (`PrunePosts` → `posts:prune`). */
  readonly command?: string
}

/** `marg make:command PrunePosts`: `src/console/PrunePosts.ts`, the command `posts:prune`. */
export function makeCommand(options: MakeCommandOptions): string[] {
  requireApp(options.appFolder, 'make:command')
  const name = className(options.name, 'make:command', 'PrunePosts')
  const words = snakeCase(name.replace(/(?<=.)Command$/, '')).split('_')
  const command =
    options.command ??
    (words.length > 1 ? `${words.slice(1).join('-')}:${words[0]}` : `app:${words[0]}`)
  if (!/^[a-z][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)*$/.test(command)) {
    throw new Error(
      `'${command}' cannot be a command name. Use lowercase words with ':' between the group ` +
        "and the action, like 'posts:prune'.",
    )
  }
  const description = words.join(' ').replace(/^./, (letter) => letter.toUpperCase())
  return writeFiles(options, [
    {
      file: join('src', 'console', `${name}.ts`),
      text: renderStub(options.appFolder, 'command.stub', { command, description }),
    },
  ])
}

// ----- make:migration, make:seeder, make:factory -----

export interface MakeMigrationOptions extends MakeOptions {
  /** Like `create_posts_table` (snake_case; `CreatePostsTable` works too). */
  readonly name: string
  /** `--create=posts`: a migration that creates this table. */
  readonly create?: string
  /** `--table=posts`: a migration that changes this table. */
  readonly table?: string
  /** The time in the file name. Default: now. */
  readonly now?: Date
}

/**
 * `marg make:migration create_posts_table`: writes
 * `database/migrations/YYYY_MM_DD_HHMMSS_create_posts_table.ts`. Like Laravel, the table is
 * guessed from the name (`create_posts_table`, `add_votes_to_users_table`) unless `--create` or
 * `--table` gives it. Returns the file path.
 */
export function makeMigration(options: MakeMigrationOptions): string {
  requireApp(options.appFolder, 'make:migration')
  const [written] = writeFiles(options, [migrationFile(options, options.name, options)], {
    created: (file) => `Created the migration ${file}`,
  })
  return written as string
}

/** The migration file to write: a new name with the time, or (with `--force`) the same name. */
function migrationFile(
  options: MakeOptions & { readonly now?: Date },
  rawName: string,
  tables: { readonly create?: string; readonly table?: string },
): PlannedFile {
  const name = rawName
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(
      `'${rawName}' cannot be a migration name. Use words in snake_case, like create_posts_table.`,
    )
  }
  const folder = join(options.appFolder, 'database', 'migrations')
  const existing = existsSync(folder)
    ? readdirSync(folder)
        .filter((file) => file.endsWith('.ts'))
        .map((file) => file.slice(0, -'.ts'.length))
        .find((file) => file.replace(/^\d{4}_\d{2}_\d{2}_\d{6}_/, '') === name)
    : undefined
  if (existing !== undefined && options.force !== true) {
    throw new Error(`A migration named ${name} already exists: database/migrations/${existing}.ts`)
  }

  let create = tables.create
  let table = tables.table
  if (create === undefined && table === undefined) {
    const guessed = guessTable(name)
    create = guessed?.create ? guessed.table : undefined
    table = guessed?.create === false ? guessed.table : undefined
  }
  const text =
    create !== undefined
      ? renderStub(options.appFolder, 'migration.create.stub', { table: create })
      : table !== undefined
        ? renderStub(options.appFolder, 'migration.update.stub', { table })
        : renderStub(options.appFolder, 'migration.stub', {})
  const fileName = existing ?? `${timestamp(options.now ?? new Date())}_${name}`
  return { file: join('database', 'migrations', `${fileName}.ts`), text }
}

/** Laravel's TableGuesser: `create_posts_table` creates `posts`; `add_x_to_posts_table` changes it. */
export function guessTable(name: string): { table: string; create: boolean } | undefined {
  for (const pattern of [/^create_(\w+)_table$/, /^create_(\w+)$/]) {
    const match = pattern.exec(name)
    if (match?.[1] !== undefined) return { table: match[1], create: true }
  }
  for (const pattern of [/_(?:to|from|in)_(\w+)_table$/, /_(?:to|from|in)_(\w+)$/]) {
    const match = pattern.exec(name)
    if (match?.[1] !== undefined) return { table: match[1], create: false }
  }
  return undefined
}

function timestamp(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}_${two(date.getMonth() + 1)}_${two(date.getDate())}_` +
    `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
  )
}

export interface MakeFileOptions extends MakeOptions {
  /** `PostSeeder`, or for a factory `PostFactory` (or `Post`). */
  readonly name: string
}

/** `marg make:seeder PostSeeder`: writes `database/seeders/PostSeeder.ts`. Returns the file path. */
export function makeSeeder(options: MakeFileOptions): string {
  requireApp(options.appFolder, 'make:seeder')
  const name = className(options.name, 'make:seeder', 'PostSeeder')
  const [written] = writeFiles(options, [
    {
      file: join('database', 'seeders', `${name}.ts`),
      text: renderStub(options.appFolder, 'seeder.stub', {}),
    },
  ])
  return written as string
}

/**
 * `marg make:factory PostFactory`: writes `database/factories/PostFactory.ts` for the model
 * `src/models/Post.ts`. Returns the file path.
 */
export function makeFactory(options: MakeFileOptions): string {
  requireApp(options.appFolder, 'make:factory')
  const name = className(options.name, 'make:factory', 'PostFactory')
  const model = name.replace(/Factory$/, '')
  if (model === '') throw new Error('Give the factory a model name, like PostFactory.')
  if (!existsSync(join(options.appFolder, 'src', 'models', `${model}.ts`))) {
    ;(options.log ?? console.log)(
      `Note: there is no model src/models/${model}.ts yet. The factory imports it from there.`,
    )
  }
  const [written] = writeFiles(options, [
    {
      file: join('database', 'factories', `${model}Factory.ts`),
      text: renderStub(options.appFolder, 'factory.stub', { model, table: tableForClass(model) }),
    },
  ])
  return written as string
}

// ----- Shared -----

function requireApp(appFolder: string, command: string) {
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error(`Run \`marg ${command}\` inside a Marg app (a folder with bootstrap/app.ts).`)
  }
}

/** `post`, `blog_post` or `BlogPost` → `BlogPost`; anything else is an error. */
function className(name: string, command: string, example: string) {
  const studly = name
    .trim()
    .split(/[-_]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
  if (!/^[A-Z][A-Za-z0-9]*$/.test(studly)) {
    throw new Error(`'${name}' cannot be a ${command} name. Use a class name, like ${example}.`)
  }
  return studly
}

function lowerFirst(name: string) {
  return camelCase(snakeCase(name))
}

/**
 * Writes the files, or none: when one is there already (and no `--force`), it stops before
 * writing anything, naming every such file.
 */
function writeFiles(
  options: MakeOptions,
  files: readonly PlannedFile[],
  messages: { created?: (file: string) => string } = {},
): string[] {
  const log = options.log ?? console.log
  const there = files.filter(({ file }) => existsSync(join(options.appFolder, file)))
  if (there.length > 0 && options.force !== true) {
    throw new Error(
      `${there.map(({ file }) => file).join(', ')} already ${there.length === 1 ? 'exists' : 'exist'}. ` +
        'Nothing was written. Add --force to write over it.',
    )
  }
  return files.map(({ file, text }) => {
    const path = join(options.appFolder, file)
    const replaced = existsSync(path)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    const shown = relative(options.appFolder, path)
    log(replaced ? `Replaced ${shown}` : (messages.created?.(shown) ?? `Created ${shown}`))
    return path
  })
}
