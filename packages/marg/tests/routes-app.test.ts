/**
 * Named routes and resources in a running app (fixtures/routes-app): every resource route answers,
 * PUT and PATCH reach `update`, middleware on a resource, a resource in a group, nested and
 * shallow resources, controllers that inherit their methods, and `route()` in a request (from
 * the request, behind a trusted proxy) and outside one (APP_URL).
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { RunningApp } from '../src/core/index.js'
import { saveInjectionList } from '../src/core/read-source.js'
import { listRoutes } from '../src/core/route-list.js'
import { startAppWith } from '../src/core/start-app.js'
import { route } from '../src/http/index.js'

const appFolder = join(import.meta.dirname, 'fixtures/routes-app')
let app: RunningApp

beforeAll(async () => {
  const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }
  app = (await startAppWith(join(appFolder, 'bootstrap/app.ts'), { port: 0 }, quiet)).app
})

afterAll(async () => {
  await app?.close()
})

/** A request like a tool (Insomnia, curl) sends it: no Origin, Referer or Sec-Fetch-Site. */
async function call(path: string, init: RequestInit = {}) {
  const response = await fetch(`${app.url}${path}`, init)
  const text = await response.text()
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
}

describe('resource routes', () => {
  test('Route.resource(): all seven routes answer; PUT and PATCH both reach update()', async () => {
    expect(await call('/api/posts')).toEqual({
      status: 200,
      body: { action: 'index', method: 'GET' },
    })
    expect((await call('/api/posts/create')).body).toEqual({ action: 'create' })
    expect(await call('/api/posts', { method: 'POST' })).toEqual({
      status: 201,
      body: { action: 'store' },
    })
    expect((await call('/api/posts/4')).body).toEqual({ action: 'show', post: '4' })
    expect((await call('/api/posts/4/edit')).body).toEqual({ action: 'edit', post: '4' })
    expect(await call('/api/posts/4', { method: 'PUT' })).toEqual({
      status: 200,
      body: { action: 'update', post: '4', method: 'PUT' },
    })
    expect(await call('/api/posts/4', { method: 'PATCH' })).toEqual({
      status: 200,
      body: { action: 'update', post: '4', method: 'PATCH' },
    })
    expect((await call('/api/posts/4', { method: 'DELETE' })).body).toEqual({
      action: 'destroy',
      post: '4',
    })
  })

  test('only the methods the controller has; /photos/create is create(), even with show() first', async () => {
    expect((await call('/api/photos/create')).body).toEqual({ action: 'create' })
    expect((await call('/api/photos/7')).body).toEqual({ action: 'show', photo: '7' })
    expect((await call('/api/photos', { method: 'POST' })).status).toBe(404)
  })

  test('middleware on a resource', async () => {
    expect(await call('/api/secrets')).toMatchObject({ status: 403, body: { message: 'No key.' } })
    expect((await call('/api/secrets', { headers: { 'X-Key': 'yes' } })).status).toBe(200)
  })

  test('nested and shallow; a resource in a group, with a renamed parameter', async () => {
    expect((await call('/api/posts/3/comments')).body).toEqual({ action: 'index', post: '3' })
    expect((await call('/api/comments/9')).body).toEqual({ action: 'show', comment: '9' })
    expect((await call('/api/admin/posts')).body).toEqual({ action: 'admin index' })
    expect((await call('/api/admin/posts/5')).body).toEqual({ action: 'admin show', id: '5' })
  })

  test('two controllers that inherit the same methods each get their own routes', async () => {
    expect((await call('/api/cats')).body).toEqual({ kind: 'cats' })
    expect((await call('/api/dogs')).body).toEqual({ kind: 'dogs' })
    expect((await call('/api/dogs/1', { method: 'DELETE' })).status).toBe(204)
    expect((await call('/api/cats/1', { method: 'DELETE' })).status).toBe(204)
  })
})

