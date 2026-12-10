import { migration } from 'marg/db'

// API tokens (`user.createToken()`). Only a SHA-256 hash of each token is kept.
export default migration({
  up: (schema) =>
    schema.create('personal_access_tokens', (table) => {
      table.id()
      table.string('tokenable_type')
      table.foreignId('tokenable_id')
      table.string('name')
      table.string('token', 64).unique()
      table.json('abilities').nullable()
      table.timestamp('last_used_at').nullable()
      table.timestamp('expires_at').nullable().index()
      table.timestamps()
      table.index(['tokenable_type', 'tokenable_id'])
    }),

  down: (schema) => schema.dropIfExists('personal_access_tokens'),
})
