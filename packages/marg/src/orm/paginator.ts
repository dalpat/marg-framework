/** Where a page was asked for: the request's URL, so page links point to the same address. */
export interface PageLocation {
  /** The scheme and host, like `http://localhost:3000`. Empty for links without a host. */
  readonly origin: string
  /** The path and query string, like `/api/posts?page=2&sort=title`. */
  readonly url: string
}

/** One link of `links`: a page, `…` (a gap) or Previous / Next. */
export interface PageLink {
  /** The page's URL; `null` for a gap, or for Previous / Next when there is no such page. */
  readonly url: string | null
  /** `'1'`, `'…'`, `'« Previous'` or `'Next »'`. */
  readonly label: string
  /** The page number; `null` for a gap. */
  readonly page: number | null
  /** True for the current page. */
  readonly active: boolean
}

/** Pages shown on each side of the current page in `links`, like Laravel's `onEachSide(3)`. */
const onEachSide = 3

/**
 * One page of results, from `paginate()`. As JSON it is Laravel's paginator, flat and in
 * camelCase (like Laravel Rust and Go). Page URLs keep the request's other query values:
 *
 * ```json
 * { "data": [...], "currentPage": 2, "perPage": 15, "total": 50, "lastPage": 4, "from": 16, "to": 30,
 *   "path": "http://localhost:3000/api/posts", "firstPageUrl": "…?page=1", "lastPageUrl": "…?page=4",
 *   "nextPageUrl": "…?page=3", "prevPageUrl": "…?page=1",
 *   "links": [{ "url": "…?page=1", "label": "« Previous", "page": 1, "active": false }, …] }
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
    /** The request's URL. Without it (outside a request), links are relative: `/?page=2`. */
    location: PageLocation = { origin: '', url: '/' },
  ) {
    this.#location = location
  }

  /** The request's URL (a private field: `{ ...page }` does not show it). */
  readonly #location: PageLocation

  /**
   * The same page with each item changed, like Laravel's `through()`. The page numbers, URLs and
   * links stay (a spread, `{ ...page, data }`, would lose them):
   *
   * ```ts
   * const page = await Post.query().paginate(15)
   * return page.map((post) => ({ id: post.id, title: post.title }))
   * ```
   */
  map<Result>(change: (item: Item, index: number) => Result): Paginator<Result> {
    return new Paginator(
      this.data.map(change),
      this.total,
      this.perPage,
      this.currentPage,
      this.#location,
    )
  }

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

  /** The URL without the query string, like `http://localhost:3000/api/posts`. */
  get path(): string {
    return this.#location.origin + this.#location.url.split('?')[0]
  }

  /** The URL of a page; the request's other query values stay. */
  url(page: number): string {
    const [path = '/', query = ''] = this.#location.url.split('?')
    const params = new URLSearchParams(query)
    params.set('page', String(page))
    return `${this.#location.origin}${path}?${params.toString()}`
  }

  /** The URL of the next page, or `null` on the last page. */
  get nextPageUrl(): string | null {
    return this.hasMorePages ? this.url(this.currentPage + 1) : null
  }

  /** The URL of the page before, or `null` on the first page. */
  get prevPageUrl(): string | null {
    return this.currentPage > 1 ? this.url(this.currentPage - 1) : null
  }

  /**
   * The links for page buttons, like Laravel's: Previous, the pages (with `…` gaps when there are
   * many), Next.
   */
  get links(): PageLink[] {
    const page = (number: number): PageLink => ({
      url: this.url(number),
      label: String(number),
      page: number,
      active: number === this.currentPage,
    })
    const gap: PageLink = { url: null, label: '...', page: null, active: false }
    const range = (from: number, to: number) =>
      Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => page(from + index))

    const last = this.lastPage
    const current = this.currentPage
    // Laravel's UrlWindow: every page when there are few, else the start, the end and a slider.
    const window = onEachSide + 4
    let pages: PageLink[]
    if (last < onEachSide * 2 + 8) {
      pages = range(1, last)
    } else if (current <= window) {
      pages = [...range(1, window + onEachSide), gap, ...range(last - 1, last)]
    } else if (current > last - window) {
      pages = [...range(1, 2), gap, ...range(last - (window + (onEachSide - 1)), last)]
    } else {
      pages = [
        ...range(1, 2),
        gap,
        ...range(current - onEachSide, current + onEachSide),
        gap,
        ...range(last - 1, last),
      ]
    }
    return [
      {
        url: this.prevPageUrl,
        label: '« Previous',
        page: current > 1 ? current - 1 : null,
        active: false,
      },
      ...pages,
      {
        url: this.nextPageUrl,
        label: 'Next »',
        page: this.hasMorePages ? current + 1 : null,
        active: false,
      },
    ]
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
      path: this.path,
      firstPageUrl: this.url(1),
      lastPageUrl: this.url(this.lastPage),
      nextPageUrl: this.nextPageUrl,
      prevPageUrl: this.prevPageUrl,
      links: this.links,
    }
  }
}
