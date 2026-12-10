import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

// The starter's own `api()` helper (resources/js/lib/api.ts). It is browser code, so it is loaded
// by path: the tests' tsconfig has no DOM types.
const apiFile = join(import.meta.dirname, '../../../starter/resources/js/lib/api.ts')

interface Api {
  api<T = unknown>(path: string, options?: { method?: string; body?: unknown }): Promise<T>
  ApiError: new (...args: never[]) => Error & { status: number; body: unknown }
}

/** Loads the helper with a fake browser: `document.cookie` and `fetch`. */
async function loadApi(cookie: string, answer: Response) {
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => answer)
  vi.stubGlobal('document', { cookie })
  vi.stubGlobal('fetch', fetch)
  const api: Api = await import(apiFile)
  return { ...api, fetch }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('api() sends JSON with the cookies and the XSRF token from the XSRF-TOKEN cookie', async () => {
  const { api, fetch } = await loadApi(
    'theme=dark; XSRF-TOKEN=abc%3D123; other=1',
    Response.json({ id: 7 }, { status: 201 }),
  )

  const post = await api<{ id: number }>('/api/posts', { body: { title: 'Hello' } })

  expect(post).toEqual({ id: 7 })
  const [path, init] = fetch.mock.calls[0] as [string, RequestInit]
  expect(path).toBe('/api/posts')
  expect(init).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    body: '{"title":"Hello"}',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-XSRF-TOKEN': 'abc=123',
    },
  })
})

test('api() is a GET without a body, and sends no XSRF header without the cookie', async () => {
  const { api, fetch } = await loadApi('', Response.json({ message: 'Hello' }))

  expect(await api('/api/hello')).toEqual({ message: 'Hello' })
  const [, init] = fetch.mock.calls[0] as [string, RequestInit]
  expect(init.method).toBe('GET')
  expect(init.body).toBeUndefined()
  expect(init.headers).toEqual({ Accept: 'application/json' })
})

test('api() gives null for 204 No Content', async () => {
  const { api } = await loadApi('', new Response(null, { status: 204 }))

  expect(await api('/api/logout', { method: 'POST' })).toBeNull()
})

test('an error answer throws an ApiError with the status and the body (422 errors)', async () => {
  const errors = { email: ['The email field is required.'] }
  const { api, ApiError } = await loadApi(
    '',
    Response.json({ message: 'The email field is required.', errors }, { status: 422 }),
  )

  const error = await api('/api/register', { body: {} }).catch((error: unknown) => error)

  expect(error).toBeInstanceOf(ApiError)
  expect(error).toMatchObject({
    status: 422,
    message: 'The email field is required.',
    body: { errors },
  })
})

test('an error answer without JSON still throws an ApiError', async () => {
  const { api, ApiError } = await loadApi('', new Response('Bad gateway', { status: 502 }))

  const error = await api('/api/hello').catch((error: unknown) => error)

  expect(error).toBeInstanceOf(ApiError)
  expect(error).toMatchObject({ status: 502, body: null, message: 'The API answered 502.' })
})
