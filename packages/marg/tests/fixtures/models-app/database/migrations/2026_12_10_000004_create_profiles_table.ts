import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('profiles', (table) => {
      table.id()
      table.foreignId('user_id').unique().constrained().cascadeOnDelete()
      table.string('bio')
    }),

  down: (schema) => schema.drop('profiles'),
})
