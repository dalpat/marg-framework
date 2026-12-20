import { Route } from 'marg/http'
import { ThrottleController } from '../src/http/controllers/ThrottleController.js'

Route.get('/page', [ThrottleController, 'page'])
Route.get('/other-page', [ThrottleController, 'otherPage'])