describe('which route wins', () => {
  test('the most specific, whatever the order: in one controller, across controllers, after a resource', async () => {
    expect((await call('/api/orders/featured')).body).toEqual({ action: 'featured orders' })
    expect((await call('/api/orders/7')).body).toEqual({ action: 'order', order: '7' })
    expect((await call('/api/items/featured')).body).toEqual({ action: 'featured items' })
    expect((await call('/api/items/7')).body).toEqual({ action: 'item', item: '7' })
    expect((await call('/api/things')).body).toEqual({ action: 'things' })
    expect((await call('/api/things/special')).body).toEqual({ action: 'special thing' })
    expect((await call('/api/things/7')).body).toEqual({ action: 'thing', thing: '7' })
    expect((await call('/api/posts/featured')).body).toEqual({ action: 'featured posts' })
    expect((await call('/api/posts/create')).body).toEqual({ action: 'create' })
  })

  test('a parameter beats a wildcard', async () => {
    expect((await call('/api/files/a.txt')).body).toEqual({ action: 'one', file: 'a.txt' })
    expect((await call('/api/files/docs/a.txt')).body).toEqual({
      action: 'all',
      path: ['docs', 'a.txt'],
    })
  })

  test('two equally specific routes that match the same URL stop start-up, naming both', async () => {
    const folder = mkdtempSync(join(import.meta.dirname, '.tmp-routes-'))
    cpSync(appFolder, folder, { recursive: true })
    const routes = join(folder, 'routes/api.ts')
    writeFileSync(
      routes,
      `${readFileSync(routes, 'utf8')}Route.get('/orders/:slug', [ThingController, 'index'])\n`,
    )
    const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }
    try {
      const error = await startAppWith(join(folder, 'bootstrap/app.ts'), { port: 0 }, quiet).then(
        async ({ app: started }) => {
          await started.close()
          return undefined
        },
        (caught: Error) => caught,
      )
      expect(error?.message).toBe(
        'Two routes match the same URLs and are equally specific, so neither would win:\n' +
          '  - GET /api/orders/:order (OrderController.show, routes/api.ts) and GET /api/orders/:slug ' +
          '(ThingController.index, routes/api.ts)\n' +
          'Change one of the paths (a fixed part like /orders/by-slug/:slug), or remove one.',
      )
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('route()', () => {
  test('in a request: absolute, from the request’s scheme and host', async () => {
    const { body } = await call('/api/links')
    expect(body).toEqual({
      show: `${app.url}/api/posts/1`,
      relative: '/api/posts/1',
      query: `${app.url}/api/posts?page=2&tags=a&tags=b`,
      admin: `${app.url}/api/admin/posts/5`,
      shallow: `${app.url}/api/comments/9`,
      nested: `${app.url}/api/posts/3/comments`,
      home: `${app.url}/`,
    })
  })

  test('behind a trusted proxy: X-Forwarded-Proto and -Host, when that host is trusted', async () => {
    const { body } = await call('/', {
      headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'shop.example' },
    })
    expect(body).toEqual({ home: 'https://shop.example/' })
    const untrusted = await call('/', {
      headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'evil.example' },
    })
    expect(untrusted.body).toEqual({ home: 'https://app.example/' })
  })

  test('an untrusted or malformed Host gives APP_URL; the request itself is answered', async () => {
    for (const host of ['evil.example', 'evil.example@good', 'a.example/x?y']) {
      expect(await rawGet('/', host), host).toEqual({
        status: 200,
        body: { home: 'https://app.example/' },
      })
    }
    // A subdomain of APP_URL's host.
    expect((await rawGet('/', 'eu.app.example')).body).toEqual({ home: 'http://eu.app.example/' })
  })

  test('outside a request (a command, a job): APP_URL', () => {
    expect(route('posts.show', { post: 1 })).toBe('https://app.example/api/posts/1')
    expect(route('posts.index', {}, { absolute: false })).toBe('/api/posts')
  })

  test('route:list shows the names; PUT and PATCH both', async () => {
    const routes = await listRoutes({ directory: appFolder, extension: '.ts' })
    const shown = routes
      .filter((one) => one.path.startsWith('/api/posts'))
      .map((one) => `${one.method} ${one.path} ${one.name ?? '-'}`)
    // PUT|PATCH on one row, and /posts/create before /posts/:post, like Laravel.
    expect(shown).toEqual([
      'GET /api/posts posts.index',
      'POST /api/posts posts.store',
      'GET /api/posts/create posts.create',
      'GET /api/posts/featured -',
      'GET /api/posts/:post posts.show',
      'PUT|PATCH /api/posts/:post posts.update',
      'DELETE /api/posts/:post posts.destroy',
      'GET /api/posts/:post/comments posts.comments.index',
      'POST /api/posts/:post/comments posts.comments.store',
      'GET /api/posts/:post/edit posts.edit',
    ])
  })
})

describe('an inherited method with a request class (review)', () => {
  test.each(['from the source', 'from the list marg build saved'])(
    'the request class still checks and validates: %s',
    async (from) => {
      let folder = appFolder
      if (from.includes('list')) {
        folder = mkdtempSync(join(import.meta.dirname, '.tmp-routes-'))
        cpSync(appFolder, folder, { recursive: true })
        saveInjectionList({ directory: folder, extension: '.ts' })
      }
      const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }
      const other = (await startAppWith(join(folder, 'bootstrap/app.ts'), { port: 0 }, quiet)).app
      try {
        const send = (body: object) =>
          fetch(`${other.url}/api/gizmos`, {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', accept: 'application/json' },
          })
        expect((await send({})).status).toBe(422)
        const ok = await send({ name: 'Gizmo' })
        expect([ok.status, await ok.json()]).toEqual([201, { name: 'Gizmo' }])
      } finally {
        await other.close()
        if (folder !== appFolder) rmSync(folder, { recursive: true, force: true })
      }
    },
  )
})

/** A GET with any Host header (fetch() sets its own). */
function rawGet(path: string, host: string) {
  return new Promise<{ status: number; body: unknown }>((done, fail) => {
    const request = httpRequest(`${app.url}${path}`, { headers: { host } }, (response) => {
      let text = ''
      response.on('data', (chunk) => {
        text += chunk
      })
      response.on('end', () => done({ status: response.statusCode ?? 0, body: JSON.parse(text) }))
    })
    request.on('error', fail)
    request.end()
  })
}
