import { Authenticatable } from 'marg/auth'
import type UserPolicy from '../policies/UserPolicy.js'
import { Role } from './Role.js'

// Authenticatable takes the policy the same way as Model.
export class User extends Authenticatable<'users', UserPolicy> {
  static override hidden = ['password', 'rememberToken']

  roles() {
    return this.belongsToMany(Role)
  }

  /** Roles are normal models and tables (Spatie style). */
  async hasRole(name: string) {
    return this.roles().where('name', name).exists()
  }
}

declare module 'marg/auth' {
  interface AuthTypes {
    user: User
  }
}
