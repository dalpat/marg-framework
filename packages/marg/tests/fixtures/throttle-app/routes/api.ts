import { Route, Throttle } from 'marg/http'
import { ThrottleController } from '../src/http/controllers/ThrottleController.js'

/** A limit in a variable, used in two places: one counter. */
export const shared = Throttle.perMinute(3)

Route.group({ prefix: '/group', middleware: [shared] }, () => {
  Route.get('/one', [ThrottleController, 'one'])
  Route.get('/two', [ThrottleController, 'two'])
})
Route.get('/also-shared', [ThrottleController, 'alsoShared']).middleware(shared)

Route.get('/a', [ThrottleController, 'a']).middleware(Throttle.perMinute(2))
Route.get('/b', [ThrottleController, 'b']).middleware(Throttle.perMinute(2))
Route.get('/missing', [ThrottleController, 'missing']).middleware(Throttle.perMinute(2))
Route.get('/both', [ThrottleController, 'both']).middleware(
  Throttle.perMinute(3).and(Throttle.per(4, '10 minutes')),
)
Route.get('/by', [ThrottleController, 'by']).middleware(
  Throttle.perMinute(2).by((request) => request.header('x-team') ?? 'none'),
)
Route.get('/bucket-a', [ThrottleController, 'bucketA']).middleware(
  Throttle.perMinute(2).bucket('uploads'),
)
Route.get('/bucket-b', [ThrottleController, 'bucketB']).middleware(
  Throttle.perMinute(2).bucket('uploads'),
)
Route.get('/global', [ThrottleController, 'global']).middleware(Throttle.perMinute(2).global())

// Stacked limits: the group's, then the route's own.
Route.group({ prefix: '/stacked', middleware: [Throttle.perMinute(4)] }, () => {
  Route.get('/one', [ThrottleController, 'stackedOne'])
  Route.get('/two', [ThrottleController, 'stackedTwo']).middleware(Throttle.perMinute(10))
})
