import { abort } from 'marg/http'

export class ThrottleController {
  page() {
    return { page: true }
  }

  otherPage() {
    return { page: true }
  }

  one() {
    return { ok: 'one' }
  }

  two() {
    return { ok: 'two' }
  }

  alsoShared() {
    return { ok: 'also-shared' }
  }

  a() {
    return { ok: 'a' }
  }

  b() {
    return { ok: 'b' }
  }

  missing() {
    abort(404, 'No such thing.')
  }

  both() {
    return { ok: 'both' }
  }

  by() {
    return { ok: 'by' }
  }

  bucketA() {
    return { ok: 'bucket-a' }
  }

  bucketB() {
    return { ok: 'bucket-b' }
  }

  global() {
    return { ok: 'global' }
  }

  stackedOne() {
    return { ok: 'stacked-one' }
  }

  stackedTwo() {
    return { ok: 'stacked-two' }
  }
}
