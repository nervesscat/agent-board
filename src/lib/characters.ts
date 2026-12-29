/**
 * The characters an agent can have for a face: the die, the ball and the pawn of the website, and 17 more toys of the
 * same box. The database keeps the key, so a key is never renamed or given to another toy. The order is the picker's,
 * and the order they are handed out in: neighbours differ in shape, in colour and in how light they are.
 */
export const CHARACTERS = [
  'die',
  'ball',
  'pawn',
  'star',
  'tree',
  'rocket',
  'ring',
  'cat',
  'cloud',
  'cone',
  'puzzle',
  'heart',
  'house',
  'mushroom',
  'car',
  'mug',
  'fish',
  'flower',
  'top',
  'rook',
] as const

export type Character = (typeof CHARACTERS)[number]

export const isCharacter = (key: string): key is Character => (CHARACTERS as readonly string[]).includes(key)

/** The character the next agent of a project gets: the first nobody has, or, once all are taken, the least used. */
export function nextCharacter(taken: readonly string[]): Character {
  const uses = (c: Character) => taken.filter((t) => t === c).length
  const fewest = Math.min(...CHARACTERS.map(uses))
  return CHARACTERS.find((c) => uses(c) === fewest)!
}

/**
 * The character an agent shows. One the board does not know (stored by a newer version, or never given) falls to one
 * picked by the agent's id, so it stays the same on every page and through a rename.
 */
export const characterOf = (agent: { id: number; character: string }): Character =>
  isCharacter(agent.character) ? agent.character : CHARACTERS[agent.id % CHARACTERS.length]!
