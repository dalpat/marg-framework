import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { loadConfig } from '../src/core/config.js'
import { DatabaseConfigError } from '../src/db/errors.js'
import { readConnectionSettings } from '../src/db/settings.js'

// The starter's own config/database.ts, as a new app gets it.
const starter = resolve(import.meta.dirname, '../../../starter')
const appFolder = '/srv/shop'

async function settingsFromEnv(variables: Record<string, string>) {
  const config = await loadConfig({ directory: starter, extension: '.ts' }, variables)
  return readConnectionSettings((config as { database?: unknown }).database, appFolder)
}

test('the default is SQLite in database/database.sqlite', async () => {
  expect(await settingsFromEnv({})).toEqual({
    connection: 'sqlite',
    driver: 'sqlite',
    fromUrl: false,
    file: join(appFolder, 'database/database.sqlite'),
    fileName: 'database/database.sqlite',
    foreignKeys: true,
  })
})

test("DB_CONNECTION switches the database, with Laravel's defaults for the parts", async () => {
  expect(await settingsFromEnv({ DB_CONNECTION: 'pgsql' })).toEqual({
    connection: 'pgsql',
    driver: 'pgsql',
    fromUrl: false,
    host: '127.0.0.1',
    port: 5432,
    database: 'marg',
    username: 'root',
    password: '',
  })
  expect(await settingsFromEnv({ DB_CONNECTION: 'mysql' })).toMatchObject({
    driver: 'mysql',
    port: 3306,
  })
  expect(await settingsFromEnv({ DB_CONNECTION: 'mariadb' })).toMatchObject({
    driver: 'mariadb',
    port: 3306,
  })
})

test('the DB_* parts', async () => {
  expect(
    await settingsFromEnv({
      DB_CONNECTION: 'pgsql',
      DB_HOST: 'db.internal',
      DB_PORT: '6543',
      DB_DATABASE: 'shop',
      DB_USERNAME: 'shop_user',
      DB_PASSWORD: 'p@ss',
    }),
  ).toEqual({
    connection: 'pgsql',
    driver: 'pgsql',
    fromUrl: false,
    host: 'db.internal',
    port: 6543,
    database: 'shop',
    username: 'shop_user',
    password: 'p@ss',
  })
})

test('DATABASE_URL wins over the DB_* parts; parts it leaves out come from DB_*', async () => {
  const parts = {
    DB_CONNECTION: 'pgsql',
    DB_HOST: 'db.internal',
    DB_PORT: '6543',
    DB_DATABASE: 'shop',
    DB_USERNAME: 'shop_user',
    DB_PASSWORD: 'parts-password',
  }
  expect(
    await settingsFromEnv({
      ...parts,
      DATABASE_URL: 'postgres://url_user:p%40ss%3Aword@pg.example.com:5433/url_db',
    }),
  ).toEqual({
    connection: 'pgsql',
    driver: 'pgsql',
    fromUrl: true,
    host: 'pg.example.com',
    port: 5433,
    database: 'url_db',
    username: 'url_user',
    password: 'p@ss:word',
  })
  expect(
    await settingsFromEnv({ ...parts, DATABASE_URL: 'postgresql://pg.example.com/url_db' }),
  ).toMatchObject({
    host: 'pg.example.com',
    port: 6543,
    database: 'url_db',
    username: 'shop_user',
    password: 'parts-password',
  })
})

test("DATABASE_URL's scheme decides the driver, like Laravel", async () => {
  expect(await settingsFromEnv({ DATABASE_URL: 'mysql://root@127.0.0.1/shop' })).toMatchObject({
    connection: 'sqlite',
    driver: 'mysql',
    port: 3306,
    database: 'shop',
  })
  expect(
    await settingsFromEnv({ DATABASE_URL: 'mariadb://root:secret@10.0.0.5:3307/shop' }),
  ).toMatchObject({ driver: 'mariadb', host: '10.0.0.5', port: 3307 })
  expect(await settingsFromEnv({ DATABASE_URL: 'sqlite:storage/app.sqlite' })).toMatchObject({
    driver: 'sqlite',
    file: join(appFolder, 'storage/app.sqlite'),
    fileName: 'storage/app.sqlite',
  })
  expect(await settingsFromEnv({ DATABASE_URL: 'sqlite:///var/data/app.sqlite' })).toMatchObject({
    file: '/var/data/app.sqlite',
    fileName: '/var/data/app.sqlite',
  })
  expect(await settingsFromEnv({ DATABASE_URL: 'sqlite::memory:' })).toMatchObject({
    file: ':memory:',
  })
})

test('bad values give clear errors, and never show the password', async () => {
  await expect(settingsFromEnv({ DB_CONNECTION: 'postgres' })).rejects.toThrow(
    "DB_CONNECTION is 'postgres', but config/database.ts has no connection with that name. " +
      'Use one of: sqlite, pgsql, mysql, mariadb',
  )
  const badUrl = settingsFromEnv({ DATABASE_URL: 'oracle://admin:hunter2@db/shop' })
  await expect(badUrl).rejects.toThrow(DatabaseConfigError)
  await expect(badUrl).rejects.toThrow("got 'oracle://admin:***@db/shop'")
  await expect(settingsFromEnv({ DB_CONNECTION: 'pgsql', DB_PORT: '99999' })).rejects.toThrow(
    'DB_PORT must be a port number from 1 to 65535, got 99999',
  )
  expect(() => readConnectionSettings(undefined, appFolder)).toThrow(
    'The app has no config/database.ts',
  )
})
