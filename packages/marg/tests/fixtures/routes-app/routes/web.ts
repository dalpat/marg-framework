import { Route } from 'marg/http'
import { LinkController } from '../src/http/controllers/LinkController.js'

Route.get('/', [LinkController, 'home']).name('home')
