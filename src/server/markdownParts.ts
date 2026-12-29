/** What reaches past a blank line, or what a text means as a whole: a definition, or HTML that opens a line. */
const WHOLE = /\]:|\r|^ {0,3}<[a-z/!?]/im
/** A fence at the start of a line: it opens one at the top level, whatever came before it. */
const FENCE = /^(`{3,}(?!.*`)|~{3,})/
/** A fence after space or a list's or quote's marks: whose it is, and where it ends, this does not work out. */
const INNER_FENCE = /^[ \t>*+\-\d.)]+(?:`{3}|~{3})/
/** The start of a list's item, in a quote or not: whether it is one can depend on the block before it. */
const ITEM = /^(?:>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$))/

/**
 * Markdown cut into parts that read, each on its own and one after the other, as the whole does: a part starts at a
 * line with no space before it that follows a blank one, where every block but a fence has ended. A list stays in
 * one part, and a list or a quote with what is before it. A text where that is not certain stays in one part, from
 * the place it stops being certain. Joined, the parts are the text.
 */
export function markdownParts(text: string): string[] {
  if (WHOLE.test(text)) return [text]
  const parts: string[] = []
  let start = 0
  let fence = ''
  let blankBefore = false
  for (let at = 0; at < text.length; ) {
    const newline = text.indexOf('\n', at)
    const next = newline < 0 ? text.length : newline + 1
    const line = text.slice(at, newline < 0 ? next : newline)
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
      if (close?.startsWith(fence)) fence = ''
      blankBefore = false
    } else {
      if (blankBefore && /^\S/.test(line) && !ITEM.test(line)) {
        parts.push(text.slice(start, at))
        start = at
      }
      if (INNER_FENCE.test(line)) break
      fence = FENCE.exec(line)?.[1] ?? ''
      blankBefore = /^[ \t]*$/.test(line)
    }
    at = next
  }
  parts.push(text.slice(start))
  return parts
}
