import { currentAuthorizer } from './authorizer.js'
import { currentUser } from './current-user.js'
import type { AuthorizationResponse } from './responses.js'
import type { AbilityFor, PolicyTarget } from './types.js'

/**
 * Checks the policy for the current user (a guest too) and throws when denied: Nest answers 403
 * "This action is unauthorized.", the policy's own message, or 404 for `denyAsNotFound()`.
 * For controllers and services:
 *
 * ```ts
 * const post = await Post.findOrFail(id)
 * await authorize('update', post)
 * ```
 */
export async function authorize<T extends PolicyTarget>(
  ability: AbilityFor<T>,
  model: T,
): Promise<void>
export async function authorize(ability: string, model: unknown): Promise<void> {
  ;(await check(currentUser(), ability, model)).authorize()
}

/** True when the current user (a guest too) may do it: `await can('update', post)`. */
export async function can<T extends PolicyTarget>(
  ability: AbilityFor<T>,
  model: T,
): Promise<boolean>
export async function can(ability: string, model: unknown): Promise<boolean> {
  return (await check(currentUser(), ability, model)).allowed
}

/** True when the current user may not do it. */
export async function cannot<T extends PolicyTarget>(
  ability: AbilityFor<T>,
  model: T,
): Promise<boolean>
export async function cannot(ability: string, model: unknown): Promise<boolean> {
  return !(await check(currentUser(), ability, model)).allowed
}

/** Runs a policy check for `user` (`null` for a guest). @internal */
export function check(
  user: object | null,
  ability: string,
  model: unknown,
): Promise<AuthorizationResponse> {
  return currentAuthorizer().inspect(user, ability, model)
}
