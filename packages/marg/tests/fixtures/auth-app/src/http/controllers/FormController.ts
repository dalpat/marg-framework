import { Query } from '@nestjs/common'
import { Auth } from 'marg/auth'
import type { ClosedRequest } from '../requests/ClosedRequest.js'
import type { EveryRuleRequest } from '../requests/EveryRuleRequest.js'
import type { MembersOnlyRequest } from '../requests/MembersOnlyRequest.js'
import type { MessagesRequest } from '../requests/MessagesRequest.js'

export class FormController {
  everyRule(request: EveryRuleRequest, @Query('echo') echo?: string) {
    return { validated: request.validated(), echo: echo ?? null }
  }

  messages(request: MessagesRequest) {
    return request.validated()
  }

  members(request: MembersOnlyRequest) {
    return { note: request.validated().note, user: request.user()?.name ?? null }
  }

  closed(request: ClosedRequest) {
    return request.validated()
  }

  me() {
    return { user: Auth.user(), id: Auth.id(), check: Auth.check(), guest: Auth.guest() }
  }
}
