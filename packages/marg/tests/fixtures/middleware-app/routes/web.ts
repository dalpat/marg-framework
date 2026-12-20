import { Route } from 'marg/http'
import { TraceController } from '../src/http/controllers/TraceController.js'

Route.get('/page', [TraceController, 'page'])
