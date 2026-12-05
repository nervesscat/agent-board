import { definePlugin } from 'nitro'

import { releaseCheck } from '../updates'

// A board outside the desktop app checks the releases itself (releaseCheck.ts): its first check shortly
// after the start, in the background, then by the wall clock. Nothing when the check is off; inside the
// app it stops at its first turn, before any fetch.
export default definePlugin((nitroApp) => {
  const check = releaseCheck()
  check.start()
  nitroApp.hooks.hook('close', () => check.stop())
})
