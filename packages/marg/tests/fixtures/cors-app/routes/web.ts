import { Route } from 'marg/http'
import { PostController } from '../src/http/controllers/PostController.js'

Route.get('/page', [PostController, 'page'])
