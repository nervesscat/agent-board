import { MARK, MARK_VIEW_BOX } from '#/lib/brandMark'

/**
 * CrossBoard's mark: a green toy board with a yellow cable that joins two of its six pegs. Its colours are its
 * own, the same in every look, and it reads on any of them. Size it through `className`.
 */
export function CrossBoardMark({ className = 'size-5' }: { className?: string }) {
  return (
    <svg
      viewBox={MARK_VIEW_BOX}
      className={className}
      aria-hidden="true"
      // The drawing the icons are made from (src/lib/brandMark.ts): a constant, nothing a person wrote.
      dangerouslySetInnerHTML={{ __html: MARK }}
    />
  )
}
