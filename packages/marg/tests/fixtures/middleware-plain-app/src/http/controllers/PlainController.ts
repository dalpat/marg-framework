import { response } from 'marg/http'
import { NeedsRole } from '../../roles/RolesModule.js'

export class PlainController {
  made() {
    return response({ made: true }, 201).header('X-Made', 'yes')
  }

  madeWith() {
    return response({ made: true }, 201).header('X-Made', 'yes')
  }

  @NeedsRole('admin')
  admin() {
    return { admin: true }
  }
}
