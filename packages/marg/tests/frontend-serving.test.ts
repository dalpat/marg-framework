import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { type RunningApp, startApp } from '../src/core/index.js'

// A copy inside tests/, so the copied app still finds @nestjs/* in node_modules. It gets a built
// frontend (as `marg build` writes it) and a file in public/.
const folder = mkdtempSync(join(import.meta.dirname, '.tmp-frontend-'))
cpSync(join(import.meta.dirname, 'fixtures/app'), folder, { recursive: true })
const page = '<!doctype html><title>Built page</title><script src="/build/assets/app-3f9a1c.js">'
for (const [file, text] of Object.entries({
  'public/build/index.html': page,
  'public/build/assets/app-3f9a1c.js': 'console.log("app")',
  'public/build/manifest.json': '{}',
  'public/robots.txt': 'User-agent: *',
})) {
  mkdirSync(join(folder, file, '..'), { recursive: true })
  writeFileSync(join(folder, file), text)
}

afterAll(() => {
  rmSync(folder, { recursive: true, force: true })
})

const html = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }

describe('production: the app serves the built frontend', () => {
  let app: RunningApp

  beforeAll(async () => {
    app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false })
  })

  afterAll(async () => {
    await app.close()
  })

  test('hashed files in public/build/assets are served with a long cache', async () => {
    const response = await fetch(`${app.url}/build/assets/app-3f9a1c.js`)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('javascript')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await response.text()).toBe('console.log("app")')
  })

  test('other files in public/ are served as they are, without the long cache', async () => {
    const response = await fetch(`${app.url}/robots.txt`)

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('User-agent: *')
    expect(response.headers.get('cache-control')).toBe('public, max-age=0')
  })

  test('a page request no route takes gets the built page (client-side routing)', async () => {
    for (const path of ['/dashboard', '/posts/42/edit?tab=1']) {
      const response = await fetch(`${app.url}${path}`, { headers: html })

      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(response.headers.get('cache-control')).toBe('no-cache')
      expect(await response.text()).toBe(page)
    }
  })

  test('routes come first: a web route answers its page path itself', async () => {
    const response = await fetch(`${app.url}/`, { headers: html })

    expect(await response.json()).toEqual({ page: 'home' })
  })

  test('an unknown /api path stays a JSON 404, even for a browser', async () => {
    for (const path of ['/api/unknown', '/api']) {
      const response = await fetch(`${app.url}${path}`, { headers: html })

      expect(response.status, path).toBe(404)
      expect(await response.json()).toEqual({
        message: `Cannot GET ${path}`,
        error: 'Not Found',
        statusCode: 404,
      })
    }
  })

  test('a POST to an unknown path, or a request that does not want HTML, is not a page', async () => {
    const post = await fetch(`${app.url}/dashboard`, { method: 'POST', headers: html })
    const json = await fetch(`${app.url}/dashboard`, { headers: { accept: 'application/json' } })

    expect(post.status).toBe(404)
    expect(await post.json()).toMatchObject({ message: 'Cannot POST /dashboard' })
    expect(json.status).toBe(404)
    expect(await json.json()).toMatchObject({ message: 'Cannot GET /dashboard' })
  })
})

test('marg dev: the app only marks page requests; marg dev answers them with Vite', async () => {
  const app = await startApp(join(folder, 'bootstrap/app.ts'), {
    port: 0,
    logs: false,
    frontend: 'vite',
  })
  try {
    const pageRequest = await fetch(`${app.url}/dashboard`, { headers: html })
    expect(pageRequest.status).toBe(200)
    expect(pageRequest.headers.get('x-marg-frontend-page')).toBe('1')
    expect(await pageRequest.text()).toBe('')

    const apiRequest = await fetch(`${app.url}/api/unknown`, { headers: html })
    expect(apiRequest.status).toBe(404)
    expect(apiRequest.headers.get('x-marg-frontend-page')).toBeNull()
  } finally {
    await app.close()
  }
})
