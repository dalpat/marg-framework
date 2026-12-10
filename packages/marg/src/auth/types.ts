/**
 * The types of authorization: which class is the user, and the ability names a check takes (a
 * typo is an editor error). A model names its policy in its `extends` line
 * (`Model<'posts', PostPolicy>`), so checks know the policy from both `Post` and `post`.
 */
import type { AnyModel, PolicyOf, TableOf } from '../orm/types.js'
import type { AuthorizationResponse } from './responses.js'

/**
 * Tells Marg which class is the app's user, so `Auth.user()` and `this.user()` in requests are
 * typed. The starter's `src/models/User.ts` fills it in:
 *
 * ```ts
 * declare module 'marg/auth' {
 *   interface AuthTypes {
 *     user: User
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: the app's src/models/User.ts adds `user`.
export interface AuthTypes {}

/** The app's user (from `AuthTypes`), or `object` when the app has not said. */
export type CurrentUser = AuthTypes extends { user: infer User extends object } ? User : object

/** What a policy method may give. `undefined` and `null` deny. */
export type PolicyResult = boolean | AuthorizationResponse | null | undefined

/** What `before()` may give: `true` allows, `false` (or a denial) denies, `undefined` asks the policy. */
// biome-ignore lint/suspicious/noConfusingVoidType: a before() that returns nothing asks the policy.
export type BeforeResult = boolean | AuthorizationResponse | null | undefined | void

type AnyFunction = (...args: never[]) => unknown

/** The ability names of a policy: its methods, except `before`. */
export type AbilityOf<Policy> = {
  [K in keyof Policy]-?: K extends 'before' ? never : Policy[K] extends AnyFunction ? K : never
}[keyof Policy] &
  string

/** A model class: `Post` itself. */
export type ModelClassLike = abstract new (...args: never[]) => AnyModel

/** The model a model class makes: `Post` for the class `Post`. */
type InstanceOf<C> = C extends abstract new (...args: never[]) => infer M ? M : never

/** The policy of a model class (`Post`): the one its `extends` line names. */
type PolicyOfClass<C> = PolicyOf<InstanceOf<C>>

/** The type error a check on a model without a policy shows. */
type NoPolicy<M> =
  `This model has no policy. Name it second in the model's extends line: Model<'${TableOf<M>}', MyPolicy>.`

/**
 * The abilities checked with the model class (`can('create', Post)`): policy methods that take
 * only the user.
 */
export type ClassAbility<C> = [PolicyOfClass<C>] extends [never]
  ? NoPolicy<InstanceOf<C>>
  : {
      [K in AbilityOf<PolicyOfClass<C>>]: PolicyOfClass<C>[K] extends (...args: infer A) => unknown
        ? A['length'] extends 0 | 1
          ? K
          : never
        : never
    }[AbilityOf<PolicyOfClass<C>>]

/**
 * The abilities checked with a model (`can('update', post)`): policy methods whose second
 * parameter is a model of the same table.
 */
export type ModelAbility<M> = [PolicyOf<M>] extends [never]
  ? NoPolicy<M>
  : {
      [K in AbilityOf<PolicyOf<M>>]: PolicyOf<M>[K] extends (...args: infer A) => unknown
        ? A extends [unknown, infer Target, ...unknown[]]
          ? TableOf<NonNullable<Target>> extends TableOf<M>
            ? K
            : never
          : never
        : never
    }[AbilityOf<PolicyOf<M>>]

/** What a check takes: a model class (`Post`) or a model (`post`). */
export type PolicyTarget = ModelClassLike | AnyModel

/**
 * The abilities a check on `T` takes: for the class (`can('create', Post)`), policy methods that
 * take only the user; for a model (`can('update', post)`), those that also take the model.
 */
export type AbilityFor<T> = T extends ModelClassLike ? ClassAbility<T> : ModelAbility<T>

/**
 * Policy checks for one user. `can('create', Post)` takes the model class (for policy methods
 * that take only the user); `can('update', post)` takes a model.
 */
export interface PolicyChecks {
  /** True when the user may do it: `await user.can('update', post)`. */
  can<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<boolean>
  /** True when the user may not do it. */
  cannot<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<boolean>
  /** The policy's whole answer, with its message and status (Laravel's `Gate::inspect`). */
  inspect<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<AuthorizationResponse>
}
