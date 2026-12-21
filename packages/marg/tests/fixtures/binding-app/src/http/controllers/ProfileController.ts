import type { Profile } from '../../models/Profile.js'
import type { User } from '../../models/User.js'

export class ProfileController {
  show(user: User, profile: Profile) {
    return { user: user.id, profile: profile.bio }
  }
}
