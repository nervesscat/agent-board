import { definePlugin } from 'nitro'

import { installBadPaths } from '../badPaths'

// Before the server is created, as the keep-alive plugin is: the built board's HTTP server is made after this runs.
export default definePlugin(() => {
  installBadPaths()
})
