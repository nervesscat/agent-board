/**
 * What was worked out from a text, kept by the text itself: an edited text is another text, so an answer is never
 * an old one. The oldest are dropped first, once the texts kept come to more than `maxChars` characters.
 */
export function textMemo<T>(work: (text: string) => T, maxChars: number) {
  const kept = new Map<string, T>()
  let chars = 0
  return (text: string): T => {
    const known = kept.get(text)
    if (known !== undefined) return known
    const made = work(text)
    if (made === undefined || text.length > maxChars) return made
    kept.set(text, made)
    chars += text.length
    for (const oldest of kept.keys()) {
      if (chars <= maxChars) break
      kept.delete(oldest)
      chars -= oldest.length
    }
    return made
  }
}
