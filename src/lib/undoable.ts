import { toast } from 'sonner'

import { shared } from '#/i18n'
import { del } from '#/lib/api'

/** Long enough to see what went and to reach the button. */
export const UNDO_MS = 6000

/** What is still inside its time to be taken back. A page that is closed does not wait for it. */
const waiting = new Set<(goOn: boolean) => void>()
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    for (const settle of waiting) settle(true)
  })

/** The time to take something back: a toast says what went and offers Undo. Resolves false if that is pressed. */
const timeToUndo = (name: string) =>
  new Promise<boolean>((resolve) => {
    const settle = (goOn: boolean) => {
      if (!waiting.delete(settle)) return
      toast.dismiss(id)
      resolve(goOn)
    }
    waiting.add(settle)
    const id = toast(shared.t('undo.removed', { name }), {
      duration: UNDO_MS,
      action: { label: shared.t('annotate.undo'), onClick: () => settle(false) },
      onAutoClose: () => settle(true),
      onDismiss: () => settle(true),
    })
  })

/**
 * Deletes what one click removed, once the time to take it back has passed: the page hides it meanwhile
 * (usePending), and the board is not asked before. Undone, nothing was ever removed, so it is back as it was, its
 * place and its ticks too. Resolves to whether it is gone.
 */
export async function undoableDelete(name: string, url: string): Promise<boolean> {
  const goOn = await timeToUndo(name)
  if (goOn) await del(url)
  return goOn
}
