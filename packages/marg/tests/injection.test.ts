import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { type RunningApp, startApp } from '../src/core/index.js'
import { InjectionError } from '../src/core/injection.js'
import { GreetingModule } from './fixtures/app/src/greetings/GreetingModule.js'
import { GreetingService } from './fixtures/app/src/greetings/GreetingService.js'
import { PlainController } from './fixtures/app/src/http/controllers/PlainController.js'
import { PostController } from './fixtures/app/src/http/controllers/PostController.js'
import { Clock } from './fixtures/app/src/services/Clock.js'
import { PostService } from './fixtures/app/src/services/PostService.js'

const fixtures = join(import.meta.dirname, 'fixtures')
const quietly = { port: 0, logs: false } as const

let app: RunningApp

beforeAll(async () => {
  app = await startApp(join(fixtures, 'app/bootstrap/app.ts'), quietly)
})

afterAll(async () => {
  await app.close()
})

test('a plain controller gets its services: no @Injectable(), no module, no providers list', async () => {
  const response = await fetch(`${app.url}/api/posts`)

  expect(await response.json()).toEqual({
    // PostController -> PostService (import type) -> Clock and TitleFormatter (same file)
    posts: [{ id: 1, title: 'HELLO', fetchedOn: '2026-12-10' }],
    // a default export
    mail: 'mail to ana@example.test',
    // a class from a package (@nestjs/core)
    hasModuleRef: true,
  })
})

test('app classes a controller needs are registered automatically, once', () => {
  const controller = app.nest.get(PostController, { strict: false })
  const posts = app.nest.get(PostService, { strict: false })

  expect(controller.posts).toBe(posts)
  expect(posts.clock).toBeInstanceOf(Clock)
  expect(app.nest.get(Clock, { strict: false })).toBe(posts.clock)
})

test('a class an imported Nest module exports is used from that module, not registered again', () => {
  const controller = app.nest.get(PlainController, { strict: false })
  const fromModule = app.nest.select(GreetingModule).get(GreetingService)

  expect(controller.greetings).toBe(fromModule)
})

test('a class with @Injectable() keeps working, also with import type', async () => {
  const response = await fetch(`${app.url}/api/greetings/Asha`)

  expect(await response.json()).toEqual({ greeting: 'Hello, Asha!' })
})

test('parameters Marg cannot inject stop the app with one error that lists every problem', async () => {
  const starting = startApp(join(fixtures, 'injection-mistakes-app/bootstrap/app.ts'), quietly)
  const where = 'src/http/controllers/BrokenController.ts: BrokenController, parameter'
  const onlyClasses = 'Only classes can be injected; use @Inject(token) for interfaces.'

  await expect(starting).rejects.toThrow(InjectionError)
  await expect(starting).rejects.toThrow(
    [
      'The app cannot start: Marg cannot inject 8 constructor parameters.',
      `  - ${where} 'logger': \`Logger\` is an interface. ${onlyClasses}`,
      `  - ${where} 'settings': \`Settings\` is a type alias. ${onlyClasses}`,
      `  - ${where} 'anything': it has no type. Give it a class type, like \`anything: PostService\`.`,
      `  - ${where} 'clock': \`Clock | null\` is a union. Use one class type (not \`Foo | null\`).`,
      `  - ${where} 'helper': \`Helper\` is a class in this file, but it is not exported. ` +
        'Add `export` in front of `class Helper`.',
      `  - ${where} 'missing': Marg can't follow the import of \`Missing\` from ` +
        "'../../services/Missing.js': there is no such file.",
      `  - ${where} 'app': \`INestApplication\` from '@nestjs/common' is not a class ` +
        `(an interface or a type?). ${onlyClasses}`,
      "  - src/http/controllers/SecretController.ts: SecretController, parameter 'secrets': " +
        'SecretService is provided by SecretModule, which does not export it. ' +
        'Add SecretService to `exports` in SecretModule.',
    ].join('\n'),
  )
})
