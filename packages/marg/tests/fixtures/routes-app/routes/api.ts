import { Route } from 'marg/http'
import { AdminPostController } from '../src/http/controllers/AdminPostController.js'
import { CatController, DogController } from '../src/http/controllers/AnimalControllers.js'
import { CommentController } from '../src/http/controllers/CommentController.js'
import { LinkController } from '../src/http/controllers/LinkController.js'
import {
  FileController,
  OrderController,
  SpecialController,
  ThingController,
} from '../src/http/controllers/OrderControllers.js'
import { PhotoController } from '../src/http/controllers/PhotoController.js'
import { PostController } from '../src/http/controllers/PostController.js'
import { SecretController } from '../src/http/controllers/SecretController.js'
import { GizmoController } from '../src/http/controllers/WidgetControllers.js'
import { RequireKey } from '../src/http/middleware/RequireKey.js'

Route.resource('/posts', PostController)
Route.resource('/photos', PhotoController)
Route.apiResource('/posts.comments', CommentController).shallow()
Route.apiResource('/secrets', SecretController).middleware(RequireKey)

// Two controllers that inherit their methods from one base class.
Route.apiResource('/cats', CatController)
Route.apiResource('/dogs', DogController)
Route.apiResource('/gizmos', GizmoController)

Route.group({ prefix: '/admin', name: 'admin.' }, () => {
  Route.apiResource('/posts', AdminPostController)
    .only(['index', 'show'])
    .parameters({ posts: 'id' })
})

Route.get('/links', [LinkController, 'index']).name('links')

// Which route wins: the most specific one, whatever the order (fixed > :param > *wildcard).
Route.get('/orders/:order', [OrderController, 'show'])
Route.get('/orders/featured', [OrderController, 'featured'])
Route.get('/items/featured', [OrderController, 'itemsFeatured'])
Route.get('/items/:item', [OrderController, 'item'])
Route.get('/things', [ThingController, 'index'])
Route.get('/things/special', [SpecialController, 'special'])
Route.get('/things/:thing', [ThingController, 'show'])
Route.get('/posts/featured', [SpecialController, 'featuredPosts'])
Route.get('/files/*path', [FileController, 'all'])
Route.get('/files/:file', [FileController, 'one'])
