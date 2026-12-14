/** marg/auth: Login (sessions, remember me, API tokens), passwords, policies and policy checks. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'

export type {
  AuthenticatableConstructor,
  HasApiTokens,
  UserChecks,
} from './authenticatable.js'
export { Authenticatable } from './authenticatable.js'
export type { AuthorizationOptions } from './authorizer.js'
export { authorize, can, cannot } from './checks.js'
export type { AuthOptions, AuthRequest, LoginOptions } from './current-user.js'
export { Auth } from './current-user.js'
export { Hash } from './hash.js'
export type {
  CreateTokenOptions,
  NewAccessToken,
  PersonalAccessTokenConstructor,
  TokenAbilities,
} from './personal-access-token.js'
export { PersonalAccessToken } from './personal-access-token.js'
export { AuthenticationException, TokenMismatchException } from './request-auth.js'
export {
  AuthorizationException,
  AuthorizationResponse,
  allow,
  deny,
  denyAsNotFound,
  denyWithStatus,
} from './responses.js'
export type {
  AbilityFor,
  AbilityOf,
  AuthTypes,
  BeforeResult,
  ClassAbility,
  CurrentUser,
  ModelAbility,
  PolicyChecks,
  PolicyResult,
  PolicyTarget,
} from './types.js'
