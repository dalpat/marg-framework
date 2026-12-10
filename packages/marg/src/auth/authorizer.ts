/**
 * Runs policy checks: the app-wide `before()`, then the policy's `before()`, then its method.
 * @internal
 */
import type { INestApplicationContext } from '@nestjs/common'
import { currentFacadeRoot } from '../core/facade.js'
import { tableForClass } from '../orm/naming.js'
import { type AuthorizationResponse, deny, toResponse } from './responses.js'
import type { BeforeResult, CurrentUser } from './types.js'

/** `createApp({ authorization: { … } })`. */
export interface AuthorizationOptions {
  /**
   * Runs before every policy check, like Laravel's `Gate::before`: `true` allows, `false` denies,
   * `undefined` lets the policy decide. For example, a super-admin may do everything:
   *
   * ```ts
   * authorization: {
   *   before: async (user: User) => ((await user.hasRole('super-admin')) ? true : undefined),
   * }
   * ```
   *
   * It is not called for guests.
   */
  before?(user: CurrentUser, ability: string, model: unknown): BeforeResult | Promise<BeforeResult>
}

type PolicyClass = abstract new (...args: never[]) => object
type PolicyMethod = (...args: unknown[]) => unknown

/** The token under which the running app's authorizer is bound. @internal */
export const authorizerToken = Symbol.for('marg.authorizer')

/** One app's policy checks. `startApp` makes one. @internal */
export class Authorizer {
  private nest: INestApplicationContext | undefined
  private readonly created = new Map<PolicyClass, object>()

  constructor(
    private readonly options: AuthorizationOptions = {},
    /** Policy methods (and `before`) whose user parameter is optional: guests are let in. */
    private readonly guestMethods: ReadonlyMap<unknown, ReadonlySet<string>> = new Map(),
    /**
     * Model class -> its policy class, from `extends Model<'posts', PostPolicy>` (read at
     * start-up). `undefined` outside a running app.
     */
    private readonly links?: ReadonlyMap<unknown, PolicyClass>,
  ) {}

  /** Nest has created the app: policies come from its container (so they get injection). */
  useContainer(nest: INestApplicationContext) {
    this.nest = nest
  }

  /** The answer for `user` (`null` for a guest) doing `ability` on `model` (a class or a model). */
  async inspect(
    user: object | null,
    ability: string,
    model: unknown,
  ): Promise<AuthorizationResponse> {
    const before = this.options.before
    if (user !== null && before !== undefined) {
      const result = await before(user as CurrentUser, ability, model)
      if (result !== undefined && result !== null) return toResponse(result)
    }

    const policyClass = this.policyClassOf(model)
    const policy = this.policy(policyClass) as Record<string, unknown>
    const guests = this.guestMethods.get(policyClass)

    const policyBefore = policy.before
    if (typeof policyBefore === 'function' && (user !== null || guests?.has('before'))) {
      const result: unknown = await (policyBefore as PolicyMethod).call(policy, user, ability)
      if (result !== undefined && result !== null) return toResponse(result)
    }

    const method = ability === 'before' || ability === 'constructor' ? undefined : policy[ability]
    if (typeof method !== 'function') {
      throw new Error(
        `${policyClass.name} has no method '${ability}'. Add \`${ability}(user: User…)\` to it.`,
      )
    }
    // Guests are denied, unless the method says the user may be missing (`user: User | null`).
    if (user === null && !guests?.has(ability)) return deny()
    const args = typeof model === 'function' ? [user] : [user, model]
    return toResponse(await (method as PolicyMethod).apply(policy, args))
  }

  /** The policy instance: from Nest's container, or made here when it needs nothing. */
  private policy(policyClass: PolicyClass): object {
    if (this.nest !== undefined) {
      try {
        return this.nest.get(policyClass, { strict: false })
      } catch {
        // Not registered (its file is outside src/policies and no model linked it at start-up).
      }
    }
    let policy = this.created.get(policyClass)
    if (policy === undefined) {
      if (policyClass.length > 0) {
        throw new Error(
          `Marg can't make ${policyClass.name}: it has constructor parameters, but Marg did not ` +
            "find it at start-up. Put it in src/policies/ and name it in its model's extends line " +
            `(\`extends Model<'posts', ${policyClass.name}>\`).`,
        )
      }
      policy = new (policyClass as unknown as new () => object)()
      this.created.set(policyClass, policy)
    }
    return policy
  }

  /**
   * The policy class of a model class or model: the one its `extends` line names (or a parent
   * model's, for a model that extends another model).
   */
  private policyClassOf(model: unknown): PolicyClass {
    const modelClass =
      typeof model === 'function'
        ? model
        : typeof model === 'object' && model !== null
          ? model.constructor
          : undefined
    for (
      let current: unknown = modelClass;
      typeof current === 'function' && current !== Function.prototype;
      current = Object.getPrototypeOf(current)
    ) {
      const policy = this.links?.get(current)
      if (policy !== undefined) return policy
    }
    const name = typeof modelClass === 'function' ? modelClass.name : String(model)
    if (this.links === undefined) {
      throw new Error(
        `Marg does not know the policy of ${name}: no app is running. Marg links each model to ` +
          "its policy (`extends Model<'posts', PostPolicy>`) when the app starts. Start it first " +
          "(in a test: `await startApp('bootstrap/app.ts')`).",
      )
    }
    const table =
      (modelClass as { table?: unknown } | undefined)?.table ?? tableForClass(name || 'Model')
    throw new Error(
      `${name} has no policy. Name it in the model's extends line: ` +
        `\`class ${name} extends Model<'${String(table)}', ${name}Policy>\` ` +
        `(src/models/${name}.ts), with the policy in src/policies/${name}Policy.ts.`,
    )
  }
}

const withoutApp = new Authorizer()

/** The running app's authorizer; outside an app, one that says to start the app first. */
export function currentAuthorizer(): Authorizer {
  return (currentFacadeRoot()?.boundValue(authorizerToken) as Authorizer | undefined) ?? withoutApp
}
