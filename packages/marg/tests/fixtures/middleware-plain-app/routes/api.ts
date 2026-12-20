import { Route } from 'marg/http'
import { PlainController } from '../src/http/controllers/PlainController.js'
import { PassThrough } from '../src/http/middleware/PassThrough.js'

Route.get('/made', [PlainController, 'made'])
Route.get('/made-with', [PlainController, 'madeWith']).middleware(PassThrough)
Route.get('/admin', [PlainController, 'admin']).middleware('auth')
