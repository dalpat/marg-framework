/**
 * One page of results, from `paginate()`. As JSON it is Laravel's paginator, in camelCase:
 *
 * ```json
 * { "data": [...], "currentPage": 2, "perPage": 15, "total": 50, "lastPage": 4, "from": 16, "to": 30 }
 * ```
 */
export class Paginator<Item> {
  constructor(
    /** The items on this page. */
    readonly data: Item[],
    /** How many items there are on all pages. */
    readonly total: number,
    readonly perPage: number,
    readonly currentPage: number,
  ) {}

  /** The number of the last page (1 when there are no items). */
  get lastPage(): number {
    return Math.max(1, Math.ceil(this.total / this.perPage))
  }

  /** The position of the first item on this page (counting from 1), or `null` for an empty page. */
  get from(): number | null {
    return this.data.length === 0 ? null : (this.currentPage - 1) * this.perPage + 1
  }

  /** The position of the last item on this page, or `null` for an empty page. */
  get to(): number | null {
    return this.data.length === 0 ? null : (this.currentPage - 1) * this.perPage + this.data.length
  }

  /** True when there is a page after this one. */
  get hasMorePages(): boolean {
    return this.currentPage < this.lastPage
  }

  toJSON() {
    return {
      data: this.data,
      currentPage: this.currentPage,
      perPage: this.perPage,
      total: this.total,
      lastPage: this.lastPage,
      from: this.from,
      to: this.to,
    }
  }
}
