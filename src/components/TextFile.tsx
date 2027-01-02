import { type ReactNode, useMemo } from 'react'

import { Markdown } from '#/components/Markdown'
import { csvRows } from '#/lib/csv'
import { textKind } from '#/lib/fileKinds'
import { cn } from '#/lib/utils'

/** A longer text is shown as its source: drawing all of it would hold the page up. */
const DRAWN_LIMIT = 200_000
/** A sheet in the page's own colours, as every other text of the board is read. */
const SHEET =
  'h-full w-full max-w-5xl overflow-auto rounded-md bg-background text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-white/70'
/** A number as tables write it, with its currency or percent: "1.234,50 €", "$8.50", "12%". */
const NUMBER = /^-?\p{Sc}?\s?-?\d[\d.,\s]*\s?[%\p{Sc}]?$/u

/** A text file as it is meant to be read: a Markdown text drawn, a table in columns; `plain` for every other. */
export function TextFile({
  name,
  mime,
  text,
  plain,
}: {
  name: string
  mime: string
  text: string
  plain: ReactNode
}) {
  const kind = text.trim() && text.length <= DRAWN_LIMIT ? textKind({ name, mime }) : 'plain'
  const rows = useMemo(
    () => (kind === 'csv' || kind === 'tsv' ? csvRows(text, kind === 'tsv') : null),
    [kind, text],
  )
  if (kind === 'markdown')
    return (
      <div data-viewer-text="" tabIndex={0} className={cn(SHEET, 'p-4 sm:p-6')}>
        <Markdown>{text}</Markdown>
      </div>
    )
  return rows ? <Rows rows={rows} /> : plain
}

function Rows({ rows: [head, ...rows] }: { rows: string[][] }) {
  // A column of numbers stands on its right edge, as in a spreadsheet.
  const numbers = head!.map((_, c) => rows.length > 0 && rows.every((r) => !r[c] || NUMBER.test(r[c]!)))
  const cell = (c: number) => cn('px-3 py-1.5 align-top', numbers[c] && 'text-right tabular-nums')
  return (
    <div data-viewer-text="" tabIndex={0} className={SHEET}>
      <table className="min-w-full text-left text-sm">
        <thead className="sticky top-0 bg-background shadow-[0_1px_0_var(--border)]">
          <tr>
            {head!.map((name, c) => (
              <th key={c} className={cn(cell(c), 'font-medium whitespace-nowrap')}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className="border-t first:border-t-0">
              {row.map((value, c) => (
                <td key={c} className={cell(c)}>
                  <span
                    className={cn(
                      'block max-w-96 wrap-anywhere',
                      value.length <= 24 ? 'whitespace-nowrap' : 'min-w-56',
                    )}
                  >
                    {value}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
