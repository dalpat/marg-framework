import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import {
  authScaffoldFiles,
  createNewApp,
  frontendFiles,
  frontendPackages,
  margDependencySpec,
  type NewAppAuth,
  type NewAppFrontend,
} from '../src/cli/new-app.js'
import { findTypeScriptCompiler } from '../src/cli/serve.js'
import { renderRouteTypes } from '../src/core/route-types-file.js'

let parentFolder: string | undefined

afterEach(() => {
  if (parentFolder) rmSync(parentFolder, { recursive: true, force: true })
})

function makeParentFolder() {
  parentFolder = mkdtempSync(join(tmpdir(), 'marg-new-'))
  return parentFolder
}

test('marg new creates the app from the starter', () => {
  const appFolder = createNewApp({
    name: 'my-app',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    log: () => {},
  })

  for (const file of [
    'package.json',
    'tsconfig.json',
    'bootstrap/app.ts',
    'routes/api.ts',
    'config/app.ts',
    'config/index.ts',
    'config/database.ts',
    'database/migrations/0001_01_01_000000_create_users_table.ts',
    'database/types.ts',
    'src/http/controllers/HelloController.ts',
    '.env.example',
    '.env',
    '.gitignore',
    'AGENTS.md',
    'CLAUDE.md',
  ]) {
    expect(existsSync(join(appFolder, file)), file).toBe(true)
  }
  expect(readFileSync(join(appFolder, 'CLAUDE.md'), 'utf8').trim()).toBe('@AGENTS.md')
  expect(readFileSync(join(appFolder, '.env'), 'utf8')).toContain('PORT=3000')
  expect(readFileSync(join(appFolder, '.env'), 'utf8')).toContain('APP_NAME=Marg')
  expect(readFileSync(join(appFolder, '.env'), 'utf8')).toContain(
    'DB_CONNECTION=sqlite\n# DB_HOST=',
  )
  expect(readFileSync(join(appFolder, '.gitignore'), 'utf8')).toContain('*.sqlite\n')

  const packageJson = JSON.parse(readFileSync(join(appFolder, 'package.json'), 'utf8'))
  expect(packageJson.name).toBe('my-app')
  // Run from the Marg repo, the new app links to the local marg package.
  expect(packageJson.dependencies.marg).toMatch(/^(link|file):/)
  expect(packageJson.dependencies.marg).toContain(resolve(import.meta.dirname, '..'))
})

test("an app made by an installed marg depends on '^<version>'", () => {
  const base = { packageManager: 'pnpm', version: '0.1.0' } as const
  // Installed from npm: the app gets the same minor line (0.x: ^0.1.0 is >=0.1.0 <0.2.0).
  expect(margDependencySpec({ ...base, fromRepo: false })).toBe('^0.1.0')
  // From the Marg repo: a link to the local package.
  expect(margDependencySpec({ ...base, fromRepo: true })).toMatch(/^link:/)
  expect(margDependencySpec({ ...base, fromRepo: true, packageManager: 'npm' })).toMatch(/^file:/)
  // MARG_PACKAGE_SPEC (release checks: a packed tarball) wins.
  const tarball = 'file:/tmp/marg-0.1.0.tgz'
  expect(margDependencySpec({ ...base, fromRepo: false, packageSpec: tarball })).toBe(tarball)
  expect(margDependencySpec({ ...base, fromRepo: true, packageSpec: '' })).toMatch(/^link:/)
})

test('an app whose marg comes from a URL (the installer, before npm) lets npm 12 fetch it', () => {
  const url = 'https://github.com/dalpat/marg-framework/releases/download/v0.1.0/marg-0.1.0.tgz'
  const before = process.env.MARG_PACKAGE_SPEC
  process.env.MARG_PACKAGE_SPEC = url
  try {
    const appFolder = createNewApp({
      name: 'from-url',
      parentFolder: makeParentFolder(),
      git: false,
      install: false,
      log: () => {},
    })
    const packageJson = JSON.parse(readFileSync(join(appFolder, 'package.json'), 'utf8'))
    expect(packageJson.dependencies.marg).toBe(url)
    expect(readFileSync(join(appFolder, '.npmrc'), 'utf8')).toContain('allow-remote=root')
  } finally {
    if (before === undefined) delete process.env.MARG_PACKAGE_SPEC
    else process.env.MARG_PACKAGE_SPEC = before
  }
})

test('marg new refuses a folder that is not empty', () => {
  const options = {
    name: 'my-app',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    log: () => {},
  }
  createNewApp(options)

  expect(() => createNewApp(options)).toThrow(/already exists/)
})

