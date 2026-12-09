import { Injectable } from '@nestjs/common'
import { expect, test } from 'vitest'
import { assertInjectable } from '../src/core/injection-check.js'
import { Controller } from '../src/http/controller.js'

class PostService {}

test('a class with constructor parameters and no decorator stops the app with a clear message', () => {
  class PostController extends Controller {
    constructor(readonly posts: PostService) {
      super()
    }
  }

  expect(() => assertInjectable([PostController])).toThrow(
    "PostController has constructor parameters, so it needs @Injectable() (from '@nestjs/common')",
  )
})

test('a class with @Injectable() passes', () => {
  @Injectable()
  class PostController extends Controller {
    constructor(readonly posts: PostService) {
      super()
    }
  }

  expect(() => assertInjectable([PostController])).not.toThrow()
})

test('a class without constructor parameters needs no decorator', () => {
  class HelloController extends Controller {
    index() {
      return { message: 'Hello' }
    }
  }

  expect(() => assertInjectable([HelloController])).not.toThrow()
})

test('a class that only inherits a decorated parent constructor passes', () => {
  @Injectable()
  class BaseController extends Controller {
    constructor(readonly posts: PostService) {
      super()
    }
  }
  class PostController extends BaseController {}

  expect(() => assertInjectable([PostController])).not.toThrow()
})
