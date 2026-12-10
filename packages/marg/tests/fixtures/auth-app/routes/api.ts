import { Route } from 'marg/http'
import { FormController } from '../src/http/controllers/FormController.js'
import { PostController } from '../src/http/controllers/PostController.js'

Route.get('/posts', [PostController, 'index'])
Route.post('/posts', [PostController, 'store'])
Route.get('/posts/:post', [PostController, 'show'])
Route.patch('/posts/:post', [PostController, 'update'])
Route.delete('/posts/:post', [PostController, 'destroy'])

Route.post('/every-rule', [FormController, 'everyRule'])
Route.post('/messages', [FormController, 'messages'])
Route.post('/members', [FormController, 'members'])
Route.post('/closed', [FormController, 'closed'])
Route.get('/me', [FormController, 'me'])
