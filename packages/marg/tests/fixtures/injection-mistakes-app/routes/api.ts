import { Route } from 'marg/http'
import { BrokenController } from '../src/http/controllers/BrokenController.js'
import { SecretController } from '../src/http/controllers/SecretController.js'

Route.get('/broken', [BrokenController, 'show'])
Route.get('/secret', [SecretController, 'show'])
