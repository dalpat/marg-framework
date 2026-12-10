import { test } from 'marg/testing'

test('GET /api/hello says hello', async ({ app }) => {
  const response = await app.getJson('/api/hello')

  response.assertOk().assertJson({ message: 'Hello from Marg' })
})
