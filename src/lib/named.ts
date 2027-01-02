/**
 * The accessible name of an icon that stands once on every row: what it does, then which row it does it to
 * ("Hold: #12"). Its tooltip shows the action alone, as the row beside it says the rest.
 */
export const named = (action: string, what: string): string => `${action}: ${what}`
