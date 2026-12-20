import { Route } from 'marg/http'
import { FineController } from '../src/http/controllers/FineController.js'

Route.post('/store/:id', [FineController, 'store'])
Route.get('/inherited/:id', [FineController, 'inherited'])
Route.get('/optional', [FineController, 'optional'])
Route.get('/or-undefined', [FineController, 'orUndefined'])
Route.get('/documented', [FineController, 'documented'])
Route.get('/wrapped', [FineController, 'wrapped'])
Route.post('/overloaded/:id', [FineController, 'overloaded'])
