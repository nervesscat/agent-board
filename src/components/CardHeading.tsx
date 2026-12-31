import { useContext, type ReactNode } from 'react'

import { BlocksOf } from '#/lib/project'

/**
 * A card's title as a heading, so that a screen reader can go from card to card: under the page's name, or
 * under the project's where the page shows several. Only the words: a count or a button beside them is not part
 * of the name. It takes its look from the card's title around it.
 */
export function CardHeading({ id, children }: { id?: string; children: ReactNode }) {
  const several = useContext(BlocksOf) !== undefined
  return (
    <span id={id} role="heading" aria-level={several ? 3 : 2}>
      {children}
    </span>
  )
}
