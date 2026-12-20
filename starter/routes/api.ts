import { Route } from 'marg/http'
import { AuthController } from '../src/http/controllers/AuthController.js'
import { HelloController } from '../src/http/controllers/HelloController.js'
import { TokenController } from '../src/http/controllers/TokenController.js'

Route.get('/hello', [HelloController, 'index'])

// Auth (from `marg new --auth=api`): this is your code, change it as you like.
// Your frontend gets a session cookie; API tools and apps get a token from /login or /register.
Route.group({ middleware: ['guest'] }, () => {
  Route.post('/register', [AuthController, 'register']).name('register')
  Route.post('/login', [AuthController, 'login']).name('login')
})

Route.group({ middleware: ['auth'] }, () => {
  Route.post('/logout', [AuthController, 'logout']).name('logout')
  Route.get('/user', [AuthController, 'user']).name('user')

  Route.get('/tokens', [TokenController, 'index']).name('tokens.index')
  Route.post('/tokens', [TokenController, 'store']).name('tokens.store')
  Route.delete('/tokens/:token', [TokenController, 'destroy']).name('tokens.destroy')
})
