/**
 * `User.factory()` must work however the model was imported. The starter's `User` imports only
 * `marg/auth`, so this file imports nothing from `marg/orm` (each test file loads its own modules).
 */
import { expect, test } from 'vitest'
import { Authenticatable } from '../src/auth/index.js'

class Member extends Authenticatable<'users'> {}

test('Model.factory() gives a factory when only marg/auth is imported', () => {
  const factory = Member.factory()
  expect(factory).toBeDefined()
  expect(typeof factory.count).toBe('function')
  expect(typeof factory.create).toBe('function')
})
