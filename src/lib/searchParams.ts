import { parseSearchWith } from '@tanstack/react-router'

/**
 * How an address value is read: JSON, as the router reads it, with one change. JSON reads `1.0` as 1 and `1e3`
 * as 1000, so a text value that looks like a number (a tag, the search) lost its spelling. A value is a number
 * only when it is written as the number it is: `3` is still 3, while `1.0`, `1e3` and `12345678901234567890`
 * stay the text they were typed as.
 */
const readValue = (text: string): unknown => {
  const value: unknown = JSON.parse(text)
  return typeof value === 'number' && String(value) !== text ? text : value
}

/** The router's `parseSearch` (see router.tsx): every route's address values are read this way. */
export const parseSearch = parseSearchWith(readValue)
