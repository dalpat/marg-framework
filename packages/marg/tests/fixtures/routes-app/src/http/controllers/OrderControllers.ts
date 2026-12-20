import { Param } from '@nestjs/common'

/** Routes that overlap: the most specific one wins, whatever the order they are written in. */
export class OrderController {
  show(@Param('order') order: string) {
    return { action: 'order', order }
  }

  featured() {
    return { action: 'featured orders' }
  }

  itemsFeatured() {
    return { action: 'featured items' }
  }

  item(@Param('item') item: string) {
    return { action: 'item', item }
  }
}

export class ThingController {
  index() {
    return { action: 'things' }
  }

  show(@Param('thing') thing: string) {
    return { action: 'thing', thing }
  }
}

export class SpecialController {
  special() {
    return { action: 'special thing' }
  }

  featuredPosts() {
    return { action: 'featured posts' }
  }
}

export class FileController {
  all(@Param('path') path: string[]) {
    return { action: 'all', path }
  }

  one(@Param('file') file: string) {
    return { action: 'one', file }
  }
}