test('marg new refuses a bad app name', () => {
  const options = { name: 'My App', parentFolder: makeParentFolder(), git: false, install: false }

  expect(() => createNewApp({ ...options, log: () => {} })).toThrow(/cannot be an app name/)
})

test('marg new --database=pgsql switches .env to PostgreSQL, with the app name as the database', () => {
  const appFolder = createNewApp({
    name: 'my-shop',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    database: 'pgsql',
    log: () => {},
  })

  const expected = [
    'DB_CONNECTION=pgsql',
    'DB_HOST=127.0.0.1',
    'DB_PORT=5432',
    'DB_DATABASE=my_shop',
    'DB_USERNAME=root',
    'DB_PASSWORD=',
    '# DATABASE_URL=',
  ].join('\n')
  expect(readFileSync(join(appFolder, '.env'), 'utf8')).toContain(expected)
  expect(readFileSync(join(appFolder, '.env.example'), 'utf8')).toContain(expected)
})

test('marg new --database=mysql uses port 3306', () => {
  const appFolder = createNewApp({
    name: 'shop',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    database: 'mysql',
    log: () => {},
  })

  const env = readFileSync(join(appFolder, '.env'), 'utf8')
  expect(env).toContain('DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nDB_PORT=3306\nDB_DATABASE=shop')
})

test('marg new gives the app its own APP_KEY in .env (not in .env.example)', () => {
  const parent = makeParentFolder()
  const first = createNewApp({
    name: 'one',
    parentFolder: parent,
    git: false,
    install: false,
    log: () => {},
  })
  const second = createNewApp({
    name: 'two',
    parentFolder: parent,
    git: false,
    install: false,
    log: () => {},
  })
  const keyOf = (folder: string) =>
    /^APP_KEY=(.*)$/m.exec(readFileSync(join(folder, '.env'), 'utf8'))?.[1]
  expect(keyOf(first)).toMatch(/^base64:\S{44}$/)
  expect(keyOf(second)).not.toBe(keyOf(first))
  expect(readFileSync(join(first, '.env.example'), 'utf8')).toContain('\nAPP_KEY=\n')
})

test('marg new (--auth=api, the default) adds the auth endpoints as app code', () => {
  const appFolder = createNewApp({
    name: 'api-app',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    log: () => {},
  })
  for (const file of [
    ...authScaffoldFiles,
    'config/session.ts',
    'database/migrations/0001_01_01_000001_create_cache_table.ts',
    'database/migrations/0001_01_01_000002_create_personal_access_tokens_table.ts',
  ]) {
    expect(existsSync(join(appFolder, file)), file).toBe(true)
  }
  const routes = readFileSync(join(appFolder, 'routes/api.ts'), 'utf8')
  expect(routes).toContain("Route.post('/login', [AuthController, 'login'])")
  expect(routes).toContain("Route.group({ middleware: ['auth'] }, () => {")
})

test('marg new --auth=none keeps the core (user model, migrations, sessions), not the endpoints', () => {
  const appFolder = createNewApp({
    name: 'core-app',
    parentFolder: makeParentFolder(),
    git: false,
    install: false,
    auth: 'none',
    log: () => {},
  })
  for (const file of authScaffoldFiles) expect(existsSync(join(appFolder, file)), file).toBe(false)
  expect(existsSync(join(appFolder, 'src/http/requests'))).toBe(false)
  expect(readdirSync(join(appFolder, 'src/http/controllers'))).toEqual(['HelloController.ts'])
  expect(
    readFileSync(join(appFolder, 'routes/api.ts'), 'utf8'),
  ).toBe(`import { Route } from 'marg/http'
import { HelloController } from '../src/http/controllers/HelloController.js'

Route.get('/hello', [HelloController, 'index'])
`)
  // No named routes left: routes/types.ts says so (the starter's names the auth routes).
  expect(readFileSync(join(appFolder, 'routes/types.ts'), 'utf8')).toBe(renderRouteTypes([]))
  for (const file of [
    'src/models/User.ts',
    'config/session.ts',
    'database/migrations/0001_01_01_000000_create_users_table.ts',
    'database/migrations/0001_01_01_000002_create_personal_access_tokens_table.ts',
  ]) {
    expect(existsSync(join(appFolder, file)), file).toBe(true)
  }
})

