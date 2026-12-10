import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('comments', (table) => {
      table.id()
      table.foreignId('post_id').constrained().cascadeOnDelete()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.text('body')
      table.boolean('approved').default(true)
      table.timestamps()
    }),

  down: (schema) => schema.drop('comments'),
})
