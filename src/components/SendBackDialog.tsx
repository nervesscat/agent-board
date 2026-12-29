import { Bug, Eye, Plus } from 'lucide-react'
import { useContext, useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { SEND_BACK_REASONS, type SendBackReason } from '#/lib/constants'
import { Shown } from '#/lib/shown'

const ICON: Record<SendBackReason, typeof Bug> = { defect: Bug, misread: Eye, 'new-ask': Plus }

/** The key a reason's labels sit under: `new-ask` is `newAsk` in the translation files. */
const keyOf = (reason: SendBackReason) => (reason === 'new-ask' ? 'newAsk' : reason)

/**
 * The question the board asks before a ticket leaves review for work: why it goes back, as one click
 * of Defect (visible at first look), Misread (the ask was read too narrowly) or New ask (asked for
 * after seeing the result). Cancel leaves the ticket where it is; the caller closes it once the move
 * is saved and keeps it open with the error when the move is refused.
 */
export function SendBackDialog({
  open,
  pending = false,
  error = null,
  onPick,
  onCancel,
}: {
  open: boolean
  pending?: boolean
  error?: string | null
  onPick: (reason: SendBackReason) => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  // Asked about a ticket that is then put away for the next one: it goes with its ticket.
  const shown = useContext(Shown)
  useEffect(() => {
    if (!shown) onCancel()
  }, [shown])
  return (
    <Dialog
      open={open && shown}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel()
      }}
    >
      <DialogContent data-testid="send-back-dialog">
        <DialogHeader>
          <DialogTitle>{t('sendBackDialog.title')}</DialogTitle>
          <DialogDescription>{t('sendBackDialog.text')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          {SEND_BACK_REASONS.map((reason) => {
            const Icon = ICON[reason]
            const key = keyOf(reason)
            return (
              <Button
                key={reason}
                type="button"
                variant="outline"
                className="h-auto w-full justify-start gap-3 py-2 text-left whitespace-normal"
                disabled={pending}
                onClick={() => onPick(reason)}
                data-testid={`send-back-${reason}`}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  <span className="block font-medium">{t(`sendBackDialog.${key}`)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t(`sendBackDialog.${key}Hint`)}
                  </span>
                </span>
              </Button>
            )
          })}
        </div>
        {error && (
          <p role="alert" className="text-sm break-words text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
            {t('sendBackDialog.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
