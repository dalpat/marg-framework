import { Route } from 'marg/http'
import { GreetingController } from '../src/http/controllers/GreetingController.js'
import { HelloController } from '../src/http/controllers/HelloController.js'

Route.get('/hello', [HelloController, 'index'])
Route.post('/hello', [HelloController, 'store'])

Route.group({ prefix: '/greetings' }, () => {
  Route.get('/:name', [GreetingController, 'show'])
})
