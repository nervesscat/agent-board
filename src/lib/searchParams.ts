import { parseSearchWith } from '@tanstack/react-router'

/**
 * The params whose value is text, typed by hand or by the board: a tag, the search, an assignee. A value of these
 * keeps its spelling: JSON reads `1.0` as 1 and `1e3` as 1000, so a text that looks like a number lost the way it
 * was typed. Every other param reads as the router always has (a number is a number: `?result=1.0` is 1).
 */
const TEXT_PARAMS = ['tag', 'q', 'who'] as const

/** The router's default reading of an address (JSON, see parseSearchWith) of every route. */
const readJson = parseSearchWith(JSON.parse)

/**
 * The params that are a list of tags or names (`tag`, `who`): a value that is not a string is the text the address holds.
 * Every value of such a param is a list item, so a bracketed text (`[1,2]`) keeps its own spelling too.
 */
const LIST_PARAMS = ['tag', 'who'] as const

/**
 * The router's `parseSearch` (see router.tsx): every route's address values are read as JSON, except for the text
 * params. A number spelled differently from the number (`1.0`, `1e3`) is the text the address holds, for every text
 * param (`tag`, `q`, `who`). A list param (`tag`, `who`) also reads any other JSON reading (`[1,2]`, `true`, `null`), or
 * a param given twice, as the text the address holds. The search (`q`) keeps the rest as before: a JSON object or array
 * there is no search, so the list stays whole, as the features page has always done. A number spelled as itself (`3`,
 * `2024`) stays a number, as before, and the text consumers (the Roadmap's TEXT schema, the features page) take either.
 */
export const parseSearch = (searchStr: string): Record<string, unknown> => {
  const parsed: Record<string, unknown> = { ...readJson(searchStr) }
  const raw = new URLSearchParams(searchStr)
  for (const key of TEXT_PARAMS) {
    const value = parsed[key]
    if (!raw.has(key) || typeof value === 'string') continue
    // A number spelled as itself (`?tag=2024`) stays a number; any other spelling of a number is the text typed.
    if (typeof value === 'number') {
      if (String(value) !== raw.get(key)) parsed[key] = raw.get(key)
      continue
    }
    // Any other JSON reading (an array, an object, a boolean, null), or a list param given twice (an array), is the
    // text of a list param. The search keeps those as the router always read them (no search).
    if ((LIST_PARAMS as readonly string[]).includes(key)) {
      // Given twice, each value is an item: a comma or a percent sign inside one is encoded (%2C, %25), so it stays one
      // item in the list and reads back as typed. Nothing else is encoded: a space reads as it does given once.
      const values = raw.getAll(key)
      const items = values.map((v) => v.replace(/[%,]/g, (c) => encodeURIComponent(c)))
      parsed[key] = values.length > 1 ? items.join(',') : values[0]
    }
  }
  return parsed
}
