import { Route } from 'marg/http'
import { FineController } from '../src/http/controllers/FineController.js'

/** Marg reads the classes in src/. It can't read this one, so it only warns. */
class UnreadableController {
  show(id: string) {
    return { id: String(id) }
  }
}

Route.post('/store/:id', [FineController, 'store'])
Route.get('/inherited/:id', [FineController, 'inherited'])
Route.get('/optional', [FineController, 'optional'])
Route.get('/or-undefined', [FineController, 'orUndefined'])
Route.get('/documented', [FineController, 'documented'])
Route.get('/wrapped', [FineController, 'wrapped'])
Route.post('/overloaded/:id', [FineController, 'overloaded'])
Route.get('/unreadable', [UnreadableController, 'show'])
