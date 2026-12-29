import { definePlugin } from 'nitro'

import { authMode } from '../config'
import { startBugFoundJob } from '../bugFoundJob'

// The Bug Found job (bugFoundJob.ts) runs in the background, a minute after the start and then every ten minutes.
// A test-mode board runs none: its tests call the job themselves.
export default definePlugin((nitroApp) => {
  if (authMode().boardEnv === 'test') return
  const stop = startBugFoundJob()
  nitroApp.hooks.hook('close', stop)
})
