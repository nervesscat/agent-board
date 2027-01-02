import { RotateCcw } from 'lucide-react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { UNDO_MS } from '#/lib/undoable'

/** Puts a setting back to the board's own: one word and one icon in every section that can. */
export function ResetToDefault({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onClick}>
      <RotateCcw data-icon="inline-start" /> {t('common.resetToDefault')}
    </Button>
  )
}

/** Says a setting is saved. A reset that replaced what the person had made offers it back (`undo`). */
export function toastSaved(t: TFunction, undo?: () => void) {
  toast.success(
    t('common.saved'),
    undo && { duration: UNDO_MS, action: { label: t('annotate.undo'), onClick: undo } },
  )
}