describe('marg new --frontend', () => {
  const frontendStarterFiles = [
    'vite.config.ts',
    'resources/views/app.html',
    'resources/js/main.tsx',
    'resources/js/App.tsx',
    'resources/js/lib/api.ts',
    'resources/js/tsconfig.json',
    'resources/css/app.css',
  ]

  function newApp(frontend: NewAppFrontend, auth: NewAppAuth) {
    return createNewApp({
      name: `${frontend}-${auth}`,
      parentFolder: makeParentFolder(),
      git: false,
      install: false,
      frontend,
      auth,
      log: () => {},
    })
  }

  function packageJsonOf(appFolder: string) {
    return JSON.parse(readFileSync(join(appFolder, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
  }

  test.each(['api', 'none'] as const)(
    'react (the default), --auth=%s: the React starter',
    (auth) => {
      const appFolder = newApp('react', auth)

      for (const file of [...frontendStarterFiles, 'biome.json']) {
        expect(existsSync(join(appFolder, file)), file).toBe(true)
      }
      const { scripts, dependencies, devDependencies } = packageJsonOf(appFolder)
      expect(scripts).toMatchObject({
        dev: 'marg dev',
        build: 'marg build',
        start: 'marg start',
        test: 'marg test',
        check:
          'biome check . && marg db:types --check && marg route:types --check && tsc --noEmit && tsc --noEmit --project tests && tsc --noEmit --project resources/js',
        'check:fix': 'biome check --write .',
      })
      for (const name of frontendPackages) {
        expect(dependencies[name] ?? devDependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/)
      }
      expect(readFileSync(join(appFolder, '.gitignore'), 'utf8')).toContain('public/build/')
      expect(readFileSync(join(appFolder, 'AGENTS.md'), 'utf8')).toContain('## Frontend')

      // The page shows the user only when the auth endpoints are there.
      const page = readFileSync(join(appFolder, 'resources/js/App.tsx'), 'utf8')
      expect(page.includes("api<User>('/api/user')")).toBe(auth === 'api')
      expect(page).toContain("api<{ message: string }>('/api/hello')")
      if (auth === 'none') {
        expect(page).not.toMatch(/ApiError|User\b|setUser/)
      }
    },
  )

  test.each(['api', 'none'] as const)('none, --auth=%s: an API-only app', (auth) => {
    const appFolder = newApp('none', auth)

    for (const file of frontendFiles) expect(existsSync(join(appFolder, file)), file).toBe(false)
    expect(existsSync(join(appFolder, 'biome.json'))).toBe(true)
    expect(existsSync(join(appFolder, 'src/http/controllers/AuthController.ts'))).toBe(
      auth === 'api',
    )
    const { scripts, dependencies, devDependencies } = packageJsonOf(appFolder)
    expect(scripts.check).toBe(
      'biome check . && marg db:types --check && marg route:types --check && tsc --noEmit && tsc --noEmit --project tests',
    )
    for (const name of frontendPackages) {
      expect(dependencies[name] ?? devDependencies[name], name).toBeUndefined()
    }
    expect(devDependencies['@biomejs/biome']).toBeDefined()
    const agents = readFileSync(join(appFolder, 'AGENTS.md'), 'utf8')
    expect(agents).not.toContain('## Frontend')
    expect(agents).not.toContain('resources/')
    expect(agents).toContain('## Rules')
    expect(agents).toContain('## Testing')
    expect(existsSync(join(appFolder, 'tests/feature/auth.test.ts'))).toBe(auth === 'api')
    expect(existsSync(join(appFolder, 'tests/feature/hello.test.ts'))).toBe(true)
    expect(existsSync(join(appFolder, 'vitest.config.ts'))).toBe(true)
    expect(devDependencies.vitest).toMatch(/^\d+\.\d+\.\d+$/)
  })

  test('the backend and the frontend each have their own tsconfig and files', () => {
    const appFolder = newApp('react', 'api')
    const filesOf = (project: string) => {
      const result = spawnSync(
        process.execPath,
        [findTypeScriptCompiler(import.meta.dirname), '--project', project, '--listFilesOnly'],
        { cwd: appFolder, encoding: 'utf8' },
      )
      // The packages are not installed, so only the app's own files are listed (with errors).
      return result.stdout
        .split('\n')
        .filter((file) => file.startsWith(appFolder))
        .map((file) => relative(appFolder, file))
        .sort()
    }

    const backend = filesOf('tsconfig.json')
    expect(backend).toContain('routes/api.ts')
    expect(
      backend.filter((file) => file.startsWith('resources/') || file.startsWith('vite')),
    ).toEqual([])
    expect(filesOf('resources/js')).toEqual([
      'resources/js/App.tsx',
      'resources/js/lib/api.ts',
      'resources/js/main.tsx',
      'vite.config.ts',
    ])
  })
})
