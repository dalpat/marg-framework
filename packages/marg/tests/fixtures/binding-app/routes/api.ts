import { Route } from 'marg/http'
import { ChildCommentController } from '../src/http/controllers/ChildCommentController.js'
import { CommentController } from '../src/http/controllers/CommentController.js'
import { LinkController } from '../src/http/controllers/LinkController.js'
import { PostController } from '../src/http/controllers/PostController.js'
import { ProfileController } from '../src/http/controllers/ProfileController.js'
import { ShallowCommentController } from '../src/http/controllers/ShallowCommentController.js'
import { TagController } from '../src/http/controllers/TagController.js'
import { EnsurePostOpen } from '../src/http/middleware/EnsurePostOpen.js'
import { PeekTooEarly } from '../src/http/middleware/PeekTooEarly.js'

// Names start with binding., so they do not clash with the other fixtures' (one type check).
Route.group({ name: 'binding.' }, () => {
  Route.apiResource('/posts', PostController).only(['index', 'show'])
  Route.group({ middleware: ['auth'] }, () => {
    Route.apiResource('/posts', PostController).only(['update', 'destroy'])
  })
  Route.get('/by-title/:post', [PostController, 'show'])
    .bindBy({ post: 'title' })
    .name('posts.by-title')
  Route.get('/by-votes/:post', [PostController, 'show']).bindBy({ post: 'votes' })

  Route.apiResource('/posts.comments', CommentController)
  Route.get('/any/posts/:post/comments/:comment', [CommentController, 'show'])
    .withoutScopedBindings()
    .name('any.comment')
  Route.group({ prefix: '/shallow', name: 'shallow.' }, () => {
    Route.apiResource('/posts.comments', ShallowCommentController).shallow()
  })

  Route.get('/tags/:tag', [TagController, 'show']).name('tags.show')
  // tags.uuid is not in the tests' shared database/types.ts, hence the cast.
  Route.get('/tags-by-uuid/:tag', [TagController, 'show']).bindBy({ tag: 'uuid' } as never)
  Route.get('/users/:user/profiles/:profile', [ProfileController, 'show'])
  Route.get('/links/:post/:tag', [LinkController, 'show']).withoutScopedBindings()

  Route.get('/open/posts/:post', [PostController, 'guarded']).middleware('auth', EnsurePostOpen)
  Route.get('/early/posts/:post', [PostController, 'early']).middleware(PeekTooEarly, 'auth')

  // The method takes only the comment: the post of the path is checked anyway.
  Route.group({ prefix: '/child', name: 'child.', middleware: ['auth'] }, () => {
    Route.apiResource('/posts.comments', ChildCommentController).only(['show', 'update', 'destroy'])
  })
  Route.get('/param/posts/:post/comments/:comment', [ChildCommentController, 'param'])
  Route.get('/users/:user/posts/:post/comments/:comment', [ChildCommentController, 'deep'])
  Route.get('/open/posts/:post/comments/:comment', [ChildCommentController, 'open']).middleware(
    EnsurePostOpen,
  )
})
