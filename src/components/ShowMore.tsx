import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'

/** Opens the rest of what a card shows in part, and folds it again: the same words and arrow in every card. */
export function ShowMore({
  open,
  onToggle,
  controls,
  className,
}: {
  open: boolean
  onToggle: () => void
  /** The id of what it opens. */
  controls?: string
  className?: string
}) {
  const { t } = useTranslation()
  return (
    // Its words start where the card's text does: the button's own padding stands outside.
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn('-ml-2.5', className)}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      {open ? t('workTimeline.card.showLess') : t('workTimeline.card.showMore')}
      <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
    </Button>
  )
}
