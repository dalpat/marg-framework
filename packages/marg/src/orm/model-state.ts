/**
 * What Marg keeps about each model instance, out of sight: whether it is in the database, its
 * values when it was read (to save only what changed) and its loaded relations.
 * @internal
 */
import type { ModelClassLike } from './table-info.js'

export interface ModelState {
  exists: boolean
  /** The values read from the database (or last saved), to find what changed. */
  original: Record<string, unknown>
  /** Loaded relations, by name: a model, `null` or a list. */
  readonly relations: Map<string, unknown>
}

const states = new WeakMap<object, ModelState>()

export function stateOf(model: object): ModelState {
  let state = states.get(model)
  if (state === undefined) {
    state = { exists: false, original: {}, relations: new Map() }
    states.set(model, state)
  }
  return state
}

/** Makes a model instance from values read from the database. */
export function hydrate<M extends object>(
  model: ModelClassLike,
  attributes: Record<string, unknown>,
): M {
  const instance = new model() as M
  Object.assign(instance, attributes)
  const state = stateOf(instance)
  state.exists = true
  state.original = snapshot(attributes)
  return instance
}

/**
 * A copy of the values to compare with later. Objects (JSON values, Dates) are copied deeply, so
 * a change inside one (`post.meta.theme = 'dark'`) shows as a change when the model is saved.
 */
export function snapshot(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    if (value instanceof Date) copy[key] = new Date(value.getTime())
    else if (typeof value === 'object' && value !== null) {
      try {
        copy[key] = structuredClone(value)
      } catch {
        copy[key] = value // not cloneable (a function inside): compared as it is
      }
    } else copy[key] = value
  }
  return copy
}

/** Late-bound parts, so the query, relation and model files can use each other. */
export const runtime: {
  loadRelations?: (models: readonly object[], paths: readonly string[]) => Promise<void>
  factoryFor?: (model: ModelClassLike) => unknown
} = {}
