import { NotFoundException } from '@nestjs/common'

/**
 * `findOrFail()` and `firstOrFail()` found nothing. It is Nest's `NotFoundException`, so a
 * controller that does not catch it answers 404, like Laravel's `ModelNotFoundException`.
 */
export class ModelNotFoundException extends NotFoundException {
  override readonly name = 'ModelNotFoundException'

  constructor(
    /** The model class name, like `Post`. */
    readonly model: string,
    /** The ids that were asked for (empty for `firstOrFail()`). */
    readonly ids: readonly unknown[] = [],
  ) {
    super(
      ids.length === 0
        ? `No ${model} found.`
        : `No ${model} found with id ${ids.map((id) => String(id)).join(', ')}.`,
    )
  }
}

/**
 * A relation was read before it was loaded. Marg never runs a hidden query: load the relation
 * with `.with('author')` (or `post.load('author')`) first.
 */
export class RelationNotLoadedError extends Error {
  override readonly name = 'RelationNotLoadedError'

  constructor(model: string, relation: string) {
    super(
      `The relation '${relation}' of ${model} is not loaded, and Marg never loads it behind your ` +
        `back (no hidden queries). Load it with the query: ${model}.query().with('${relation}'), ` +
        `or on the model: await ${lowerFirst(model)}.load('${relation}').`,
    )
  }
}

/** A model, relation or column is used the wrong way (a typo in JavaScript, a missing column…). */
export class ModelError extends Error {
  override readonly name = 'ModelError'
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1)
}
