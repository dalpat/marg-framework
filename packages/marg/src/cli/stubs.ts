/**
 * The templates every `make:` command writes from, in one place. `marg stub:publish` copies them
 * to the app's `stubs/` folder; from then on the `make:` commands use the app's copy (like
 * Laravel's `stub:publish`), so a team can change its house style.
 *
 * Placeholders look like `{{ model }}`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const model = `import { Model } from 'marg/orm'

export class {{ class }} extends Model<'{{ table }}'> {
  //
}
`

const modelWithPolicy = `import { Model } from 'marg/orm'
import type { {{ policy }} } from '../policies/{{ policy }}.js'

export class {{ class }} extends Model<'{{ table }}', {{ policy }}> {
  //
}
`

const controller = `export class {{ class }} {
  //
}
`

const apiController = `import { HttpCode, Param } from '@nestjs/common'

export class {{ class }} {
  /** GET /api/{{ path }} */
  index() {
    return []
  }

  /** POST /api/{{ path }} */
  store() {
    return {}
  }

  /** GET /api/{{ path }}/:{{ parameter }} */
  show(@Param('{{ parameter }}') id: string) {
    return { id }
  }

  /** PUT or PATCH /api/{{ path }}/:{{ parameter }} */
  update(@Param('{{ parameter }}') id: string) {
    return { id }
  }

  /** DELETE /api/{{ path }}/:{{ parameter }} (204: the answer has no body) */
  @HttpCode(204)
  destroy(@Param('{{ parameter }}') _id: string) {
    // Delete it here.
  }
}
`

const resourceController = `import { HttpCode, Param } from '@nestjs/common'

export class {{ class }} {
  /** GET /api/{{ path }} */
  index() {
    return []
  }

  /** GET /api/{{ path }}/create: what a form for a new one needs (defaults, choices) */
  create() {
    return {}
  }

  /** POST /api/{{ path }} */
  store() {
    return {}
  }

  /** GET /api/{{ path }}/:{{ parameter }} */
  show(@Param('{{ parameter }}') id: string) {
    return { id }
  }

  /** GET /api/{{ path }}/:{{ parameter }}/edit: what a form to change it needs (its values, choices) */
  edit(@Param('{{ parameter }}') id: string) {
    return { id }
  }

  /** PUT or PATCH /api/{{ path }}/:{{ parameter }} */
  update(@Param('{{ parameter }}') id: string) {
    return { id }
  }

  /** DELETE /api/{{ path }}/:{{ parameter }} (204: the answer has no body) */
  @HttpCode(204)
  destroy(@Param('{{ parameter }}') _id: string) {
    // Delete it here.
  }
}
`

const modelApiController = `import { HttpCode } from '@nestjs/common'
import { authorize } from 'marg/auth'
import { {{ model }} } from '../../models/{{ model }}.js'
import type { {{ storeRequest }} } from '../requests/{{ storeRequest }}.js'
import type { {{ updateRequest }} } from '../requests/{{ updateRequest }}.js'

export class {{ class }} {
  /** GET /api/{{ path }} */
  async index() {
    await authorize('viewAny', {{ model }})
    return {{ model }}.query().paginate(15)
  }

  /** POST /api/{{ path }} ({{ storeRequest }} checks the policy) */
  store(request: {{ storeRequest }}) {
    return {{ model }}.create(request.validated())
  }

  /** GET /api/{{ path }}/:{{ parameter }} (Marg finds the {{ model }}, or answers 404) */
  async show({{ parameter }}: {{ model }}) {
    await authorize('view', {{ parameter }})
    return {{ parameter }}
  }

  /** PUT or PATCH /api/{{ path }}/:{{ parameter }} ({{ updateRequest }} checks the policy) */
  update({{ parameter }}: {{ model }}, request: {{ updateRequest }}) {
    return {{ parameter }}.update(request.validated())
  }

  /** DELETE /api/{{ path }}/:{{ parameter }} */
  @HttpCode(204)
  async destroy({{ parameter }}: {{ model }}) {
    await authorize('delete', {{ parameter }})
    await {{ parameter }}.delete()
  }
}
`

const nestedModelApiController = `import { HttpCode } from '@nestjs/common'
import { authorize } from 'marg/auth'
import { {{ model }} } from '../../models/{{ model }}.js'
import type { {{ parentModel }} } from '../../models/{{ parentModel }}.js'
import type { {{ storeRequest }} } from '../requests/{{ storeRequest }}.js'
import type { {{ updateRequest }} } from '../requests/{{ updateRequest }}.js'

