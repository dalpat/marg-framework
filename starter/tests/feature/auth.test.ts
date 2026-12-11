import { test } from 'marg/testing'
import { User } from '../../src/models/User.js'

test('a guest can register', async ({ app }) => {
  const response = await app.postJson('/api/register', {
    name: 'Asha',
    email: 'asha@example.com',
    password: 'a-good-password',
    passwordConfirmation: 'a-good-password',
  })

  response.assertCreated().assertJsonPath('email', 'asha@example.com')
  await app.assertDatabaseHas('users', { email: 'asha@example.com' })
  await app.assertAuthenticated()
})

test('a user can log in', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.postJson('/api/login', { email: user.email, password: 'password' })

  response.assertOk()
  await app.assertAuthenticated(user)
})

test('a wrong password is refused', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.postJson('/api/login', { email: user.email, password: 'wrong' })

  response.assertInvalid(['email'])
  await app.assertGuest()
})

test('a user can see their own account', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.actingAs(user).getJson('/api/user')

  response.assertOk().assertJsonPath('id', user.id)
})

test('a guest cannot see /api/user', async ({ app }) => {
  const response = await app.getJson('/api/user')

  response.assertUnauthorized()
})

test('an API client (Insomnia, a mobile app) gets a token and uses it', async ({ app }) => {
  const user = await User.factory().create()
  app.asApiClient() // no cookies, no CSRF: a Bearer token instead

  const response = await app.postJson('/api/token', {
    email: user.email,
    password: 'password',
    deviceName: 'phone',
  })

  response.assertCreated()
  const { token } = response.json<{ token: string }>()
  ;(await app.withToken(token).getJson('/api/user')).assertOk().assertJsonPath('id', user.id)
})
