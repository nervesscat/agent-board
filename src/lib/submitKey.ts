import type { KeyboardEvent } from 'react'

import { composing } from './composing'

/**
 * Ctrl+Enter (⌘+Enter on a Mac) in a form's text of several lines presses its submit button, where Enter alone is a
 * new line: as the editors of a post, a reply and the instructions send theirs. For the form's `onKeyDownCapture`, so
 * that an editor in it does not take the key for a line break first.
 */
export function submitKey(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || composing(e)) return
  if (!(e.target as Element).closest('textarea, [contenteditable="true"]')) return
  e.preventDefault()
  e.stopPropagation()
  // The button, not the form: what it is missing is said as for a press, and one that is off sends nothing.
  if (!e.repeat) e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
}
