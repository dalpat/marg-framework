import type { Clock } from './Clock.js'

export class PostService {
  constructor(
    readonly clock: Clock,
    private readonly titles: TitleFormatter,
  ) {}

  all() {
    return [{ id: 1, title: this.titles.format('hello'), fetchedOn: this.clock.today() }]
  }
}

/** A class in the same file as the class that needs it. */
export class TitleFormatter {
  format(title: string) {
    return title.toUpperCase()
  }
}
