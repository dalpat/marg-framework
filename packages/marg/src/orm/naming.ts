/**
 * Names, the Laravel way: the table of `Post` is `posts`, of `AirTrafficController`
 * `air_traffic_controllers`, of `Person` `people`. Columns are snake_case in the database and
 * camelCase in TypeScript.
 */

/** `author_id` → `authorId`, `address_line_1` → `addressLine1` (the same rule as the types). */
export function camelCase(name: string): string {
  const [first = '', ...rest] = name.split('_')
  return first + rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
}

/** `authorId` → `author_id`, `AirTrafficController` → `air_traffic_controller`. */
export function snakeCase(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}

/** The table of a model class, guessed like Laravel: the plural of the class name, in snake_case. */
export function tableForClass(className: string): string {
  const words = snakeCase(className).split('_')
  const last = words.pop() ?? ''
  return [...words, plural(last)].join('_')
}

const irregular: Readonly<Record<string, string>> = {
  person: 'people',
  man: 'men',
  woman: 'women',
  child: 'children',
  tooth: 'teeth',
  foot: 'feet',
  mouse: 'mice',
  goose: 'geese',
  ox: 'oxen',
  leaf: 'leaves',
  life: 'lives',
  knife: 'knives',
  wife: 'wives',
  half: 'halves',
  wolf: 'wolves',
  shelf: 'shelves',
  thief: 'thieves',
  criterion: 'criteria',
  phenomenon: 'phenomena',
  datum: 'data',
  medium: 'media',
  analysis: 'analyses',
  crisis: 'crises',
  thesis: 'theses',
  index: 'indices',
  matrix: 'matrices',
  vertex: 'vertices',
  cactus: 'cacti',
  focus: 'foci',
  radius: 'radii',
  quiz: 'quizzes',
  move: 'moves',
  zombie: 'zombies',
  movie: 'movies',
  cookie: 'cookies',
}

const uncountable = new Set([
  'audio',
  'equipment',
  'information',
  'rice',
  'money',
  'species',
  'series',
  'fish',
  'sheep',
  'deer',
  'news',
  'feedback',
  'metadata',
  'software',
  'hardware',
  'traffic',
  'staff',
  'police',
  'data',
  'media',
  'people',
  'children',
])

/** The plural of an English word, like Laravel's `Str::plural` (common words and rules). */
export function plural(word: string): string {
  const lower = word.toLowerCase()
  if (lower === '' || uncountable.has(lower)) return word
  const known = irregular[lower]
  if (known !== undefined) return known
  if (/[^aeiou]y$/.test(lower)) return `${word.slice(0, -1)}ies`
  if (/(s|x|z|ch|sh)$/.test(lower)) return `${word}es`
  if (/[^aeiou]o$/.test(lower) && /(hero|potato|tomato|echo|veto)$/.test(lower)) return `${word}es`
  return `${word}s`
}
