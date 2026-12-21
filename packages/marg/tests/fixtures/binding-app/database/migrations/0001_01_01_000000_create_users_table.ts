import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    await schema.create('users', (table) => {
      table.id()
      table.string('name')
      table.string('email').unique()
      table.timestamp('email_verified_at').nullable()
      table.string('password')
      table.string('remember_token', 100).nullable()
      table.timestamps()
    })

    // Login sessions: one row per logged-in session (`SESSION_DRIVER=database`).
    await schema.create('sessions', (table) => {
      table.string('id').primary()
      table.foreignId('user_id').nullable().index()
      table.string('ip_address', 45).nullable()
      table.text('user_agent').nullable()
      table.text('payload')
      table.integer('last_activity').index()
    })
  },

  down: async (schema) => {
    await schema.dropIfExists('sessions')
    await schema.dropIfExists('users')
  },
})
