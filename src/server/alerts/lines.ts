/** The lines a notification lists, and how many more there are past `most`. */
export const lines = (items: string[], most = 8) =>
  items.length > most ? [...items.slice(0, most), `and ${items.length - most} more`] : items
