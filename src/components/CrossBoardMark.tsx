import { MARK_VIEW_BOX, PAGE_MARK } from '#/lib/brandMark'

/**
 * CrossBoard's mark: a toy board with a cable that joins two of its six pegs. Its board, its cable and its pegs
 * take the colours of the look on the page (`--mark-board`, `--mark-cable`, `--mark-peg` and the rest, which each
 * look sets for light and dark), so it changes with the look at once. Size it through `className`.
 */
export function CrossBoardMark({ className = 'size-5' }: { className?: string }) {
  return (
    <svg
      viewBox={MARK_VIEW_BOX}
      className={className}
      aria-hidden="true"
      // The one drawing of src/lib/brandMark.ts: a constant, nothing a person wrote.
      dangerouslySetInnerHTML={{ __html: PAGE_MARK }}
    />
  )
}
