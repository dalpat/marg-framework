/** Parameters of controller methods that nothing fills stop start-up (they were `undefined`). */
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { InjectionError } from '../src/core/injection.js'
import { saveInjectionList } from '../src/core/read-source.js'
import { startApp } from '../src/core/start-app.js'
import {
  copyStarter,
  margPackage,
  removeFolders,
  requireBuiltMarg,
  runMarg,
  starter,
} from './cli-helpers.js'

const fixtures = join(import.meta.dirname, 'fixtures')
const quietly = { port: 0, logs: false } as const
const folders: string[] = []

beforeAll(requireBuiltMarg)
afterAll(() => removeFolders(folders))

/** A copy of a fixture app inside tests/, with the list `marg build` saves. */
function builtCopy(fixture: string) {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(fixtures, fixture), folder, { recursive: true })
  saveInjectionList({ directory: folder, extension: '.ts' })
  return folder
}

const mistakes = [
  'The app cannot start: Marg cannot fill 16 parameters.',
  "  - src/http/controllers/BrokenController.ts: BrokenController, parameter 'input': `PostInput` is an interface. Only classes can be injected; use @Inject(token) for interfaces.",
  ...[
    "interface, parameter 'input': `PostInput` is an interface, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Body()`.",
    "alias, parameter 'input': `PostData` is a type alias, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Query()`.",
    "object, parameter '{ title }': `{ title: string }` is an object type, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Body()`.",
    "value, parameter 'id': `string` does not say where the value comes from, so Marg can't fill it. Use Nest's `@Param('id')`.",
    "value, parameter 'page': `number` does not say where the value comes from, so Marg can't fill it. Use Nest's `@Param('id', ParseIntPipe)` for a part of the path, or Nest's `@Query('page', ParseIntPipe)`.",
    "path, parameter 'id': `string` does not say where the value comes from, so Marg can't fill it. Use Nest's `@Param('post')` for a part of the path, or Nest's `@Query('id')`.",
    "query, parameter 'page': `number` does not say where the value comes from, so Marg can't fill it. Use Nest's `@Query('page', ParseIntPipe)`.",
    "untyped, parameter 'input': it has no type, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Body()`.",
    "service, parameter 'posts': `PostService` is a class, but not a request class, so Marg can't fill it. A service goes in the constructor: `constructor(private posts: PostService) {}`. For input: use a request class (`marg make:request`), or Nest's `@Query()`.",
    "service, parameter 'moduleRef': `ModuleRef` is a class, but not a request class, so Marg can't fill it. A service goes in the constructor: `constructor(private moduleRef: ModuleRef) {}`. For input: use a request class (`marg make:request`), or Nest's `@Query()`.",
    "model, parameter 'post': `Post` is a model, so Marg binds it from the route parameter of the same name, but the route GET /api/model/:id has no :post. It has: id. Name the parameter `id: Post`, or rename the route parameter to :post.",
    "request, parameter 'request': `Request` is not a request class of your app, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Req()` for Express's request.",
    "request, parameter 'form': `FormRequest` is not a request class of your app, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Body()`.",
    "nullable, parameter 'input': `PostInput` is an interface, so Marg can't fill it. Use a request class (`marg make:request`), or Nest's `@Body()`.",
    "hidden, parameter 'request': `UpdatePostRequest` is a class in this file, but it is not exported. Add `export` in front of `class UpdatePostRequest`.",
  ].map(
    (problem) => `  - src/http/controllers/MistakesController.ts: MistakesController.${problem}`,
  ),
].join('\n')

test.each(['from the source', 'from the list marg build saved'])(
  'every parameter nothing fills stops start-up, in one list with the constructors: %s',
  async (from) => {
    const folder = from.includes('list')
      ? builtCopy('parameter-mistakes-app')
      : join(fixtures, 'parameter-mistakes-app')

    const error = await startApp(join(folder, 'bootstrap/app.ts'), quietly).catch((e) => e)

    expect(error).toBeInstanceOf(InjectionError)
    expect(error.message).toBe(mistakes)
  },
)

