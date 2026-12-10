/**
 * The rule builder and the validator, without an app (`unique` and `exists` need a database:
 * see requests-app.test.ts).
 */
import { UnprocessableEntityException } from '@nestjs/common'
import { describe, expect, test } from 'vitest'
import { type Rules, rule, ValidationException, validate } from '../src/validation/index.js'

/** The errors `validate` throws, or `undefined` when the input passes. */
async function errorsOf(rules: Rules, input: unknown) {
  try {
    await validate(rules, input)
    return undefined
  } catch (error) {
    if (!(error instanceof ValidationException)) throw error
    return error.errors
  }
}

/** The one message of `field`. */
async function messageOf(rules: Rules, input: unknown, field = Object.keys(rules)[0] ?? '') {
  return (await errorsOf(rules, input))?.[field]?.[0]
}

test('a failure is a 422 with Laravel’s JSON: the first message, "(and N more errors)", errors per field', async () => {
  const rules = {
    title: rule.string().required(),
    teamName: rule.string().required(),
    users: rule.array(rule.object({ email: rule.string().required().email() })),
  }
  const failure = await validate(rules, { users: [{ email: 'ok@example.com' }, { email: 'nope' }] })
    .then(() => undefined)
    .catch((error: unknown) => error)

  expect(failure).toBeInstanceOf(ValidationException)
  expect(failure).toBeInstanceOf(UnprocessableEntityException)
  const exception = failure as ValidationException
  expect(exception.getStatus()).toBe(422)
  expect(exception.getResponse()).toEqual({
    message: 'The title field is required. (and 2 more errors)',
    errors: {
      title: ['The title field is required.'],
      teamName: ['The team name field is required.'],
      'users.1.email': ['The users.1.email field must be a valid email address.'],
    },
  })
  expect(exception.message).toBe('The title field is required. (and 2 more errors)')

  // One more error: singular. One error: no count.
  await expect(
    validate({ a: rule.string().required(), b: rule.string().required() }, {}),
  ).rejects.toThrow('The a field is required. (and 1 more error)')
  await expect(validate({ a: rule.string().required() }, {})).rejects.toThrow(
    /^The a field is required\.$/,
  )
})

test('only the fields the rules name come out, also inside objects and lists', async () => {
  const data = await validate(
    {
      title: rule.string().required(),
      author: rule.object({ name: rule.string() }),
      tags: rule.array(rule.object({ id: rule.integer() })),
    },
    {
      title: 'Hello',
      isAdmin: true,
      author: { name: 'Asha', role: 'admin' },
      tags: [{ id: 1, secret: 'x' }],
    },
  )
  expect(data).toEqual({ title: 'Hello', author: { name: 'Asha' }, tags: [{ id: 1 }] })
  // Input that is not an object gives no fields.
  expect(await validate({ title: rule.string() }, ['a'])).toEqual({})
})

describe('presence', () => {
  test('required: missing, null, empty text and empty lists fail; 0 and false pass', async () => {
    const rules = { value: rule.string().required() }
    for (const input of [{}, { value: null }, { value: '' }, { value: '   ' }]) {
      expect(await messageOf(rules, input)).toBe('The value field is required.')
    }
    expect(await messageOf({ value: rule.array(rule.string()).required() }, { value: [] })).toBe(
      'The value field is required.',
    )
    expect(await validate({ value: rule.integer().required() }, { value: 0 })).toEqual({ value: 0 })
    expect(await validate({ value: rule.boolean().required() }, { value: false })).toEqual({
      value: false,
    })
  })

  test('without required, a field may be missing (and is left out); null needs nullable()', async () => {
    expect(await validate({ body: rule.string() }, {})).toEqual({})
    expect(await validate({ body: rule.string() }, { body: undefined })).toEqual({})
    expect(await messageOf({ body: rule.string() }, { body: null })).toBe(
      'The body field must be a string.',
    )
    expect(await validate({ body: rule.string().nullable() }, { body: null })).toEqual({
      body: null,
    })
    // required + nullable: the field must be sent, but may be null.
    expect(await validate({ body: rule.string().required().nullable() }, { body: null })).toEqual({
      body: null,
    })
    expect(await messageOf({ body: rule.string().required().nullable() }, {})).toBe(
      'The body field is required.',
    )
  })

  test('sometimes (PATCH): a missing field is skipped; a sent one is checked, required included', async () => {
    const rules = { title: rule.string().required().sometimes().max(5) }
    expect(await validate(rules, {})).toEqual({})
    expect(await validate(rules, { title: 'Hi' })).toEqual({ title: 'Hi' })
    expect(await messageOf(rules, { title: '' })).toBe('The title field is required.')
    expect(await messageOf(rules, { title: 'Too long' })).toBe(
      'The title field must not be greater than 5 characters.',
    )
  })
})

