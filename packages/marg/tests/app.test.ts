import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { type RunningApp, startApp } from '../src/core/index.js'

let app: RunningApp

beforeAll(async () => {
  app = await startApp(join(import.meta.dirname, 'fixtures/app/bootstrap/app.ts'), {
    port: 0,
    logs: false,
  })
})

afterAll(async () => {
  await app.close()
})

async function get(path: string) {
  const response = await fetch(`${app.url}${path}`)
  return { status: response.status, body: await response.json() }
}

test('a route in routes/api.ts answers under /api with JSON', async () => {
  const response = await fetch(`${app.url}/api/hello`)

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(await response.json()).toEqual({ message: 'Hello from Marg' })
})

test('the HTTP method of a route matters', async () => {
  const response = await fetch(`${app.url}/api/hello`, { method: 'POST' })

  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({ stored: true })
})

test('a controller gets its service by constructor injection, inside a route group', async () => {
  expect(await get('/api/greetings/Asha')).toEqual({
    status: 200,
    body: { greeting: 'Hello, Asha!' },
  })
})

test('routes in routes/web.ts have no prefix', async () => {
  expect(await get('/')).toEqual({ status: 200, body: { page: 'home' } })
})

test('a plain class works as a controller: extending Controller is optional', async () => {
  const { status, body } = await get('/api/plain')

  expect(status).toBe(200)
  expect(body).toMatchObject({ plain: true })
})

test('a Nest-style controller in src/http/controllers is found by the folder scan', async () => {
  expect(await get('/status')).toEqual({ status: 200, body: { status: 'ok' } })
})

test('an unknown route is a 404 from Nest', async () => {
  const { status } = await get('/api/nothing-here')

  expect(status).toBe(404)
})

test('the app can be started a second time in the same process', async () => {
  const second = await startApp(join(import.meta.dirname, 'fixtures/app/bootstrap/app.ts'), {
    port: 0,
    logs: false,
  })
  try {
    const response = await fetch(`${second.url}/api/hello`)
    expect(await response.json()).toEqual({ message: 'Hello from Marg' })
  } finally {
    await second.close()
  }
})
