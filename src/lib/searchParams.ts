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
 * The router's `parseSearch` (see router.tsx): every route's address values are read as JSON, except that a text
 * param given a number spelled differently from the number (`1.0`, `1e3`, `12345678901234567890`) reads as the text
 * the address holds. A number spelled as itself (`3`, `2024`) stays a number, as before, and the text consumers
 * (the Roadmap's TEXT schema, the features page) take either.
 */
export const parseSearch = (searchStr: string): Record<string, unknown> => {
  const parsed: Record<string, unknown> = { ...readJson(searchStr) }
  const raw = new URLSearchParams(searchStr)
  for (const key of TEXT_PARAMS) {
    const value = parsed[key]
    const text = raw.get(key)
    if (typeof value === 'number' && text !== null && String(value) !== text) parsed[key] = text
  }
  return parsed
}
