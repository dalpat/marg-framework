import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createNewApp } from '../src/cli/new-app.js'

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
