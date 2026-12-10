import { Model, type Query } from 'marg/orm'
import { Comment } from './Comment.js'
import { Tag } from './Tag.js'
import { User } from './User.js'

export class Post extends Model<'posts'> {
  author() {
    return this.belongsTo(User, 'userId')
  }

  editor() {
    return this.belongsTo(User)
  }

  comments() {
    return this.hasMany(Comment)
  }

  approvedComments() {
    return this.hasMany(Comment).where('approved', true)
  }

  tags() {
    return this.belongsToMany(Tag)
  }

  scopePublished(query: Query<Post>) {
    return query.where('published', true)
  }

  scopePopular(query: Query<Post>, votes = 100) {
    return query.where('votes', '>=', votes)
  }
}
