import { ForbiddenException, HttpCode, NotFoundException, Param } from '@nestjs/common'
import { Auth } from 'marg/auth'
import type { CreateTokenRequest } from '../requests/CreateTokenRequest.js'

// API tokens for scripts and mobile apps: send them as `Authorization: Bearer <token>`.
export class TokenController {
  /** GET /api/tokens: the user's tokens (never the secret part). */
  index() {
    return Auth.userOrFail().tokens().get()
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

  /** DELETE /api/token: revokes the token this request uses (an API logout). */
  @HttpCode(204)
  async revoke() {
    const token = Auth.userOrFail().currentAccessToken()
    if (token === null) {
      throw new NotFoundException(
        'This request has no API token. Send Authorization: Bearer <token>.',
      )
    }
    await token.delete()
  }

  /** DELETE /api/tokens/:token: revokes one of the user's tokens. */
  @HttpCode(204)
  async destroy(@Param('token') id: string) {
    const deleted = await Auth.userOrFail().tokens().where('id', Number(id)).delete()
    if (deleted === 0) throw new NotFoundException()
  }
}
