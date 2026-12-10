import { expect, test } from 'vitest'
import { createEnv, type EnvironmentVariables } from '../src/core/env.js'

function envWith(variables: EnvironmentVariables) {
  const problems: string[] = []
  return { env: createEnv(variables, problems), problems }
}

test('env.string reads text, with a default or undefined', () => {
  const { env, problems } = envWith({ APP_NAME: 'Shop', EMPTY: '' })

  expect(env.string('APP_NAME', 'Marg')).toBe('Shop')
  expect(env.string('MISSING', 'Marg')).toBe('Marg')
  expect(env.string('MISSING')).toBeUndefined()
  expect(env.string('EMPTY', 'Marg')).toBe('Marg') // an empty value counts as not set
  expect(problems).toEqual([])
})

test('env.integer reads whole numbers only', () => {
  const { env, problems } = envWith({ PORT: '8080', NEGATIVE: '-5', BAD: 'abc', DECIMAL: '1.5' })

  expect(env.integer('PORT', 3000)).toBe(8080)
  expect(env.integer('NEGATIVE')).toBe(-5)
  expect(env.integer('MISSING', 3000)).toBe(3000)
  expect(env.integer('MISSING')).toBeUndefined()
  expect(env.integer('BAD', 3000)).toBe(3000)
  expect(env.integer('DECIMAL')).toBeUndefined()
  expect(problems).toEqual([
    "BAD must be an integer, got 'abc'",
    "DECIMAL must be an integer, got '1.5'",
  ])
})

test('env.number reads any number', () => {
  const { env, problems } = envWith({ RATE: '0.25', BAD: 'fast' })

  expect(env.number('RATE', 1)).toBe(0.25)
  expect(env.number('MISSING', 1)).toBe(1)
  expect(env.number('MISSING')).toBeUndefined()
  expect(env.number('BAD')).toBeUndefined()
  expect(problems).toEqual(["BAD must be a number, got 'fast'"])
})

test('env.boolean reads true/false and 1/0', () => {
  const { env, problems } = envWith({ ON: 'true', OFF: 'FALSE', ONE: '1', ZERO: '0', BAD: 'maybe' })

  expect(env.boolean('ON', false)).toBe(true)
  expect(env.boolean('OFF', true)).toBe(false)
  expect(env.boolean('ONE')).toBe(true)
  expect(env.boolean('ZERO')).toBe(false)
  expect(env.boolean('MISSING', true)).toBe(true)
  expect(env.boolean('MISSING')).toBeUndefined()
  expect(env.boolean('BAD', false)).toBe(false)
  expect(problems).toEqual(["BAD must be true or false, got 'maybe'"])
})

test('env.list splits on commas and trims each item', () => {
  const { env, problems } = envWith({ ORIGINS: 'a.com, b.com,,c.com ' })

  expect(env.list('ORIGINS')).toEqual(['a.com', 'b.com', 'c.com'])
  expect(env.list('MISSING', ['localhost'])).toEqual(['localhost'])
  expect(env.list('MISSING')).toBeUndefined()
  expect(problems).toEqual([])
})

test('env.require notes a missing or empty value as a problem', () => {
  const { env, problems } = envWith({ STRIPE_KEY: 'sk_test', EMPTY: '' })

  expect(env.require('STRIPE_KEY')).toBe('sk_test')
  env.require('MISSING_KEY')
  env.require('EMPTY')
  expect(problems).toEqual(['MISSING_KEY is required', 'EMPTY is required'])
})
