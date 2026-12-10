import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { readInjectionList, saveInjectionList } from '../src/core/read-source.js'

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Writes files into a new folder and returns it. */
function writeApp(parent: string, files: Record<string, string>) {
  const folder = mkdtempSync(join(parent, 'marg-inject-'))
  folders.push(folder)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  return folder
}

test('marg build saves the list; production starts from it without loading the parser', async () => {
  // A copy inside tests/, so the copied app still finds @nestjs/* in node_modules.
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(import.meta.dirname, 'fixtures/app'), folder, { recursive: true })
  const code = { directory: folder, extension: '.ts' }

  const file = saveInjectionList(code)

  expect(file).toBe(join(folder, 'bootstrap/cache/injection.json'))
  const list = JSON.parse(readFileSync(file, 'utf8'))
  expect(list.classes).toContainEqual({
    file: 'src/http/controllers/PostController.ts',
    className: 'PostController',
    exportName: 'PostController',
    parameters: [
      { name: 'posts', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'mailer', file: 'src/services/Mailer.ts', exportName: 'default' },
      { name: 'moduleRef', package: '@nestjs/core', exportName: 'ModuleRef' },
    ],
  })

  // Start again from scratch, with the source reader and the parser made to fail if loaded.
  vi.resetModules()
  const loaded = vi.fn()
  vi.doMock('oxc-parser', () => {
    loaded('oxc-parser')
    throw new Error('oxc-parser must not be loaded')
  })
  vi.doMock('../src/core/read-source.js', () => {
    loaded('read-source')
    throw new Error('the source reader must not be loaded')
  })
  const { startApp } = await import('../src/core/start-app.js')

  const app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false })
  try {
    const response = await fetch(`${app.url}/api/posts`)
    expect(await response.json()).toMatchObject({ posts: [{ title: 'HELLO' }], hasModuleRef: true })
  } finally {
    await app.close()
  }
  expect(loaded).not.toHaveBeenCalled()
  vi.doUnmock('oxc-parser')
  vi.doUnmock('../src/core/read-source.js')
})

const servicesSource = {
  'package.json': '{ "type": "module" }',
  'src/services/PostService.ts': 'export class PostService {}',
  'src/services/Clock.ts': 'export class Clock {}',
  'src/services/index.ts': [
    "export * from './PostService.js'",
    "export { Clock as SystemClock } from './Clock.js'",
  ].join('\n'),
}

test('imports are followed: tsconfig paths, re-exports, namespaces, same-file classes', () => {
  const folder = writeApp(tmpdir(), {
    ...servicesSource,
    // Comments and trailing commas, as tsconfig files may have.
    'tsconfig.json': `{
      // the app's shortcuts
      "compilerOptions": { "rootDir": ".", "paths": { "@/*": ["./src/*"], }, },
    }`,
    'src/http/controllers/PostController.ts': `
      import type { PostService } from '@/services/PostService.js'
      import { SystemClock } from '../../services/index.js'
      import * as services from '../../services/index.js'
      import type { Nope } from '@/services/Nope.js'

      class Base {}
      export { Base as BaseHelper }

      export default class PostController {
        constructor(a: PostService, b: SystemClock, c: services.PostService, d: Base, e: Nope) {}
      }
    `,
  })
  const expected = {
    file: 'src/http/controllers/PostController.ts',
    className: 'PostController',
    exportName: 'default',
    parameters: [
      { name: 'a', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'b', file: 'src/services/Clock.ts', exportName: 'Clock' },
      { name: 'c', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'd', file: 'src/http/controllers/PostController.ts', exportName: 'BaseHelper' },
      {
        name: 'e',
        problem:
          "Marg can't follow the import of `Nope` from '@/services/Nope.js': there is no such file.",
      },
    ],
  }

  // Tests run the source; `marg serve` runs dist/ and finds the source through tsconfig rootDir.
  expect(readInjectionList({ directory: folder, extension: '.ts' }).classes).toEqual([expected])
  expect(readInjectionList({ directory: join(folder, 'dist'), extension: '.js' }).classes).toEqual([
    expected,
  ])
})

test('only exported classes with constructor parameters are listed', () => {
  const folder = writeApp(tmpdir(), {
    ...servicesSource,
    'src/models/Money.ts': `
      class Hidden { constructor(a: string) {} }
      export class Money { constructor(readonly amount: number) {} }
      export class Empty {}
    `,
  })

  const { classes } = readInjectionList({ directory: folder, extension: '.ts' })

  // Money is listed (with its problem), but Marg only reports it if something injects Money.
  expect(classes).toEqual([
    {
      file: 'src/models/Money.ts',
      className: 'Money',
      exportName: 'Money',
      parameters: [
        {
          name: 'amount',
          problem:
            '`number` is not a class. Only classes can be injected; use @Inject(token) for interfaces.',
        },
      ],
    },
  ])
})