test.each(['from the source', 'from the list marg build saved'])(
  'no false alarms: %s',
  async (from) => {
    const folder = from.includes('list')
      ? builtCopy('parameters-app')
      : join(fixtures, 'parameters-app')
    const errors = vi.spyOn(process.stderr, 'write').mockReturnValue(true)

    const app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0 })
    try {
      const logged = errors.mock.calls.map(([line]) => String(line)).join('')
      errors.mockRestore()
      const send = async (method: string, path: string) => {
        const body = method === 'POST' ? JSON.stringify({ title: 'Hello' }) : null
        const response = await fetch(`${app.url}${path}`, {
          method,
          body,
          headers: { 'content-type': 'application/json' },
        })
        return response.json()
      }
      // Decorators (Nest's, the app's own) and a request class; `this` is no parameter.
      expect(await send('POST', '/api/store/7')).toEqual({
        id: '7',
        input: { title: 'Hello' },
        language: 'hi',
        title: 'Hello',
      })
      expect(await send('GET', '/api/inherited/7')).toEqual({ id: '7' })
      // Parameters that may be missing.
      expect(await send('GET', '/api/optional')).toEqual({ page: 1, rest: [] })
      expect(await send('GET', '/api/or-undefined')).toEqual({ search: 'undefined' })
      // Another library's parameter decorator, and a method decorator that gives the argument.
      expect(await send('GET', '/api/documented')).toEqual({ input: 'undefined' })
      expect(await send('GET', '/api/wrapped')).toEqual({ team: 'the team' })
      expect(await send('POST', '/api/overloaded/7')).toEqual({
        id: '7',
        input: { title: 'Hello' },
      })
      // Nest's own decorators: Nest's rules (and request classes work there too).
      expect(await send('GET', '/nest')).toEqual({ filter: 'undefined' })
      expect(await send('POST', '/nest')).toEqual({ title: 'Hello' })

      expect(logged).not.toContain('will be undefined')
    } finally {
      errors.mockRestore()
      await app.close()
    }
  },
)

test('a method whose parameters Marg cannot read stops start-up (it might take a request class)', async () => {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(fixtures, 'parameters-app'), folder, { recursive: true })
  writeFileSync(
    join(folder, 'routes/api.ts'),
    `import { Route } from 'marg/http'

/** Marg reads the classes in src/. It can't read this one. */
class UnreadableController {
  show(id: string) {
    return { id: String(id) }
  }
}

Route.get('/unreadable', [UnreadableController, 'show'])
`,
  )
  const error = await startApp(join(folder, 'bootstrap/app.ts'), quietly).catch((e) => e)
  expect(error).toBeInstanceOf(InjectionError)
  expect(error.message).toContain(
    'UnreadableController.show: Marg cannot read its parameters, and no Nest decorator fills ' +
      'number 1: it would be undefined. Export the class from a file in src/, or give the ' +
      'parameter a Nest decorator.',
  )
})

test('marg build fails on them, so they do not wait for production', { timeout: 120_000 }, () => {
  const app = copyStarter(folders)
  const controller = join(app, 'src/http/controllers/ProbeController.ts')
  const probe = (parameter: string) => `import { Body } from '@nestjs/common'

interface ProbeInput {
  title: string
}

export class ProbeController {
  store(${parameter}: ProbeInput) {
    return { input, body: Body.name }
  }
}
`
  mkdirSync(join(app, 'routes'), { recursive: true })
  writeFileSync(
    join(app, 'routes/web.ts'),
    `import { Route } from 'marg/http'
import { ProbeController } from '../src/http/controllers/ProbeController.js'

Route.post('/probe', [ProbeController, 'store'])
`,
  )
  writeFileSync(controller, probe('input'))
  const problem =
    "  - src/http/controllers/ProbeController.ts: ProbeController.store, parameter 'input': " +
    "`ProbeInput` is an interface, so Marg can't fill it. Use a request class " +
    "(`marg make:request`), or Nest's `@Body()`."

  const failed = runMarg(app, ['build'])
  expect(failed.status).toBe(1)
  expect(failed.stderr).toContain(
    `The app cannot start: Marg cannot fill a controller method parameter.\n${problem}\n`,
  )

  writeFileSync(controller, probe('@Body() input'))
  const built = runMarg(app, ['build'])
  expect(built.stderr).toBe('')
  expect(built.status).toBe(0)
})

test('marg build passes when it cannot check, and says so', { timeout: 120_000 }, () => {
  const app = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(app)
  cpSync(join(fixtures, 'parameters-app'), app, { recursive: true })
  cpSync(join(starter, 'tsconfig.json'), join(app, 'tsconfig.json'))
  mkdirSync(join(app, 'node_modules'))
  symlinkSync(margPackage, join(app, 'node_modules/marg'), 'dir')
  mkdirSync(join(app, 'config'))
  writeFileSync(join(app, 'config/index.ts'), "export { default as mail } from './mail.js'\n")
  writeFileSync(
    join(app, 'config/mail.ts'),
    `import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({ key: env.require('MAIL_KEY') }))
`,
  )

  const built = runMarg(app, ['build'])

  expect(built.stderr).toContain('Warning: Marg could not check the parameters')
  expect(built.stderr).toContain('MAIL_KEY is required')
  expect(built.status).toBe(0)
})
