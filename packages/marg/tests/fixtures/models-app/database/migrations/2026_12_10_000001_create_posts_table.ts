import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.foreignId('editor_id').nullable().constrained('users').nullOnDelete()
      table.string('title')
      table.text('body').nullable()
      table.boolean('published').default(false)
      table.json('meta').nullable()
      table.dateTime('published_at').nullable()
      table.date('publish_on').nullable()
      table.integer('votes').default(0)
      table.timestamps()
    }),

  down: (schema) => schema.drop('posts'),
})
