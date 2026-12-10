import type { INestApplicationContext, InjectionToken } from '@nestjs/common'

/**
 * The facade base. A facade is a short static name (`Config`, later `Cache`, `Log`, `DB`) that
 * gets the real value or service from the running app, like a Laravel facade.
 *
 * Where the value comes from:
 * 1. values the app bound while it starts, before Nest's container exists (the config is the
 *    first one; Laravel does the same with `$app->instance('config', …)`),
 * 2. else Nest's container, once Nest has created the app. Nest's container is the container:
 *    Marg does not build a second one.
 *
 * Facades never cache what they get, so a restarted app (or a second app in a test) is used at
 * once.
 */

/** The running app, as the facades see it. `startApp` makes one. */
export class FacadeRoot {
  private readonly bound = new Map<InjectionToken, unknown>()
  private nest: INestApplicationContext | undefined

  /** Binds a value for a token before Nest's container exists (like Laravel's `instance()`). */
  bind(token: InjectionToken, value: unknown) {
    this.bound.set(token, value)
  }

  /** Nest has created the app: from now on, facades can get services from its container. */
  useContainer(nest: INestApplicationContext) {
    this.nest = nest
  }

  /** A value bound with `bind()`, or `undefined`. @internal */
  boundValue(token: InjectionToken): unknown {
    return this.bound.get(token)
  }

  /** True when `token` can be resolved now (bound, or Nest's container is there). @internal */
  canResolve(token: InjectionToken): boolean {
    return this.bound.has(token) || this.nest !== undefined
  }

  /** @internal */
  resolve(facadeName: string, token: InjectionToken): unknown {
    if (this.bound.has(token)) return this.bound.get(token)
    if (this.nest === undefined) {
      throw new Error(
        `${facadeName} is not ready yet: the app is still starting. Use ${facadeName} in code ` +
          'that runs after start-up (like a controller method), not at the top of a file.',
      )
    }
    return this.nest.get(token, { strict: false })
  }
}

/** The apps that run now; the last one started is the one facades use. Usually there is one. */
const runningApps: FacadeRoot[] = []

/** The app facades use now (the last one started), if any. @internal */
export function currentFacadeRoot(): FacadeRoot | undefined {
  return runningApps.at(-1)
}

/** Facades use this app from now on, until `stopFacadeRoot` is called for it. */
export function startFacadeRoot() {
  const root = new FacadeRoot()
  runningApps.push(root)
  return root
}

/** The app stopped (or did not start): facades go back to the app that ran before, if any. */
export function stopFacadeRoot(root: FacadeRoot) {
  const index = runningApps.lastIndexOf(root)
  if (index !== -1) runningApps.splice(index, 1)
}

/**
 * Makes a facade: an object whose properties and methods are those of the value behind `token`
 * in the running app.
 *
 * ```ts
 * export const Cache = createFacade<CacheManager>('Cache', CacheManager)
 * ```
 *
 * Read-only: setting or deleting a property through a facade is an error.
 *
 * `fallback` gives a value when no app runs (or the running one has none yet), for facades that
 * must always work, like `Log` in a command.
 */
export function createFacade<Value extends object>(
  name: string,
  token: InjectionToken,
  fallback?: () => Value,
): Value {
  const target = (): object | undefined => {
    const root = runningApps.at(-1)
    if (fallback !== undefined && (root === undefined || !root.canResolve(token))) return fallback()
    if (root === undefined) return undefined
    return root.resolve(name, token) as object
  }
  const valueOrError = () => {
    const value = target()
    if (value === undefined) {
      throw new Error(`${name} is not ready: the app has not started yet.`)
    }
    return value
  }
  const readOnly = () => {
    throw new TypeError(`${name} is read-only.`)
  }

  const handler: ProxyHandler<object> = {
    get(_, property) {
      // Symbols are asked for by tools (await, console.log, test runners), not by app code:
      // answer them quietly, even before the app has started.
      if (typeof property === 'symbol') {
        const value = target()
        return value === undefined ? undefined : Reflect.get(value, property)
      }
      const value = valueOrError()
      const member: unknown = Reflect.get(value, property)
      return typeof member === 'function' ? member.bind(value) : member
    },
    has: (_, property) => property in valueOrError(),
    ownKeys: () => {
      const value = target()
      return value === undefined ? [] : Reflect.ownKeys(value)
    },
    getOwnPropertyDescriptor(_, property) {
      const value = target()
      if (value === undefined) return undefined
      const descriptor = Reflect.getOwnPropertyDescriptor(value, property)
      // A proxy may only call a property non-configurable if its own target has it, so report
      // it as configurable. It stays read-only: `set` and `deleteProperty` refuse.
      return descriptor === undefined ? undefined : { ...descriptor, configurable: true }
    },
    set: readOnly,
    defineProperty: readOnly,
    deleteProperty: readOnly,
    setPrototypeOf: readOnly,
  }
  return new Proxy({}, handler) as Value
}
