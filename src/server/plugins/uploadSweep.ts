import { definePlugin } from 'nitro'

import { typeUntypedFiles } from '../uploads'
import { startUploadSweep } from '../unattached'

// Unattached uploads older than a day are deleted in the background, hourly, never inside a request.
export default definePlugin((nitroApp) => {
  // Files from before the board read a type from every name it knows: one look, before the first page asks.
  try {
    typeUntypedFiles()
  } catch (err) {
    console.error('the types of the uploads:', err instanceof Error ? err.message : err)
  }
  const stop = startUploadSweep()
  nitroApp.hooks.hook('close', stop)
})
