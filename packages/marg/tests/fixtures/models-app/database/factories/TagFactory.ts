import { factory } from 'marg/orm'
import { Tag } from '../../src/models/Tag.js'

export default factory(Tag, (fake) => ({
  name: `${fake.word.noun()}-${fake.string.alphanumeric(8)}`,
}))
