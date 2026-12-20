import { Route } from 'marg/http'
import { AuthController } from '../src/http/controllers/AuthController.js'
import { PostController } from '../src/http/controllers/PostController.js'
import { ToolController } from '../src/http/controllers/ToolController.js'

Route.get('/posts', [PostController, 'index'])
Route.get('/posts/:post', [PostController, 'show'])
Route.post('/login', [AuthController, 'login'])

Route.group({ middleware: ['auth'] }, () => {
  Route.post('/posts', [PostController, 'store'])
  Route.delete('/posts/:post', [PostController, 'destroy'])
  Route.post('/posts-nested', [PostController, 'nested'])
  Route.get('/user', [AuthController, 'user'])
  Route.post('/logout', [AuthController, 'logout'])
})

Route.post('/remember', [ToolController, 'remember'])
Route.get('/recall', [ToolController, 'recall'])
Route.get('/links/:post', [ToolController, 'link']).name('testing.link')
Route.get('/time', [ToolController, 'time'])
Route.get('/log', [ToolController, 'log'])
Route.get('/broken', [ToolController, 'broken'])
Route.get('/limited', [ToolController, 'limited'])
