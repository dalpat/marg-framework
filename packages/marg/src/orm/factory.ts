/**
 * Model factories, like Laravel's: fake models for seeders and tests.
 *
 * ```ts
 * // database/factories/UserFactory.ts
 * export default factory(User, (fake) => ({
 *   name: fake.person.fullName(),
 *   email: fake.internet.email(),
 * }))
 *
 * await User.factory().count(10).create()
 * ```
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Faker } from '@faker-js/faker'
import { AppCodeLocation } from '../core/app-code.js'
import { findAppFolder } from '../core/app-folder.js'
import { ModelError } from './errors.js'
import type { ModelClass } from './model.js'
import { callRelation, modelMeta } from './model-meta.js'
import { runtime } from './model-state.js'
import { camelCase, plural } from './naming.js'
import { BelongsTo, BelongsToMany, HasMany, HasOne, type IdOrModel } from './relations.js'
import type { ModelClassLike } from './table-info.js'
import type { AnyModel, NewAttributes, RelationName, TableOf } from './types.js'

export type { Faker }

/** The fields a factory gives: every field `create()` needs. A field can be another factory. */
export type FactoryFields<M extends AnyModel> = {
  [K in keyof NewAttributes<TableOf<M>>]: NewAttributes<TableOf<M>>[K] | AnyFactory
}

/** Fields that change some of the factory's values (overrides and states). */
export type FactoryOverrides<M extends AnyModel> = {
  [K in keyof NewAttributes<TableOf<M>>]?: NewAttributes<TableOf<M>>[K] | AnyFactory
}

/** A named state: `unverified: () => ({ emailVerifiedAt: null })`. */
export type FactoryState<M extends AnyModel> = (fake: Faker) => FactoryOverrides<M>

/** Named states of a factory. */
export type FactoryStates<M extends AnyModel> = Record<string, FactoryState<M>>

/** A factory without named states. */
export type NoStates = Record<never, never>

/**
 * The factories of the app, by table, so `User.factory()` knows its named states. A factory file
 * adds itself (`marg make:factory` writes this):
 *
 * ```ts
 * declare module 'marg/orm' {
 *   interface ModelFactories {
 *     users: typeof UserFactory
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: factory files add their factories.
export interface ModelFactories {}

/** What `Post.factory()` gives. */
export type FactoryFor<M extends AnyModel> =
  TableOf<M> extends keyof ModelFactories
    ? ModelFactories[TableOf<M>] extends ModelFactory<M, infer States>
      ? ModelFactory<M, States>
      : ModelFactory<M>
    : ModelFactory<M>

/** A factory with its named states as methods: `User.factory().unverified()`. */
export type ModelFactory<
  M extends AnyModel,
  States extends FactoryStates<M> = NoStates,
  Many extends boolean = false,
> = Factory<M, States, Many> & {
  [K in keyof States]: () => ModelFactory<M, States, Many>
}

/** Any factory. */
export interface AnyFactory {
  readonly [factoryMark]: true
}

const factoryMark = Symbol.for('marg.factory')

interface Definition {
  readonly model: ModelClassLike
  readonly fields: (fake: Faker) => Record<string, unknown>
  readonly states: Readonly<Record<string, (fake: Faker) => Record<string, unknown>>>
}

type Step =
  | { kind: 'state'; name: string }
  | { kind: 'fields'; fields: Record<string, unknown> | ((fake: Faker) => Record<string, unknown>) }

interface FactorySetup {
  readonly count: number | undefined
  readonly steps: readonly Step[]
  readonly has: readonly { factory: Factory<AnyModel>; relation: string | undefined }[]
  readonly for: readonly { parent: object; relation: string | undefined }[]
}

/** Factories by model class, once their file is loaded. */
const definitions = new WeakMap<object, Definition>()
/** Loading factory files, by model class. */
const loading = new WeakMap<object, Promise<Definition>>()

/**
 * A model factory (immutable: each method gives a new one). Run it with `make()` (models not
 * saved) or `create()` (saved).
 */
export class Factory<
  M extends AnyModel,
  States extends FactoryStates<M> = NoStates,
  Many extends boolean = false,
