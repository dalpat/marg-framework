import { migration } from 'marg/db'

// Roles, Spatie style: normal tables and models (the auth-app fixture's policies use them).
export default migration({
  up: async (schema) => {
    await schema.create('roles', (table) => {
      table.id()
      table.string('name').unique()
    })
    await schema.create('role_user', (table) => {
      table.foreignId('role_id').constrained().cascadeOnDelete()
      table.foreignId('user_id').constrained().cascadeOnDelete()
    })
  },

  down: async (schema) => {
    await schema.drop('role_user')
    await schema.drop('roles')
  },
})
