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
  const known = Object.hasOwn(irregular, lower) ? irregular[lower] : undefined
  if (known !== undefined) return known
  if (/[^aeiou]y$/.test(lower)) return `${word.slice(0, -1)}ies`
  if (/(s|x|z|ch|sh)$/.test(lower)) return `${word}es`
  if (/[^aeiou]o$/.test(lower) && /(hero|potato|tomato|echo|veto)$/.test(lower)) return `${word}es`
  return `${word}s`
}

/** The singular word of each irregular plural: `people` → `person`. */
const irregularSingular = new Map(Object.entries(irregular).map(([single, many]) => [many, single]))

/** Plurals whose singular ends in -ie (not -y): `pies` → `pie`. */
const ieWords = new Set([
  'pies',
  'ties',
  'lies',
  'dies',
  'calories',
  'rookies',
  'selfies',
  'smoothies',
  'brownies',
  'prairies',
  'hippies',
  'goalies',
  'freebies',
  'genies',
  'birdies',
  'aunties',
  'hoodies',
  'lingeries',
])

/**
 * The singular of an English word, like Laravel's `Str::singular` (common words and rules). Only
 * the last word of a snake_case name changes: `blog_posts` → `blog_post`.
 */
export function singular(word: string): string {
  const words = word.split('_')
  const last = words.pop() ?? ''
  return [...words, singularWord(last)].join('_')
}

function singularWord(word: string): string {
  const lower = word.toLowerCase()
  if (lower === 'people' || lower === 'children') return irregularSingular.get(lower) ?? word
  // An acronym: `APIs` → `API`.
  if (/^[A-Z0-9]+s$/.test(word)) return word.slice(0, -1)
  if (lower === '' || uncountable.has(lower) || /(us|is|ss)$/.test(lower)) return word
  const known = irregularSingular.get(lower)
  if (known !== undefined) return known
  if (ieWords.has(lower)) return word.slice(0, -1)
  if (/[^aeiou]ies$/.test(lower)) return `${word.slice(0, -3)}y`
  if (/(cache|niche|ache|psyche|avalanche|moustache)s$/.test(lower)) return word.slice(0, -1)
  if (
    /(ss|x|ch|sh|zz)es$/.test(lower) ||
    /(status|bus|campus|bonus|virus|alias|canvas|gas|lens|atlas)es$/.test(lower) ||
    /(hero|potato|tomato|echo|veto)es$/.test(lower)
  ) {
    return word.slice(0, -2)
  }
  if (lower.endsWith('s')) return word.slice(0, -1)
  return word
}
