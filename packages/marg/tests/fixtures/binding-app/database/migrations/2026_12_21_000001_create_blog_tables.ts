import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    await schema.create('posts', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.string('title')
      table.text('body').nullable()
      table.integer('votes').default(0)
      table.timestamps()
    })

    await schema.create('comments', (table) => {
      table.id()
      table.foreignId('post_id').constrained().cascadeOnDelete()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.text('body')
      table.timestamps()
    })

    await schema.create('tags', (table) => {
      table.id()
      table.string('name').unique()
      table.uuid('uuid').nullable()
    })

    await schema.create('profiles', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.string('bio')
    })
  },

  down: async (schema) => {
    await schema.drop('profiles')
    await schema.drop('tags')
    await schema.drop('comments')
    await schema.drop('posts')
  },
})
