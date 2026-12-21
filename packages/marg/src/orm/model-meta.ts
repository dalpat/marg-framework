/**
 * What Marg learns about a model class the first time it is used: its relation methods and its
 * scopes. Nothing is registered by hand.
 * @internal
 */
import { RelationNotLoadedError } from './errors.js'
import { stateOf } from './model-state.js'

export interface ModelMeta {
  /** Relation methods by name (`author`), as the class defines them. */
  readonly relations: ReadonlyMap<string, (...args: unknown[]) => unknown>
  /** Scopes by query method name (`scopePublished` is `published`). */
  readonly scopes: ReadonlyMap<string, (...args: unknown[]) => unknown>
}

const metas = new WeakMap<object, ModelMeta>()
/** Relation methods found per prototype (each prototype is changed once). */
const prototypeRelations = new WeakMap<object, Map<string, (...args: unknown[]) => unknown>>()

/** A method that returns `this.belongsTo(…)`, `this.hasMany(…)`… is a relation. */
const relationSource = /\bthis\s*\.\s*(belongsTo|hasOne|hasMany|belongsToMany)\s*\(/

/** The prototype of Marg's model base: the search for relations and scopes stops there. */
let basePrototype: object | undefined

export function setModelBase(prototype: object) {
  basePrototype = prototype
}

/** True for a model (`post`), not a model class. */
export function isModel(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || basePrototype === undefined) return false
  return Object.prototype.isPrototypeOf.call(basePrototype, value)
}

/** True for a model class (`Post`), not Marg's base itself. */
export function isModelClass(value: unknown): value is { prototype: object; name: string } {
  if (typeof value !== 'function' || basePrototype === undefined) return false
  const prototype: unknown = (value as { prototype?: unknown }).prototype
  return (
    typeof prototype === 'object' &&
    prototype !== null &&
    prototype !== basePrototype &&
    Object.prototype.isPrototypeOf.call(basePrototype, prototype)
  )
}

/** The relation and scope methods of a model class (read once). */
export function modelMeta(modelClass: { prototype: object }): ModelMeta {
  let meta = metas.get(modelClass)
  if (meta !== undefined) return meta
  const relations = new Map<string, (...args: unknown[]) => unknown>()
  const scopes = new Map<string, (...args: unknown[]) => unknown>()
  // From the base class down, so a subclass wins.
  const chain: object[] = []
  for (
    let prototype: object | null = modelClass.prototype;
    prototype !== null && prototype !== basePrototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    chain.unshift(prototype)
  }
  for (const prototype of chain) {
    for (const [name, method] of relationMethodsOf(prototype)) relations.set(name, method)
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const match = /^scope([A-Z].*)$/.exec(name)
      const method = Object.getOwnPropertyDescriptor(prototype, name)?.value
      if (match?.[1] !== undefined && typeof method === 'function') {
        scopes.set(match[1].charAt(0).toLowerCase() + match[1].slice(1), method)
      }
    }
  }
  meta = { relations, scopes }
  metas.set(modelClass, meta)
  return meta
}

/**
 * Finds the relation methods of one prototype and puts an accessor in their place: reading
 * `post.author` gives the loaded relation; calling `post.author()` still gives the relation query;
 * reading anything from an unloaded `post.author` throws a clear error (no hidden queries).
 */
function relationMethodsOf(prototype: object) {
  let found = prototypeRelations.get(prototype)
  if (found !== undefined) return found
  found = new Map()
  prototypeRelations.set(prototype, found)
  for (const name of Object.getOwnPropertyNames(prototype)) {
    if (name === 'constructor') continue
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
    const method = descriptor?.value
    if (
      typeof method !== 'function' ||
      !relationSource.test(Function.prototype.toString.call(method))
    ) {
      continue
    }
    found.set(name, method)
    Object.defineProperty(prototype, name, {
      configurable: true,
      enumerable: false,
      get(this: object) {
        const relations = stateOf(this).relations
        if (relations.has(name)) return relations.get(name)
        return relationCaller(this, name, method)
      },
      set(this: object, value: unknown) {
        stateOf(this).relations.set(name, value)
      },
    })
  }
  return found
}

/** The relation whose method is running now: `belongsTo()` guesses its key from the name. */
let runningRelation: string | undefined

/** Calls a relation method of a model, telling the relation its name. */
export function callRelation(
  model: object,
  name: string,
  method: (...args: unknown[]) => unknown,
  args: readonly unknown[] = [],
): unknown {
  const before = runningRelation
  runningRelation = name
  try {
    return method.apply(model, args as unknown[])
  } finally {
    runningRelation = before
  }
}

/** The name of the relation method that is running now, if any. */
export function runningRelationName() {
  return runningRelation
}

const callers = new WeakMap<object, Map<string, unknown>>()

/** `post.author` before it is loaded: callable (`post.author()`), but reading from it throws. */
function relationCaller(model: object, name: string, method: (...args: unknown[]) => unknown) {
  let byName = callers.get(model)
  if (byName === undefined) {
    byName = new Map()
    callers.set(model, byName)
  }
  let caller = byName.get(name)
  if (caller === undefined) {
    const call = (...args: unknown[]) => callRelation(model, name, method, args)
    caller = new Proxy(call, {
      get(target, property) {
        if (
          typeof property === 'symbol' ||
          property === 'call' ||
          property === 'apply' ||
          property === 'bind'
        ) {
          return Reflect.get(target, property)
        }
        throw new RelationNotLoadedError(model.constructor.name, name)
      },
    })
    byName.set(name, caller)
  }
  return caller
}
