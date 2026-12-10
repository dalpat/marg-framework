import { Clock } from './Clock.js'

// A plain class with a dependency: no decorator.
export class PostService {
  constructor(private readonly clock: Clock) {}

  all() {
    return [{ id: 1, title: 'Hello', fetchedOn: this.clock.today() }]
  }
}
