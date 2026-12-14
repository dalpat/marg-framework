import type { PostInput } from '../requests/PostInput.js'

/** A constructor problem: it goes in the same list. */
export class BrokenController {
  constructor(readonly input: PostInput) {}

  show() {
    return {}
  }
}
