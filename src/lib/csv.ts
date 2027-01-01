/** More rows than this are read as text: a table of them takes the browser too long to draw. */
const MAX_ROWS = 2000

/**
 * The rows of a CSV or TSV file: fields between quotes hold commas, line ends and doubled quotes. The separator is a tab
 * in a .tsv, else whichever of comma and semicolon (a spreadsheet's in much of Europe) the first line has more of. Null
 * for what is no table: one column, or more rows than are drawn.
 */
export function csvRows(text: string, tabs = false): string[][] | null {
  const source = text.replace(/^﻿/, '')
  const first = source.slice(0, source.search(/\r|\n|$/))
  const count = (mark: string) => first.split(mark).length
  const separator = tabs ? '\t' : count(';') > count(',') ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const endField = () => {
    row.push(field)
    field = ''
  }
  const endRow = () => {
    endField()
    // An empty line is no row.
    if (row.length > 1 || row[0]) rows.push(row)
    row = []
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quoted) {
      if (c !== '"') field += c
      else if (source[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (c === '"' && !field) quoted = true
    else if (c === separator) endField()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && source[i + 1] === '\n') i++
      endRow()
      if (rows.length > MAX_ROWS) return null
    } else field += c
  }
  if (field || row.length) endRow()
  // A quote that never closes took the rest of the file with it: the file is read as it is.
  if (quoted || rows.length < 1 || rows[0]!.length < 2) return null
  return rows
}