> {
  declare readonly [factoryMark]: true

  /** @internal Use `factory()` or `Post.factory()`. */
  constructor(
    /** @internal */
    readonly model: ModelClassLike,
    /** @internal */
    readonly setup: FactorySetup = { count: undefined, steps: [], has: [], for: [] },
  ) {}

  /** Makes this many models: `create()` and `make()` then give a list. */
  count(count: number): ModelFactory<M, States, true> {
    if (!Number.isInteger(count) || count < 0) {
      throw new ModelError(`count() takes a whole number of 0 or more, got ${count}.`)
    }
    return this.with({ count }) as unknown as ModelFactory<M, States, true>
  }

  /** Changes some values: `state({ published: true })` or `state((fake) => ({ … }))`. */
  state(fields: FactoryOverrides<M> | FactoryState<M>): ModelFactory<M, States, Many> {
    const step: Step = {
      kind: 'fields',
      fields: fields as Record<string, unknown> | ((fake: Faker) => Record<string, unknown>),
    }
    return this.with({ steps: [...this.setup.steps, step] }) as ModelFactory<M, States, Many>
  }

  /**
   * Creates related models with each model: `User.factory().has(Post.factory().count(3))`.
   * The relation is guessed from the model name (`posts`); give it when it differs.
   */
  has(factory: AnyFactory, relation?: RelationName<M>): ModelFactory<M, States, Many> {
    return this.with({
      has: [...this.setup.has, { factory: factory as Factory<AnyModel>, relation }],
    }) as ModelFactory<M, States, Many>
  }

  /**
   * The model belongs to this one (a model, or a factory that creates it):
   * `Post.factory().for(User.factory())`. The relation is guessed from the model name (`user`).
   */
  for(parent: AnyModel | AnyFactory, relation?: RelationName<M>): ModelFactory<M, States, Many> {
    return this.with({
      for: [...this.setup.for, { parent, relation }],
    }) as ModelFactory<M, States, Many>
  }

  /** Makes models without saving them. */
  async make(overrides: FactoryOverrides<M> = {}): Promise<Many extends true ? M[] : M> {
    return this.run(overrides, false)
  }

  /** Makes models and saves them, with their `has` relations. */
  async create(overrides: FactoryOverrides<M> = {}): Promise<Many extends true ? M[] : M> {
    return this.run(overrides, true)
  }

  private with(change: Partial<FactorySetup>): Factory<M, States, Many> {
    return withStates(new Factory<M, States, Many>(this.model, { ...this.setup, ...change }))
  }

  private async run(overrides: object, save: boolean): Promise<Many extends true ? M[] : M> {
    const definition = await definitionOf(this.model)
    const fake = await loadFaker()
    const models: object[] = []
    for (let index = 0; index < (this.setup.count ?? 1); index += 1) {
      models.push(await this.one(definition, fake, overrides, save))
    }
    return (this.setup.count === undefined ? models[0] : models) as Many extends true ? M[] : M
  }

  private async one(definition: Definition, fake: Faker, overrides: object, save: boolean) {
    const fields: Record<string, unknown> = { ...definition.fields(fake) }
    for (const step of this.setup.steps) {
      if (step.kind === 'state') {
        const state = definition.states[step.name]
        if (state === undefined) {
          const known = Object.keys(definition.states).join(', ') || 'none'
          throw new ModelError(
            `The ${this.model.name} factory has no state '${step.name}'. Its states: ${known}.`,
          )
        }
        Object.assign(fields, state(fake))
      } else {
        Object.assign(fields, typeof step.fields === 'function' ? step.fields(fake) : step.fields)
      }
    }
    Object.assign(fields, overrides)

    // The models this one belongs to: set the key (creating the parent first when it is a factory).
    const probe = new (this.model as unknown as new () => object)()
    for (const { parent, relation } of this.setup.for) {
      const parentModel = isFactory(parent)
        ? ((await (parent as Factory<AnyModel>).create()) as object)
        : parent
      const name = relation ?? camelCase(lowerFirst(parentModel.constructor.name))
      const related = relationOf(probe, name, this.model.name)
      if (!(related instanceof BelongsTo)) {
        throw new ModelError(`for(): ${this.model.name}.${name}() must be a belongsTo relation.`)
      }
      fields[related.keyName()] = (parentModel as { id?: unknown }).id
    }

    // A field given as a factory is created, and its id is used.
    for (const [key, value] of Object.entries(fields)) {
      if (isFactory(value)) {
        fields[key] = ((await (value as Factory<AnyModel>).create()) as { id?: unknown }).id
      }
    }

    const model = new (this.model as unknown as new (fields: object) => object)(fields)
    if (!save) return model
    await (model as { save(): Promise<unknown> }).save()

    for (const { factory, relation } of this.setup.has) {
      const name = relation ?? camelCase(lowerFirst(plural(factory.model.name)))
      const related = relationOf(model, name, this.model.name)
      if (related instanceof HasMany || related instanceof HasOne) {
        await factory.create({ [related.keyName()]: (model as { id?: unknown }).id } as never)
      } else if (related instanceof BelongsToMany) {
        const created = await factory.create()
        await related.attach((Array.isArray(created) ? created : [created]) as IdOrModel[])
      } else {
        throw new ModelError(
          `has(): ${this.model.name}.${name}() must be a hasMany, hasOne or belongsToMany relation.`,
        )
      }
    }
    return model
  }
}

