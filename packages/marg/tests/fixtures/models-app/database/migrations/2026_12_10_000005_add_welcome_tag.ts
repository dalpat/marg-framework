import { migration } from 'marg/db'
import { Tag } from '../../src/models/Tag.js'

// Data in a migration: models use the migration's own connection and transaction.
export default migration({
  up: async () => {
    await Tag.create({ name: 'welcome' })
  },

  down: async () => {
    await Tag.query().where('name', 'welcome').delete()
  },
})
