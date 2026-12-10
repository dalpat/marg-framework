import { Route } from 'marg/http'
import { HelloController } from '../src/http/controllers/HelloController.js'

Route.get('/hello', [HelloController, 'index'])
