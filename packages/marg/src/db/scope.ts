import { AsyncLocalStorage } from 'node:async_hooks'
import type { AnyKysely } from './schema.js'

/**
 * The connection that code running now must use, instead of the app's connection pool: the open
 * transaction of `DB.transaction()`, or the connection a migration runs on. Node's
 * `AsyncLocalStorage` carries it through every `await`, so nobody passes a `trx` around.
 * @internal
 */
export interface ConnectionScope {
  /** The app's connection pool this scope belongs to (an app in a test may run next to another). */
  readonly owner: AnyKysely
  /** Where queries go: the transaction, or the migration's connection. */
  readonly db: AnyKysely
  /** A transaction is open on `db`, so a nested `DB.transaction()` makes a savepoint. */
  readonly inTransaction: boolean
  /** Tables may change while the scope runs (a migration): read the columns again each time. */
  readonly tablesMayChange: boolean
  /** Counts savepoints, so each one gets its own name. */
  savepoints: number
}

const scopes = new AsyncLocalStorage<ConnectionScope>()

/** The scope of the code running now, if it belongs to `owner`. @internal */
export function currentScope(owner: AnyKysely | undefined): ConnectionScope | undefined {
  const scope = scopes.getStore()
  return scope !== undefined && scope.owner === owner ? scope : undefined
}

/** Runs `work` with every query of `owner`'s models and `DB` going to `scope.db`. @internal */
export function runInScope<Result>(
  scope: Omit<ConnectionScope, 'savepoints'>,
  work: () => Result,
): Result {
  return scopes.run({ ...scope, savepoints: 0 }, work)
}