/**
 * Describes the factory of a model, in `database/factories/<Model>Factory.ts`. Named states are
 * optional; each one becomes a method: `User.factory().unverified()`.
 *
 * ```ts
 * export default factory(User, (fake) => ({
 *   name: fake.person.fullName(),
 *   email: fake.internet.email(),
 * }), {
 *   unverified: () => ({ emailVerifiedAt: null }),
 * })
 * ```
 */
export function factory<M extends AnyModel, States extends FactoryStates<M> = NoStates>(
  model: ModelClass<M>,
  fields: (fake: Faker) => FactoryFields<M>,
  states?: States,
): ModelFactory<M, States> {
  const definition: Definition = {
    model: model as unknown as ModelClassLike,
    fields: fields as unknown as Definition['fields'],
    states: (states ?? {}) as unknown as Definition['states'],
  }
  definitions.set(model, definition)
  return withStates(new Factory<M, States>(model as unknown as ModelClassLike)) as ModelFactory<
    M,
    States
  >
}

/** `Post.factory()`: the factory of `database/factories/PostFactory.ts`, loaded when it runs. */
runtime.factoryFor = (model) => withStates(new Factory(model))

/** Named states as methods. The factory file may not be loaded yet, so any name is accepted here and checked when the factory runs. */
function withStates<F extends Factory<AnyModel, FactoryStates<AnyModel>, boolean>>(target: F): F {
  return new Proxy(target, {
    get(factory, property, receiver) {
      if (typeof property === 'symbol' || property in factory || notStateNames.has(property)) {
        return Reflect.get(factory, property, receiver)
      }
      return () =>
        (factory as unknown as { with(change: Partial<FactorySetup>): unknown }).with({
          steps: [...factory.setup.steps, { kind: 'state', name: property }],
        })
    },
  })
}

/** Names tools ask for (await, test runners, JSON): never states. */
const notStateNames = new Set([
  'then',
  'catch',
  'finally',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'tagName',
  'constructor',
])

function isFactory(value: unknown): boolean {
  return value instanceof Factory
}

function relationOf(model: object, name: string, modelName: string) {
  const method = modelMeta(model.constructor as { prototype: object }).relations.get(name)
  if (method === undefined) {
    throw new ModelError(
      `${modelName} has no relation '${name}'. Give the relation name as the second argument.`,
    )
  }
  return callRelation(model, name, method)
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/** The factory of a model: from a loaded file, else from `database/factories/<Model>Factory`. */
async function definitionOf(model: ModelClassLike): Promise<Definition> {
  const known = definitions.get(model)
  if (known !== undefined) return known
  let load = loading.get(model)
  if (load === undefined) {
    load = loadFactoryFile(model)
    loading.set(model, load)
    load.catch(() => loading.delete(model))
  }
  return load
}

async function loadFactoryFile(model: ModelClassLike): Promise<Definition> {
  let directory: string
  let extension: string
  try {
    directory = AppCodeLocation.directory
    extension = AppCodeLocation.extension
  } catch {
    throw new ModelError(
      `${model.name}.factory() needs a running app (a test app, or \`marg db:seed\`) to find database/factories/${model.name}Factory.ts. ` +
        'Or import the factory file first.',
    )
  }
  const file = join(directory, 'database', 'factories', `${model.name}Factory${extension}`)
  if (!existsSync(file)) {
    throw new ModelError(
      `${model.name}.factory(): there is no database/factories/${model.name}Factory${extension}. ` +
        `Create it with \`marg make:factory ${model.name}Factory\`.`,
    )
  }
  await import(pathToFileURL(file).href)
  const definition = definitions.get(model)
  if (definition === undefined) {
    throw new ModelError(
      `database/factories/${model.name}Factory${extension} must export \`factory(${model.name}, …)\` for the ${model.name} model it imports.`,
    )
  }
  return definition
}

let faker: Promise<Faker> | undefined

/** `@faker-js/faker`, loaded only when a factory runs (production apps do not need it). */
function loadFaker(): Promise<Faker> {
  faker ??= (async () => {
    const load = async (specifier: string) => ((await import(specifier)) as { faker: Faker }).faker
    try {
      const appFolder = findAppFolder(AppCodeLocation.directory)
      const require = createRequire(join(appFolder, 'package.json'))
      return await load(pathToFileURL(require.resolve('@faker-js/faker')).href)
    } catch {
      try {
        return await load('@faker-js/faker')
      } catch {
        throw new ModelError(
          'Factories need @faker-js/faker for fake data. Install it as a dev dependency: ' +
            '`pnpm add -D @faker-js/faker` (or `npm install -D @faker-js/faker`).',
        )
      }
    }
  })()
  faker.catch(() => {
    faker = undefined
  })
  return faker
}
