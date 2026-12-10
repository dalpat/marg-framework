import { Route } from 'marg/http'
import { ConfigController } from '../src/http/controllers/ConfigController.js'
import { GreetingController } from '../src/http/controllers/GreetingController.js'
import { HelloController } from '../src/http/controllers/HelloController.js'
import { PlainController } from '../src/http/controllers/PlainController.js'
import { PostController } from '../src/http/controllers/PostController.js'

Route.get('/hello', [HelloController, 'index'])
Route.post('/hello', [HelloController, 'store'])
Route.get('/config', [ConfigController, 'show'])
Route.get('/plain', [PlainController, 'show'])
Route.get('/posts', [PostController, 'index'])

Route.group({ prefix: '/greetings' }, () => {
  Route.get('/:name', [GreetingController, 'show'])
})
