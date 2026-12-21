import { Route } from 'marg/http'
import { ErrorController } from '../src/http/controllers/ErrorController.js'
import { TrackerController } from '../src/http/controllers/TrackerController.js'

Route.get('/web/plain', [ErrorController, 'plain'])
Route.get('/web/quota', [ErrorController, 'quota'])
Route.get('/web/echo', [ErrorController, 'echo'])
Route.post('/web/things', [ErrorController, 'store'])
Route.get('/web/tracker', [TrackerController, 'broken'])
