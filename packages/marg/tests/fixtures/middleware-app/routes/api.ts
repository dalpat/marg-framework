import { Route } from 'marg/http'
import { GuardedController } from '../src/http/controllers/GuardedController.js'
import { NestResponseController } from '../src/http/controllers/NestResponseController.js'
import { ReportController } from '../src/http/controllers/ReportController.js'
import { TraceController } from '../src/http/controllers/TraceController.js'
import { EnsureRole } from '../src/http/middleware/EnsureRole.js'
import { EnsureSubscribed } from '../src/http/middleware/EnsureSubscribed.js'
import { ForgetsReturn, ForgetsReturnSync } from '../src/http/middleware/ForgetsReturn.js'
import { Maintenance } from '../src/http/middleware/Maintenance.js'
import { Trace } from '../src/http/middleware/Trace.js'

Route.get('/trace', [TraceController, 'index']).middleware([Trace, 'route'])

Route.group({ prefix: '/group', middleware: [[Trace, 'outer']] }, () => {
  Route.group({ middleware: [[Trace, 'inner']] }, () => {
    Route.get('/trace', [TraceController, 'grouped']).middleware([Trace, 'one'], [Trace, 'two'])
  })
})

Route.get('/reports', [ReportController, 'reports']).middleware('auth', EnsureSubscribed)
Route.get('/admin', [ReportController, 'admin']).middleware([EnsureRole, 'admin'])
Route.get('/maintenance', [ReportController, 'maintenance']).middleware(Maintenance)
Route.post('/posts', [ReportController, 'store']).middleware(Maintenance)
Route.post('/posts-for-users', [ReportController, 'storeForUsers']).middleware('auth')
Route.get('/before-auth', [ReportController, 'beforeAuth']).middleware([Trace, 'mine'], 'auth')
Route.get('/after-auth', [ReportController, 'afterAuth']).middleware('auth', [Trace, 'mine'])
Route.get('/guest-only', [ReportController, 'guestOnly']).middleware('guest')
// TypeScript rejects these two (handle() returns nothing), so they are cast.
Route.get('/forgets', [ReportController, 'forgets']).middleware(ForgetsReturn as never)
Route.get('/forgets-sync', [ReportController, 'missing']).middleware(ForgetsReturnSync as never)
Route.get('/res', [NestResponseController, 'raw']).middleware(Maintenance)
Route.get('/res-passthrough', [NestResponseController, 'passthrough']).middleware(Maintenance)
Route.get('/redirect', [NestResponseController, 'redirect']).middleware(Maintenance)
Route.get('/res-traced', [NestResponseController, 'rawTraced']).middleware([Trace, 'route'])
Route.get('/redirect-traced', [NestResponseController, 'redirectTraced']).middleware([
  Trace,
  'route',
])
Route.get('/file', [NestResponseController, 'file']).middleware([Trace, 'route'])
Route.get('/accepted', [NestResponseController, 'accepted']).middleware([Trace, 'route'])
Route.get('/made', [NestResponseController, 'made']).middleware([Trace, 'route'])
Route.get('/role-guarded', [GuardedController, 'roleGuarded']).middleware('auth')
Route.get('/guarded', [GuardedController, 'index']).middleware([Trace, 'route'])
