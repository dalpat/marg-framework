import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('users', (table) => {
      table.id()
      table.string('name')
      table.string('email').unique()
      table.timestamp('email_verified_at').nullable()
      table.string('password')
      table.string('remember_token', 100).nullable()
      table.timestamps()
    }),

  down: (schema) => schema.dropIfExists('users'),
})
