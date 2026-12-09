import { expect, test } from 'vitest'
import { Controller, Route } from '../src/http/index.js'
import { collectRoutes } from '../src/http/route.js'

class PostController extends Controller {
  index() {
    return []
  }

  show() {
    return {}
  }
}

test('route files read like English and record each route', async () => {
  const routes = await collectRoutes(async () => {
    Route.get('/posts', [PostController, 'index'])
    Route.group({ prefix: '/admin' }, () => {
      Route.delete('/posts/:post', [PostController, 'show'])
    })
  })

  expect(routes).toEqual([
    { method: 'GET', path: '/posts', controller: PostController, action: 'index' },
    { method: 'DELETE', path: '/admin/posts/:post', controller: PostController, action: 'show' },
  ])
})

test('a typo in the method name is a TypeScript error', () => {
  // This function is never called. `pnpm test` type-checks this file first (tsc), and the
  // expect-error comment below fails that check if the typo stops being an error.
  const defineRoutesWithTypo = () => {
    // @ts-expect-error 'indx' is not a method of PostController
    Route.get('/posts', [PostController, 'indx'])
  }

  expect(defineRoutesWithTypo).toBeTypeOf('function')
})

test('a route outside a route file gives a helpful error', () => {
  expect(() => Route.get('/posts', [PostController, 'index'])).toThrow(/outside a route file/)
})
