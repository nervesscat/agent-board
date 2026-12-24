import { useBlocker } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog'

/**
 * A text changed in place is not lost by accident: Cancel, Esc, leaving the page and closing the tab ask first.
 * `dirty`: it differs from what is saved. `close` leaves the editor. Cancel and Esc call `cancel`; the page draws
 * `question`, whose text is `why`, and `asking` says that it is open. `leaving: false` is for a text kept as a
 * draft (src/lib/draft.ts): another page does not lose it, so only `cancel` asks.
 */
export function useDiscardChanges(
  dirty: boolean,
  close: () => void,
  { why, leaving = true }: { why?: string; leaving?: boolean } = {},
) {
  const { t } = useTranslation()
  const [asking, setAsking] = useState(false)
  const blocker = useBlocker({
    // A jump within the page (a section, a filter) leaves the editor where it is.
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
    disabled: !dirty || !leaving,
    enableBeforeUnload: true,
    withResolver: true,
  })
  const cancel = () => {
    if (dirty) setAsking(true)
    else close()
  }
  const stay = () => {
    setAsking(false)
    blocker.reset?.()
  }
  const discard = () => {
    setAsking(false)
    close()
    blocker.proceed?.()
  }
  const isOpen = asking || blocker.status === 'blocked'
  const question = (
    <AlertDialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) stay()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('instructions.discardTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{why ?? t('postTools.unsaved')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('instructions.keepEditing')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={discard}>
            {t('instructions.discard')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { cancel, question, asking: isOpen }
}
