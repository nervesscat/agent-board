import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChangeDiff } from '#/components/daily/SettingsChangeDiff'
import { Button } from '#/components/ui/button'

/**
 * Over a text being edited, once someone else has changed it: that it happened, what changed on demand, and that
 * saving puts the edited text in its place. Nothing while the board still has the text the edit began `from`, or has
 * `mine` already. src/lib/sharedText.ts.
 */
export function ChangedMeanwhile({ from, saved, mine }: { from: string; saved: string; mine: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  if (saved === from || saved === mine) return null
  return (
    <div role="alert" className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex min-w-0 flex-1 basis-56 items-start gap-2 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
          {t('instructions.changedMeanwhile')}
        </p>
        <Button type="button" variant="outline" size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'instructions.hideChange' : 'instructions.showChange')}
        </Button>
      </div>
      {open && (
        <ChangeDiff
          change={{ oldValue: from, newValue: saved }}
          label={t('instructions.showChange')}
          className="max-h-60 bg-background"
        />
      )}
    </div>
  )
}
