import { Authenticatable } from 'marg/auth'

export class User extends Authenticatable<'users'> {
  /** Left out of JSON, so a returned user never shows these. */
  static override hidden = ['password', 'rememberToken']
}

// This is the app's user: `Auth.user()` and `this.user()` in request classes give a `User`.
declare module 'marg/auth' {
  interface AuthTypes {
    user: User
  }
}
