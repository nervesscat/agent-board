import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { cn } from '#/lib/utils'

/** Reads a page's list again: one icon, the same on every page that has it. */
export function RefreshButton({
  busy,
  spinning = busy,
  onClick,
}: {
  /** While the list is being read it cannot be asked again. */
  busy: boolean
  /** Whether the icon turns: a page that says it only after a while passes its own. */
  spinning?: boolean
  onClick: () => void
}) {
  const { t } = useTranslation()
  return (
    <Tip content={t('cleanup.refresh')}>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="shrink-0"
        aria-label={t('cleanup.refresh')}
        disabled={busy}
        aria-busy={spinning || undefined}
        onClick={onClick}
      >
        <RefreshCw className={cn(spinning && 'motion-safe:animate-spin')} />
      </Button>
    </Tip>
  )
}
