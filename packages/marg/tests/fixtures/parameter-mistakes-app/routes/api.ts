import { Route } from 'marg/http'
import { BrokenController } from '../src/http/controllers/BrokenController.js'
import { MistakesController } from '../src/http/controllers/MistakesController.js'

Route.get('/broken', [BrokenController, 'show'])
Route.post('/interface', [MistakesController, 'interface'])
Route.get('/alias', [MistakesController, 'alias'])
Route.put('/object', [MistakesController, 'object'])
Route.get('/value/:id', [MistakesController, 'value'])
Route.get('/path/:post', [MistakesController, 'path'])
Route.get('/query', [MistakesController, 'query'])
Route.post('/untyped', [MistakesController, 'untyped'])
Route.get('/service', [MistakesController, 'service'])
Route.get('/model/:post', [MistakesController, 'model'])
Route.post('/request', [MistakesController, 'request'])
Route.post('/nullable', [MistakesController, 'nullable'])
Route.post('/hidden', [MistakesController, 'hidden'])
