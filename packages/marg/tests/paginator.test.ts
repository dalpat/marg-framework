/** The paginator's page URLs and links, like Laravel's (`onEachSide(3)`). */
import { expect, test } from 'vitest'
import { Paginator } from '../src/orm/index.js'

const location = { origin: 'https://shop.test', url: '/api/posts?sort=new&page=9&tag=a%20b' }
const labels = (page: number, lastPage: number) =>
  new Paginator(Array(10).fill(0), lastPage * 10, 10, page, location).links.map(
    (link) => link.label,
  )

test('page URLs are full URLs that keep the other query values', () => {
  const page = new Paginator([1, 2], 30, 2, 9, location)
  expect(page.path).toBe('https://shop.test/api/posts')
  expect(page.url(10)).toBe('https://shop.test/api/posts?sort=new&page=10&tag=a+b')
  expect(page.toJSON()).toMatchObject({
    firstPageUrl: 'https://shop.test/api/posts?sort=new&page=1&tag=a+b',
    lastPageUrl: 'https://shop.test/api/posts?sort=new&page=15&tag=a+b',
    nextPageUrl: 'https://shop.test/api/posts?sort=new&page=10&tag=a+b',
    prevPageUrl: 'https://shop.test/api/posts?sort=new&page=8&tag=a+b',
  })
})

test('links: every page when there are few, else the start, a window and the end', () => {
  expect(labels(2, 5)).toEqual(['« Previous', '1', '2', '3', '4', '5', 'Next »'])
  expect(labels(3, 20)).toEqual([
    '« Previous',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    '...',
    '19',
    '20',
    'Next »',
  ])
  expect(labels(10, 20)).toEqual([
    '« Previous',
    '1',
    '2',
    '...',
    '7',
    '8',
    '9',
    '10',
    '11',
    '12',
    '13',
    '...',
    '19',
    '20',
    'Next »',
  ])
  expect(labels(18, 20)).toEqual([
    '« Previous',
    '1',
    '2',
    '...',
    '11',
    '12',
    '13',
    '14',
    '15',
    '16',
    '17',
    '18',
    '19',
    '20',
    'Next »',
  ])
  const links = new Paginator([1], 200, 10, 10, location).links
  expect(links.find((link) => link.active)).toEqual({
    url: 'https://shop.test/api/posts?sort=new&page=10&tag=a+b',
    label: '10',
    page: 10,
    active: true,
  })
  expect(links.find((link) => link.label === '...')).toEqual({
    url: null,
    label: '...',
    page: null,
    active: false,
  })
})

test('map() changes the items and keeps the rest; a spread shows no internal field', () => {
  const page = new Paginator([1, 2], 30, 2, 9, location)
  const mapped = page.map((item) => ({ id: item, double: item * 2 }))
  expect(mapped.toJSON()).toEqual({
    ...page.toJSON(),
    data: [
      { id: 1, double: 2 },
      { id: 2, double: 4 },
    ],
  })
  expect(mapped.nextPageUrl).toBe(page.nextPageUrl)
  expect(Object.keys({ ...page })).toEqual(['data', 'total', 'perPage', 'currentPage'])
})
