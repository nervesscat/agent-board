import { definePlugin } from 'nitro'

import { startMakingCopies } from '../pictures'

// Smaller copies of the pictures that have none yet, in the background a minute after the start.
export default definePlugin((nitroApp) => {
  const stop = startMakingCopies()
  nitroApp.hooks.hook('close', stop)
})
