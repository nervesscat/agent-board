/** Names in the order a person counts them: "Area 2" before "Area 10", as files are listed. */
export const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