export class {{ class }} {
  /** GET /api/{{ parentPath }}/:{{ parentParameter }}/{{ path }} */
  async index({{ parentParameter }}: {{ parentModel }}) {
    await authorize('viewAny', {{ model }})
    return {{ parentParameter }}.{{ relation }}().paginate(15)
  }

  /** POST /api/{{ parentPath }}/:{{ parentParameter }}/{{ path }} ({{ storeRequest }} checks the policy) */
  store({{ parentParameter }}: {{ parentModel }}, request: {{ storeRequest }}) {
    return {{ parentParameter }}.{{ relation }}().create(request.validated())
  }

  /** GET /api/{{ parentPath }}/:{{ parentParameter }}/{{ path }}/:{{ parameter }} (Marg finds the {{ model }} of the {{ parentParameter }}, or answers 404) */
  async show({{ parameter }}: {{ model }}) {
    await authorize('view', {{ parameter }})
    return {{ parameter }}
  }

  /** PUT or PATCH /api/{{ parentPath }}/:{{ parentParameter }}/{{ path }}/:{{ parameter }} ({{ updateRequest }} checks the policy) */
  update({{ parameter }}: {{ model }}, request: {{ updateRequest }}) {
    return {{ parameter }}.update(request.validated())
  }

  /** DELETE /api/{{ parentPath }}/:{{ parentParameter }}/{{ path }}/:{{ parameter }} */
  @HttpCode(204)
  async destroy({{ parameter }}: {{ model }}) {
    await authorize('delete', {{ parameter }})
    await {{ parameter }}.delete()
  }
}
`

const request = `import { FormRequest } from 'marg/http'

export class {{ class }} extends FormRequest {
  authorize() {
    // Who may send it? allowEveryone(), authenticated() (from marg/http) or this.can(…).
    return false
  }

  rules() {
    return {
      // title: rule.string().required().max(255), (rule is from marg/validation)
    }
  }
}
`

const storeRequest = `import { FormRequest } from 'marg/http'
import { {{ model }} } from '../../models/{{ model }}.js'

export class {{ class }} extends FormRequest {
  authorize() {
    return this.inspect('create', {{ model }})
  }

  rules() {
    return {
      // title: rule.string().required().max(255), (rule is from marg/validation)
    }
  }
}
`

const updateRequest = `import { FormRequest } from 'marg/http'

export class {{ class }} extends FormRequest {
  authorize() {
    // this.route('{{ parameter }}'): the {{ model }} of the URL, the one the controller gets. inspect() keeps
    // the policy's own message (or 404), like authorize() in the controller.
    return this.inspect('update', this.route('{{ parameter }}'))
  }

  rules() {
    return {
      // title: rule.string().required().sometimes().max(255), (rule is from marg/validation)
    }
  }
}
`

const middleware = `import type { Next, Request } from 'marg/http'

export class {{ class }} {
  async handle(_request: Request, next: Next) {
    // Before the controller. To stop here: abort(403), or return response({ … }, 503).
    const response = await next()
    // After the controller: change the response, like response.header('X-Name', 'value').
    return response
  }
}
`

const policy = `export class {{ class }} {
  // One method per action; return true to allow. For example:
  //   update(user: User, post: Post) { return post.userId === user.id }
  // Then name it in the model's extends line: class Post extends Model<'posts', {{ class }}>
}
`

const modelPolicy = `import type { {{ model }} } from '../models/{{ model }}.js'
import type { User } from '../models/User.js'

/**
 * Who may do what with {{ plural }}. Everything is denied until you write the rule: return true
 * to allow (and drop the _ from the names you use). Guests too: \`user: User | null\`.
 */
export class {{ class }} {
  viewAny(_user: User) {
    return false
  }

  view(_user: User, _{{ variable }}: {{ model }}) {
    return false
  }

  create(_user: User) {
    return false
  }

  update(_user: User, _{{ variable }}: {{ model }}) {
    return false
  }

  delete(_user: User, _{{ variable }}: {{ model }}) {
    return false
  }
}
`

const featureTest = `import { test } from 'marg/testing'

test('{{ description }}', async ({ app }) => {
  const response = await app.getJson('/api/hello')

  response.assertOk()
})
`

const unitTest = `import { expect, test } from 'marg/testing'

test('{{ description }}', () => {
  expect(true).toBe(true)
})
`

const consoleCommand = `import { command } from 'marg/console'

export default command('{{ command }}', {
  description: '{{ description }}',
  // arguments: { post: argument.number().required() },
  // options: { days: option.number().default(30) },
  async handle(_input, console) {
    console.success('{{ command }}: done')
  },
})
`

const createMigration = `import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('{{ table }}', (table) => {
      table.id()
      table.timestamps()
    }),

  down: (schema) => schema.dropIfExists('{{ table }}'),
})
`

const updateMigration = `import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.table('{{ table }}', (table) => {
      //
    }),

  down: (schema) =>
    schema.table('{{ table }}', (table) => {
      //
    }),
})
`

const blankMigration = `import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    //
  },

  down: async (schema) => {
    //
  },
})
`

const seeder = `import { seeder } from 'marg/orm'

