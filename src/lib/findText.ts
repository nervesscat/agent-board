/**
 * A text as a search reads it: in any casing, and without the accents a person leaves out while typing ("busqueda"
 * finds "búsqueda"). Only the Latin, Greek and Cyrillic marks go: in other scripts a mark is a vowel, part of the word.
 */
export const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase()

/**
 * Whether every word of `query` is somewhere in one of the texts, in any order: a person who looks for "cart session"
 * remembers two words of "Keep the cart when the session expires", not the sentence. An empty query finds all.
 */
export function hasWords(query: string, ...texts: string[]): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const folded = texts.map(fold)
  return words.every((word) => folded.some((text) => text.includes(word)))
}
