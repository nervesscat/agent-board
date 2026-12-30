import { useBlocker } from '@tanstack/react-router'

import { closeTopWindow, useAnyWindowOpen } from '#/lib/windows'

/**
 * The browser's Back (a phone's button or swipe, Alt+Left) closes the window on top of the page, and the page stays.
 * Before, the page changed under a picture, the search or the notifications, which stayed open over another page.
 */
export function BackClosesWindows() {
  useBlocker({
    shouldBlockFn: ({ action }) => action === 'BACK' && closeTopWindow(),
    enableBeforeUnload: false,
    disabled: !useAnyWindowOpen(),
  })
  return null
}
