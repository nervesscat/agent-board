import { useBlocker } from '@tanstack/react-router'
import { useRef, useState } from 'react'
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
import { currentLocale } from '#/i18n'
import { useUnsavedSections } from '#/lib/unsaved'
import { anyWindowOpen } from '#/lib/windows'

/**
 * The page a place shows. Settings is several at one path: each of its tabs, and each project of the project's tab.
 */
function pageOf({ pathname, search }: { pathname: string; search: object }) {
  if (pathname !== '/settings') return pathname
  const { tab, project } = search as { tab?: string; project?: number }
  return [pathname, tab, project].join(' ')
}

/** The tab open in the list `el` is a tab of. */
function openTab(el: Element | null) {
  const list = el?.getAttribute('role') === 'tab' ? el.closest('[role="tablist"]') : null
  return list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null
}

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
  // What had the focus as the page was about to be left, and whether the reader stayed. The focus goes back to it,
  // but not to a tab that opens as it takes the focus: it would ask again. The tab still open takes it.
  const left = useRef<Element | null>(null)
  const stayed = useRef(false)
  const blocker = useBlocker({
    // A jump within the page (a section, a filter) leaves the editor where it is, and Back with a window open over
    // the page only closes that one (BackClosesWindows).
    shouldBlockFn: ({ action, current, next }) => {
      if (action === 'BACK' && anyWindowOpen()) return false
      left.current = document.activeElement
      return pageOf(current) !== pageOf(next)
    },
    disabled: !dirty || !leaving,
    enableBeforeUnload: true,
    withResolver: true,
  })
  const cancel = () => {
    left.current = null
    if (dirty) setAsking(true)
    else close()
  }
  const stay = () => {
    stayed.current = true
    setAsking(false)
    blocker.reset?.()
  }
  const discard = () => {
    stayed.current = false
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
      <AlertDialogContent finalFocus={() => (stayed.current && openTab(left.current)) || true}>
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

/**
 * The question for the sections that keep a change until their own Save (`useUnsaved`: Settings, the report's
 * schedule): leaving the page asks once, naming them all.
 */
export function UnsavedGuard() {
  const { t } = useTranslation()
  const sections = useUnsavedSections()
  // Left, the sections are gone while the question still fades out: it keeps the names it asked about.
  const asked = useRef(sections)
  if (sections.length) asked.current = sections
  const names = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(asked.current)
  const { question } = useDiscardChanges(sections.length > 0, () => {}, {
    why: t('discardChanges.sections', { names }),
  })
  return question
}
