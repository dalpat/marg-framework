import { ForbiddenException, HttpCode, NotFoundException, Param } from '@nestjs/common'
import { Auth } from 'marg/auth'
import type { CreateTokenRequest } from '../requests/CreateTokenRequest.js'

// API tokens for scripts and mobile apps: send them as `Authorization: Bearer <token>`.
// Listing and revoking tokens needs the session, or a token that may do everything (`*`).
export class TokenController {
  /** GET /api/tokens: the user's tokens (never the secret part). */
  index() {
    return manager().tokens().get()
  }

  /** POST /api/tokens: a new token. The plain text token is shown only now. */
  async store(request: CreateTokenRequest) {
    const user = Auth.userOrFail()
    const { name, abilities = ['*'] } = request.validated()
    // A token may not make a token that can do more than itself.
    if (!abilities.every((ability) => user.tokenCan(ability))) {
      throw new ForbiddenException('A token can only make tokens with its own abilities.')
    }
    const { plainTextToken, token } = await user.createToken(name, abilities)
    return { token: plainTextToken, id: token.id, name: token.name, abilities: token.abilities }
  }

  /** DELETE /api/tokens/:token: revokes one of the user's tokens. */
  @HttpCode(204)
  async destroy(@Param('token') id: string) {
    const deleted = await manager().tokens().where('id', Number(id)).delete()
    if (deleted === 0) throw new NotFoundException()
  }
}

/** The user, when the request may manage tokens: a token with fewer abilities may not. */
function manager() {
  const user = Auth.userOrFail()
  if (!user.tokenCan('*')) {
    throw new ForbiddenException(
      'Only the session, or a token that can do everything, manages tokens.',
    )
  }
  return user
}
