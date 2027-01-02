import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'

/**
 * The two buttons that move a row of a list up and down, last on the row and before the one that deletes it. The
 * focus stays with the row that moved: on the button pressed, or on the other one at an end of the list. The tip is
 * on a span around each button: a disabled one hears no pointer.
 */
export function MoveButtons({
  item,
  index,
  count,
  onMove,
}: {
  /** The row's name, in the buttons' own names. */
  item: string
  index: number
  count: number
  onMove: (by: -1 | 1) => void
}) {
  const { t } = useTranslation()
  const up = useRef<HTMLButtonElement>(null)
  const down = useRef<HTMLButtonElement>(null)
  const moved = useRef<-1 | 1 | null>(null)
  useEffect(() => {
    if (moved.current === null) return
    const pressed = moved.current === -1 ? up.current : down.current
    moved.current = null
    ;(pressed?.disabled ? (pressed === up.current ? down : up).current : pressed)?.focus()
  }, [index])
  const move = (by: -1 | 1) => {
    moved.current = by
    onMove(by)
  }
  return (
    <span className="flex shrink-0">
      <Tip content={t('lists.moveUp')}>
        <span className="inline-flex">
          <Button
            ref={up}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('lists.moveItemUp', { item })}
            disabled={index === 0}
            onClick={() => move(-1)}
          >
            <ArrowUp />
          </Button>
        </span>
      </Tip>
      <Tip content={t('lists.moveDown')}>
        <span className="inline-flex">
          <Button
            ref={down}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('lists.moveItemDown', { item })}
            disabled={index === count - 1}
            onClick={() => move(1)}
          >
            <ArrowDown />
          </Button>
        </span>
      </Tip>
    </span>
  )
}
