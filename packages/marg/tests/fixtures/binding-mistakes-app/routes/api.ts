import { Route } from 'marg/http'
import { TagController } from '../src/http/controllers/TagController.js'

Route.get('/posts/:post/tags/:tag', [TagController, 'show'])
Route.get('/any/posts/:post/tags/:tag', [TagController, 'show']).withoutScopedBindings()
Route.get('/plain/:post', [TagController, 'plain']).bindBy({ post: 'title' })