describe('each rule', () => {
  test('string, min, max, between (characters)', async () => {
    expect(await messageOf({ name: rule.string() }, { name: 5 })).toBe(
      'The name field must be a string.',
    )
    expect(await messageOf({ name: rule.string().min(3) }, { name: 'ab' })).toBe(
      'The name field must be at least 3 characters.',
    )
    expect(await messageOf({ name: rule.string().max(3) }, { name: 'abcd' })).toBe(
      'The name field must not be greater than 3 characters.',
    )
    expect(await messageOf({ name: rule.string().between(2, 3) }, { name: 'a' })).toBe(
      'The name field must be between 2 and 3 characters.',
    )
    // Characters, not bytes.
    expect(await validate({ name: rule.string().max(2) }, { name: 'é🙂' })).toEqual({ name: 'é🙂' })
  })

  test('integer and number (also from query-string text), min, max, between (values)', async () => {
    expect(await validate({ age: rule.integer() }, { age: '42' })).toEqual({ age: 42 })
    expect(await messageOf({ age: rule.integer() }, { age: 4.5 })).toBe(
      'The age field must be an integer.',
    )
    expect(await messageOf({ age: rule.integer() }, { age: '4.5' })).toBe(
      'The age field must be an integer.',
    )
    expect(await messageOf({ age: rule.integer().min(18) }, { age: 17 })).toBe(
      'The age field must be at least 18.',
    )
    expect(await messageOf({ age: rule.integer().max(130) }, { age: 131 })).toBe(
      'The age field must not be greater than 130.',
    )
    expect(await validate({ price: rule.number() }, { price: '1.5' })).toEqual({ price: 1.5 })
    expect(await messageOf({ price: rule.number() }, { price: 'cheap' })).toBe(
      'The price field must be a number.',
    )
    expect(await messageOf({ price: rule.number().between(0, 10) }, { price: 11 })).toBe(
      'The price field must be between 0 and 10.',
    )
  })

  test('boolean (also 1/0 and text), date (a Date)', async () => {
    expect(
      await validate(
        { a: rule.boolean(), b: rule.boolean(), c: rule.boolean(), d: rule.boolean() },
        { a: true, b: 0, c: '1', d: 'false' },
      ),
    ).toEqual({ a: true, b: false, c: true, d: false })
    expect(await messageOf({ a: rule.boolean() }, { a: 'yes' })).toBe(
      'The a field must be true or false.',
    )
    const { day } = await validate({ day: rule.date() }, { day: '2026-12-10T09:30:00Z' })
    expect(day).toEqual(new Date('2026-12-10T09:30:00Z'))
    expect(await messageOf({ day: rule.date() }, { day: 'tomorrow' })).toBe(
      'The day field must be a valid date.',
    )
  })

  test('email, url, regex', async () => {
    expect(await validate({ email: rule.string().email() }, { email: 'a@b.co' })).toEqual({
      email: 'a@b.co',
    })
    expect(await messageOf({ email: rule.string().email() }, { email: 'a@' })).toBe(
      'The email field must be a valid email address.',
    )
    expect(await messageOf({ site: rule.string().url() }, { site: 'example.com' })).toBe(
      'The site field must be a valid URL.',
    )
    expect(
      await validate({ site: rule.string().url() }, { site: 'https://example.com/a?b=1' }),
    ).toEqual({ site: 'https://example.com/a?b=1' })
    // A /g pattern does not remember its last match between values.
    const code = rule.string().regex(/^[A-Z]{3}$/g)
    expect(await validate({ a: code, b: code }, { a: 'ABC', b: 'XYZ' })).toEqual({
      a: 'ABC',
      b: 'XYZ',
    })
    expect(await messageOf({ code }, { code: 'abc' })).toBe('The code field format is invalid.')
  })

  test('in and enum', async () => {
    const status = rule.string().in(['draft', 'published'])
    expect(await validate({ status }, { status: 'draft' })).toEqual({ status: 'draft' })
    expect(await messageOf({ status }, { status: 'deleted' })).toBe(
      'The selected status is invalid.',
    )

    enum Kind {
      News = 'news',
      Blog = 'blog',
    }
    expect(await validate({ kind: rule.enum(Kind) }, { kind: 'blog' })).toEqual({ kind: Kind.Blog })
    expect(await messageOf({ kind: rule.enum(Kind) }, { kind: 'Blog' })).toBe(
      'The selected kind is invalid.',
    )
    // Numbers from a query string.
    expect(await validate({ level: rule.enum([1, 2, 3]) }, { level: '2' })).toEqual({ level: 2 })
  })

  test('confirmed: <name>Confirmation (or <name>_confirmation for snake_case), not in the output', async () => {
    const rules = { password: rule.string().confirmed() }
    expect(
      await validate(rules, { password: 'secret12', passwordConfirmation: 'secret12' }),
    ).toEqual({ password: 'secret12' })
    expect(await messageOf(rules, { password: 'secret12', passwordConfirmation: 'other' })).toBe(
      'The password field confirmation does not match.',
    )
    expect(
      await validate(
        { new_password: rule.string().confirmed() },
        { new_password: 'a', new_password_confirmation: 'a' },
      ),
    ).toEqual({ new_password: 'a' })
  })

  test('array (with item rules) and object (nested): dot keys in errors', async () => {
    const rules = {
      tags: rule.array(rule.string().max(3)).min(1).max(2),
      address: rule.object({ city: rule.string().required(), zip: rule.string().regex(/^\d{5}$/) }),
    }
    expect(await errorsOf(rules, { tags: ['ok', 'long one'], address: { zip: '1' } })).toEqual({
      'tags.1': ['The tags.1 field must not be greater than 3 characters.'],
      'address.city': ['The address.city field is required.'],
      'address.zip': ['The address.zip field format is invalid.'],
    })
    expect(await errorsOf(rules, { tags: [], address: 'Pune' })).toEqual({
      tags: ['The tags field must have at least 1 items.'],
      address: ['The address field must be an object.'],
    })
    expect(await messageOf(rules, { tags: ['a', 'b', 'c'] })).toBe(
      'The tags field must not have more than 2 items.',
    )
    expect(await messageOf(rules, { tags: 'a' })).toBe('The tags field must be an array.')
  })
})

test('custom messages per rule, labels and placeholders', async () => {
  const rules = {
    title: rule
      .string()
      .required()
      .message('Please enter a :attribute.')
      .max(5)
      .message(':Attribute: at most :max.'),
    email: rule
      .string()
      .required()
      .email()
      .message('That is not an :attribute.')
      .label('email address'),
    teamName: rule.string().required(),
  }
  expect(await errorsOf(rules, { email: 'x' })).toEqual({
    title: ['Please enter a title.'],
    email: ['That is not an email address.'],
    teamName: ['The team name field is required.'],
  })
  expect(await messageOf(rules, { title: 'Too long' })).toBe('Title: at most 5.')
  // The label is used by every message of the field.
  expect(await messageOf(rules, { title: 'a', teamName: 'x' }, 'email')).toBe(
    'The email address field is required.',
  )
})

test('rules are values: a rule kept in a variable can start others', async () => {
  const name = rule.string().max(10)
  const rules = { first: name.required(), last: name }
  expect(await validate(rules, { first: 'Asha' })).toEqual({ first: 'Asha' })
  expect(await messageOf(rules, {}, 'first')).toBe('The first field is required.')
})
