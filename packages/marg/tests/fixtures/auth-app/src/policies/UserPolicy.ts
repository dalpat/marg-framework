import type { User } from '../models/User.js'

/** The user model's own policy (a default export): users may update only themselves. */
export default class UserPolicy {
  update(user: User, model: User) {
    return user.id === model.id
  }
}
