import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    await schema.create('tags', (table) => {
      table.id()
      table.string('name').unique()
    })
    await schema.create('post_tag', (table) => {
      table.foreignId('post_id').constrained().cascadeOnDelete()
      table.foreignId('tag_id').constrained().cascadeOnDelete()
    })
  },

  down: async (schema) => {
    await schema.drop('post_tag')
    await schema.drop('tags')
  },
})
