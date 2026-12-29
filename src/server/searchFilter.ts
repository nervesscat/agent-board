/**
 * A quick look at raw markdown that says whether a search can find a needle in it at all, so that the parser only
 * reads the texts that may hold it. It never says no to a text the parser would find the needle in; it may say yes
 * to one it would not.
 *
 * It reads the raw text once, following every way the needle could be spelled out in it (one bit per length of the
 * needle found so far). What the parser does to a text on its way to plain words is one of these:
 *
 * - It drops or adds white space: neither the needle nor the text keeps any here.
 * - It drops a mark (`*`, `#`, a table's `|`, a link's brackets): each such character can count or be skipped (SOFT).
 * - It drops words: a link's target and title, a definition, a label, a fence's language, a list's number, a
 *   `<br>`. What was found before a place such a part can start (STARTS, an end of line) can go on after any
 *   later place one can end (ENDS, an end of line). Which start goes with which end is not worked out.
 * - It turns an entity into the characters it stands for: a few are known (NAMED), any other may be anything.
 *
 * Every other character stays, in its order, so the needle needs it there.
 */

/** Marks that can be dropped on their own. */
const SOFT = '\\*_~`#<>|[]()!+-=:'
/** Where a part whose words are dropped can start; a list's number starts a line, a `<br>` is looked for by name. */
const STARTS = '[]`~'
/** Where such a part can end. */
const ENDS = ')].>'

/** Longer needles are looked for by their first characters: one bit each, in a 32-bit number. */
const MAX_BITS = 31

const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/y
/** The entities people write, with what each can be in any casing (`&Lt;` is not `&lt;`); white space is nothing. */
const NAMED = new Map([
  ['&amp;', '&'],
  ['&quot;', '"'],
  ['&apos;', "'"],
  ['&lt;', '<≪'],
  ['&gt;', '>≫'],
  ['&nbsp;', ''],
])
/** The most characters any other entity becomes: two of them, each written as two code units. */
const ENTITY_LENGTH = 4

const [SOFT_BIT, START_BIT, END_BIT, SPACE_BIT, LINE_BIT] = [1, 2, 4, 8, 16]
const KIND = new Uint8Array(128)
for (const c of SOFT) KIND[c.charCodeAt(0)]! |= SOFT_BIT
for (const c of STARTS) KIND[c.charCodeAt(0)]! |= START_BIT
for (const c of ENDS) KIND[c.charCodeAt(0)]! |= END_BIT
for (const c of ' \t\v\f\n\r') KIND[c.charCodeAt(0)]! |= SPACE_BIT
for (const c of '\n\r') KIND[c.charCodeAt(0)]! |= LINE_BIT
/** What a text holds that drops or adds words, a `<br>` aside. */
const WORD_CHANGER = /[[&`~]|\d[.)]/
const AMP = 38
const LT = 60

/** Lower case, with the two small sigmas as one: which of them a capital becomes depends on what is around it. */
const folded = (s: string) => s.toLowerCase().replaceAll('ς', 'σ')

/** Whether a text may hold `needle` (lower case) once its markdown is read: see above. */
export function textFilter(needle: string): (text: string) => boolean {
  const pattern = folded(needle).replace(/\s+/g, '').slice(0, MAX_BITS)
  if (!pattern) return () => true
  const ascii = new Int32Array(128)
  const others = new Map<number, number>()
  for (let i = 0; i < pattern.length; i++) {
    const code = pattern.charCodeAt(i)
    if (code < 128) ascii[code]! |= 1 << i
    else others.set(code, (others.get(code) ?? 0) | (1 << i))
  }
  const maskOf = (chars: string) =>
    [...chars].reduce((mask, c) => mask | (ascii[c.charCodeAt(0)] ?? others.get(c.charCodeAt(0)) ?? 0), 0)
  // A NUL is read as U+FFFD.
  ascii[0]! |= others.get(0xfffd) ?? 0
  const whole = 1 << (pattern.length - 1)
  const plainNeedle = /^\p{ASCII}*$/u.test(needle)

  return (raw) => {
    const text = folded(raw)
    // An ASCII needle on both sides of a cell's line break is found only in a text that has a word changer too.
    const breaks = text.includes('<br') && (!plainNeedle || WORD_CHANGER.test(text))
    // Bit i: the text read so far ends with the needle's first i + 1 characters, whatever was dropped on the way.
    let found = 0
    // The same, at any place before this one where a dropped part can have started.
    let before = 0
    let entityEnd = -1
    let afterEntity = 0
    for (let i = 0; i < text.length; i++) {
      if (i === entityEnd) found |= afterEntity
      const code = text.charCodeAt(i)
      if (code >= 128) {
        const mask = others.get(code)
        if (mask !== undefined) found = ((found << 1) | 1) & mask
        else if (!/\s/.test(text[i]!)) found = 0
      } else {
        const kind = KIND[code]!
        if (kind & SPACE_BIT) {
          if (kind & LINE_BIT) {
            before |= found
            found = before
          }
          continue
        }
        if (code === AMP) {
          ENTITY.lastIndex = i
          const entity = ENTITY.exec(text)
          if (entity) {
            entityEnd = i + entity[0].length
            afterEntity = found
            const known = NAMED.get(entity[0])
            if (known) afterEntity = ((found << 1) | 1) & maskOf(known)
            else if (known === undefined)
              for (let n = 0; n < ENTITY_LENGTH; n++) afterEntity |= (afterEntity << 1) | 1
            if (afterEntity & whole) return true
          }
        }
        const next = ((found << 1) | 1) & ascii[code]!
        found = kind & SOFT_BIT ? found | next : next
        if (kind & START_BIT || (breaks && code === LT && text.startsWith('br', i + 1))) before |= found
        if (kind & END_BIT) found |= before
      }
      if (found & whole) return true
    }
    return false
  }
}