export default seeder(async () => {
  //
})
`

const factory = `import { factory } from 'marg/orm'
import { {{ model }} } from '../../src/models/{{ model }}.js'

const {{ model }}Factory = factory({{ model }}, (fake) => ({
  //
}))

export default {{ model }}Factory

// Lets \`{{ model }}.factory()\` know this factory's states.
declare module 'marg/orm' {
  interface ModelFactories {
    {{ table }}: typeof {{ model }}Factory
  }
}
`

/** Every template, by its file name in `stubs/`. */
export const stubs = {
  'model.stub': model,
  'model.policy.stub': modelWithPolicy,
  'controller.stub': controller,
  'controller.api.stub': apiController,
  'controller.resource.stub': resourceController,
  'controller.model.api.stub': modelApiController,
  'controller.model.api.nested.stub': nestedModelApiController,
  'request.stub': request,
  'request.store.stub': storeRequest,
  'request.update.stub': updateRequest,
  'middleware.stub': middleware,
  'policy.stub': policy,
  'policy.model.stub': modelPolicy,
  'test.stub': featureTest,
  'test.unit.stub': unitTest,
  'command.stub': consoleCommand,
  'migration.stub': blankMigration,
  'migration.create.stub': createMigration,
  'migration.update.stub': updateMigration,
  'seeder.stub': seeder,
  'factory.stub': factory,
} as const satisfies Record<string, string>

export type StubName = keyof typeof stubs

/** The folder `marg stub:publish` writes to, in the app. */
export const stubFolder = 'stubs'

/**
 * The text of a template with its placeholders filled. The app's own copy (`stubs/<name>`) wins
 * over Marg's. Imports at the top are put in Biome's order (and doubles removed), so the file
 * passes `pnpm check` whatever the names are.
 */
export function renderStub(
  appFolder: string,
  name: StubName,
  values: Readonly<Record<string, string>>,
): string {
  const appStub = join(appFolder, stubFolder, name)
  const template = existsSync(appStub) ? readFileSync(appStub, 'utf8') : stubs[name]
  const text = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, key: string) => {
    const value = values[key]
    if (value === undefined) {
      throw new Error(`${appStub}: unknown placeholder ${placeholder}.`)
    }
    return value
  })
  return sortImports(text)
}

export interface PublishStubsOptions {
  readonly appFolder: string
  /** Write over stubs that are there already. */
  readonly force?: boolean
  readonly log?: (line: string) => void
}

/** `marg stub:publish`: copies every template to `stubs/`. Returns the exit code. */
export function publishStubs(options: PublishStubsOptions): number {
  const log = options.log ?? console.log
  if (!existsSync(join(options.appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run `marg stub:publish` inside a Marg app (a folder with bootstrap/app.ts).')
  }
  const folder = join(options.appFolder, stubFolder)
  mkdirSync(folder, { recursive: true })
  let written = 0
  let kept = 0
  for (const [name, text] of Object.entries(stubs)) {
    const file = join(folder, name)
    if (existsSync(file) && options.force !== true) {
      kept++
      continue
    }
    writeFileSync(file, text)
    written++
  }
  log(`Published ${written} stubs to ${stubFolder}/. The make: commands use them from now on.`)
  if (kept > 0) log(`Kept ${kept} stubs that were there already (--force writes over them).`)
  return 0
}

/**
 * Sorts the one-line imports at the top of a file like Biome does (packages, then relative
 * paths: farther first, then by name) and removes doubles.
 */
export function sortImports(text: string) {
  const lines = text.split('\n')
  let end = 0
  while (end < lines.length && /^import .* from '[^']+'$/.test(lines[end] ?? '')) end++
  if (end < 2) return text
  const source = (line: string) => /from '([^']+)'$/.exec(line)?.[1] ?? ''
  const rank = (path: string) => {
    if (path.startsWith('node:')) return [0, 0] as const
    if (!path.startsWith('.')) return [1, 0] as const
    const ups = path.match(/\.\.\//g)?.length ?? 0
    return [2, -ups] as const
  }
  const imports = [...new Set(lines.slice(0, end))].sort((a, b) => {
    const [groupA, distanceA] = rank(source(a))
    const [groupB, distanceB] = rank(source(b))
    return groupA - groupB || distanceA - distanceB || (source(a) < source(b) ? -1 : 1)
  })
  return [...imports, ...lines.slice(end)].join('\n')
}
