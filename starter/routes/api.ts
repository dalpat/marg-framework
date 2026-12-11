import { Route } from 'marg/http'
import { AuthController } from '../src/http/controllers/AuthController.js'
import { HelloController } from '../src/http/controllers/HelloController.js'
import { TokenController } from '../src/http/controllers/TokenController.js'

Route.get('/hello', [HelloController, 'index'])

// Auth (from `marg new --auth=api`): this is your code, change it as you like.
Route.group({ middleware: ['guest'] }, () => {
  Route.post('/register', [AuthController, 'register'])
  Route.post('/login', [AuthController, 'login'])
})

// API tools and mobile apps: get a token, then send `Authorization: Bearer <token>`.
Route.post('/token', [AuthController, 'token'])

Route.group({ middleware: ['auth'] }, () => {
  Route.post('/logout', [AuthController, 'logout'])
  Route.get('/user', [AuthController, 'user'])
  Route.delete('/token', [TokenController, 'revoke'])

  Route.get('/tokens', [TokenController, 'index'])
  Route.post('/tokens', [TokenController, 'store'])
  Route.delete('/tokens/:token', [TokenController, 'destroy'])
})
